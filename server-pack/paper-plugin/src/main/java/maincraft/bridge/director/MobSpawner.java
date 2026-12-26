package maincraft.bridge.director;

import com.destroystokyo.paper.entity.ai.GoalType;
import com.destroystokyo.paper.entity.ai.MobGoals;
import com.destroystokyo.paper.entity.ai.VanillaGoal;
import com.google.gson.JsonObject;
import maincraft.bridge.chaos.BukkitTerrain;
import maincraft.bridge.chaos.SpotFinder;
import maincraft.bridge.protocol.Json;
import org.bukkit.Bukkit;
import org.bukkit.Difficulty;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.Registry;
import org.bukkit.World;
import org.bukkit.attribute.Attribute;
import org.bukkit.attribute.AttributeInstance;
import org.bukkit.block.Block;
import org.bukkit.entity.Ageable;
import org.bukkit.entity.Creature;
import org.bukkit.entity.Entity;
import org.bukkit.entity.EntityType;
import org.bukkit.entity.Mob;
import org.bukkit.entity.Player;
import org.bukkit.persistence.PersistentDataType;

import java.util.List;
import java.util.Locale;

/**
 * Появление мобов Директора: проверки, место рядом с заданной точкой, метка maincraftbridge:director = did. Ванильные цели
 * выбора жертвы (TARGET) и случайные прогулки сняты: кого и когда атаковать, решает Директор.
 */
final class MobSpawner {
    /** Виды, которые Директор может вызвать (MOBS в modules/ai-director/src/mobs.js). */
    static final List<String> KINDS = List.of("zombie", "husk", "drowned", "skeleton", "spider", "creeper", "vindicator", "pillager", "witch", "enderman");

    /** Предел усиления вернувшейся немезиды: Директор просит до +75% здоровья и +6 брони (уровень 3). */
    private static final double MAX_HP_MUL = 2;
    private static final double MAX_ARMOR_BONUS = 8;

    /** Появившийся моб или причина отказа (одно из двух — null). */
    record Result(DirectorMob mob, String reason) {}

    private final NamespacedKey key;
    private final int maxAlive;
    private final double maxDistance;

    MobSpawner(NamespacedKey key, int maxAlive, double maxDistance) {
        this.key = key;
        this.maxAlive = maxAlive;
        this.maxDistance = maxDistance;
    }

    private static Result refuse(String reason) {
        return new Result(null, reason);
    }

    /** @param alive сколько мобов Директора уже на сцене */
    Result spawn(Player p, int did, JsonObject s, int alive) {
        String raw = Json.string(s.get("kind"));
        String kind = raw == null ? "" : raw.toLowerCase(Locale.ROOT);
        if (!KINDS.contains(kind)) return refuse("unknown_kind");
        World w = p.getWorld();
        if (w.getDifficulty() == Difficulty.PEACEFUL) return refuse("peaceful");
        if (alive >= maxAlive) return refuse("capacity");
        double x = Json.number(s.get("x"), Double.NaN);
        double z = Json.number(s.get("z"), Double.NaN);
        if (!Double.isFinite(x) || !Double.isFinite(z)) return refuse("bad_point");
        Location pl = p.getLocation();
        if (Math.hypot(x - pl.getX(), z - pl.getZ()) > maxDistance) return refuse("too_far");
        EntityType type = Registry.ENTITY_TYPE.get(NamespacedKey.minecraft(kind));
        if (type == null || type.getEntityClass() == null || !Mob.class.isAssignableFrom(type.getEntityClass())) return refuse("unknown_kind");
        int yHint = (int) Math.floor(Json.number(s.get("y"), pl.getY()));
        Location at = spot(w, x, z, yHint, height(kind), kind.equals("drowned"));
        if (at == null) return refuse("no_spot");
        at.setYaw((float) Math.toDegrees(Math.atan2(-(pl.getX() - at.getX()), pl.getZ() - at.getZ())));
        Entity e = w.spawn(at, type.getEntityClass(), ent -> {
            prepare((Mob) ent, did);
            strengthen((Mob) ent, s);
        });
        if (!(e instanceof Mob mob) || !mob.isValid() || mob.isDead()) return refuse("spawn_blocked");
        Entity vehicle = mob.getVehicle(); // куриный жокей: курица не наша
        if (vehicle != null) {
            vehicle.eject();
            vehicle.remove();
        }
        mob.setTarget(null); // где стример, моб узнает сам (зрение, слух) — Директор ему не подсказывает
        return new Result(new DirectorMob(mob, kind), null);
    }

    /** До появления в мире: метка, взрослый, без ванильного выбора цели; в мир не сохраняется. */
    private void prepare(Mob m, int did) {
        m.getPersistentDataContainer().set(key, PersistentDataType.INTEGER, did);
        m.setRemoveWhenFarAway(false);
        m.setPersistent(false); // после перезапуска сервера мобов Директора нет
        if (m instanceof Ageable a) a.setAdult();
        MobGoals goals = Bukkit.getMobGoals();
        goals.removeAllGoals(m, GoalType.TARGET);
        if (m instanceof Creature c) {
            goals.removeGoal(c, VanillaGoal.RANDOM_STROLL);
            goals.removeGoal(c, VanillaGoal.WATER_AVOIDING_RANDOM_STROLL);
        }
    }

    /** Немезида крепче своего вида: здоровье × hpMul, броня + armorBonus. */
    private static void strengthen(Mob m, JsonObject s) {
        double hpMul = Math.max(1, Math.min(MAX_HP_MUL, Json.number(s.get("hpMul"), 1)));
        double armorBonus = Math.max(0, Math.min(MAX_ARMOR_BONUS, Json.number(s.get("armorBonus"), 0)));
        AttributeInstance hp = m.getAttribute(Attribute.GENERIC_MAX_HEALTH);
        if (hp != null && hpMul > 1) {
            hp.setBaseValue(hp.getBaseValue() * hpMul);
            m.setHealth(hp.getValue());
        }
        AttributeInstance armor = m.getAttribute(Attribute.GENERIC_ARMOR);
        if (armor != null && armorBonus > 0) armor.setBaseValue(armor.getBaseValue() + armorBonus);
    }

    /** Рост вида, блоков: сколько свободного места нужно над ногами. */
    static double height(String kind) {
        return switch (kind) {
            case "spider" -> 0.9;
            case "enderman" -> 2.9;
            case "creeper" -> 1.7;
            default -> 1.99;
        };
    }

    /** Ноги моба у точки (x, z) ближе всего к yHint (±8); утопленник может появиться и в воде. */
    private static Location spot(World w, double x, double z, int yHint, double height, boolean swimmer) {
        int bx = (int) Math.floor(x);
        int bz = (int) Math.floor(z);
        int h = Math.max(1, (int) Math.ceil(height - 1e-9));
        int y = new BukkitTerrain(w).ground(bx, bz, yHint, 8, h);
        if (y != SpotFinder.NO_GROUND) return new Location(w, bx + 0.5, y, bz + 0.5);
        if (!swimmer || !w.isChunkLoaded(bx >> 4, bz >> 4)) return null;
        for (int i = 0; i <= 16; i++) {
            int yy = yHint + ((i % 2 == 0) ? i / 2 : -(i + 1) / 2);
            Block feet = w.getBlockAt(bx, yy, bz);
            Block head = w.getBlockAt(bx, yy + 1, bz);
            if (feet.getType() == Material.WATER && (head.getType() == Material.WATER || head.isPassable())) return new Location(w, bx + 0.5, yy, bz + 0.5);
        }
        return null;
    }
}
