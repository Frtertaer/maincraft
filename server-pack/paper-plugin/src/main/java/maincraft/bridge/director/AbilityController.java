package maincraft.bridge.director;

import com.google.gson.JsonObject;
import maincraft.bridge.chaos.BukkitTerrain;
import maincraft.bridge.chaos.SpotFinder;
import maincraft.bridge.protocol.Json;
import org.bukkit.Location;
import org.bukkit.Sound;
import org.bukkit.World;
import org.bukkit.block.Block;
import org.bukkit.entity.Enderman;
import org.bukkit.entity.Mob;
import org.bukkit.entity.Player;

import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;

/**
 * Способности мобов Директора (M16, поле ability приказа {type, x, y, z}):
 *
 *   break — сломать блок, который стример поставил во время шоу (постройки до шоу не трогаются);
 *   place — временный булыжник (мост) на воздухе или жидкости;
 *   tower — моб ставит булыжник под себя;
 *   teleport — эндермен в стоячую клетку в 32 блоках.
 *
 * Ломание и постановка занимают время (Ability.ticks), моб должен оставаться рядом (REACH); всё — только в области
 * последнего среза рельефа. Отказ считается с причиной (abilities.refused). Только главный поток.
 */
final class AbilityController {
    /** Способность: в сообщении — строчными; ticks — сколько тиков она занимает. */
    enum Ability {
        BREAK(15),
        PLACE(20),
        TOWER(20),
        TELEPORT(0);

        final String id = name().toLowerCase(Locale.ROOT);
        final int ticks;

        Ability(int ticks) {
            this.ticks = ticks;
        }

        /** Способность по имени из сообщения; null — такой нет. */
        static Ability of(String id) {
            for (Ability a : values()) if (a.id.equals(id)) return a;
            return null;
        }
    }

    static final double REACH = 4.5;
    static final double TELEPORT_RANGE = 32;
    static final int TELEPORT_COOLDOWN = 40;

    private final DirectorStage stage;
    private final StageBlocks blocks;
    private final Map<String, Integer> done = new LinkedHashMap<>();
    private final Map<String, Integer> refused = new LinkedHashMap<>();

    AbilityController(DirectorStage stage, StageBlocks blocks) {
        this.stage = stage;
        this.blocks = blocks;
    }

    /** Итог способности: why = null — получилось, иначе причина отказа. */
    private void count(Ability a, String why) {
        if (why == null) done.merge(a.id, 1, Integer::sum);
        else refused.merge(a.id + ":" + why, 1, Integer::sum);
    }

    /** Приказ способности: проверка и начало (телепорт — сразу). Тот же приказ повторно работу не перезапускает. */
    void start(DirectorMob c, JsonObject order, long now) {
        Ability a = Ability.of(Json.string(order.get("type")));
        if (a == null) return;
        if (a == Ability.TOWER) { // место башни — где моб стоит, точка приказа не нужна
            if (c.work == null || c.work.ability() != a) c.work = new DirectorMob.Work(a, 0, 0, 0, now);
            return;
        }
        Point at = Point.of(order);
        if (at == null) {
            count(a, "bad_point");
            return;
        }
        int x = (int) Math.floor(at.x());
        int y = (int) Math.floor(at.y());
        int z = (int) Math.floor(at.z());
        if (a == Ability.TELEPORT) count(a, teleport(c, x, y, z, now));
        else if (c.work == null || !c.work.same(a, x, y, z)) c.work = new DirectorMob.Work(a, x, y, z, now);
    }

    /** Тик способности в работе: моб рядом, время вышло — сделать. */
    void tick(DirectorMob c, Player p, long now) {
        DirectorMob.Work k = c.work;
        if (k == null) return;
        Ability a = k.ability();
        Location l = c.mob.getLocation();
        if (a == Ability.TOWER) k = c.work = k.at(l);
        else if (Math.hypot(l.getX() - (k.x() + 0.5), l.getZ() - (k.z() + 0.5)) > REACH || Math.abs(l.getY() - k.y()) > 4) {
            c.work = null;
            count(a, "far");
            return;
        }
        long age = now - k.since();
        if (age < a.ticks) {
            if (a == Ability.BREAK && age % 5 == 0) c.mob.swingMainHand();
            return;
        }
        c.work = null;
        count(a, finish(c, k, p, now));
    }

    /** Время вышло: сделать. Возвращает причину отказа или null. */
    private String finish(DirectorMob c, DirectorMob.Work k, Player p, long now) {
        World w = c.mob.getWorld();
        if (!w.isChunkLoaded(k.x() >> 4, k.z() >> 4) || !stage.inArea(k.x(), k.z())) return "outside";
        Block b = w.getBlockAt(k.x(), k.y(), k.z());
        return switch (k.ability()) {
            case BREAK -> breakBlock(b);
            case PLACE -> place(b, p, now);
            case TOWER -> tower(c, b, p, now);
            case TELEPORT -> null; // выполняется в start(), в работе не бывает
        };
    }

    private String breakBlock(Block b) {
        if (!blocks.breakable(b)) return "not_streamer_block";
        blocks.destroy(b);
        return null;
    }

    private String place(Block b, Player p, long now) {
        if (!placeable(b, p)) return "occupied";
        return blocks.place(b, now) ? null : "temp_cap";
    }

    /** Можно ли поставить временный булыжник: воздух или жидкость, в клетке нет стримера и сущностей. */
    private static boolean placeable(Block b, Player p) {
        if (!(b.isPassable() || b.isLiquid()) || b.getType().isSolid()) return false;
        if (p != null && p.getWorld() == b.getWorld()) {
            Location pl = p.getLocation();
            if (pl.getBlockX() == b.getX() && pl.getBlockZ() == b.getZ() && Math.abs(pl.getBlockY() - b.getY()) <= 1) return false;
        }
        return b.getWorld().getNearbyEntities(b.getLocation().add(0.5, 0.5, 0.5), 0.6, 0.6, 0.6).isEmpty();
    }

    /** Моб поднимается на блок и ставит булыжник туда, где стоял; над головой нужно 2 свободных блока. */
    private String tower(DirectorMob c, Block feet, Player p, long now) {
        int head = (int) Math.ceil(MobSpawner.height(c.kind));
        boolean room = feet.isPassable() && !feet.isLiquid() && feet.getRelative(0, head, 0).isPassable() && feet.getRelative(0, head + 1, 0).isPassable();
        Location pl = p == null ? null : p.getLocation();
        if (!room || (pl != null && pl.getBlockX() == feet.getX() && pl.getBlockZ() == feet.getZ())) return "no_room";
        Location l = c.mob.getLocation();
        if (pl != null && l.getY() > pl.getY() + 2) return "high_enough";
        if (!blocks.canPlace()) return "temp_cap";
        c.mob.teleport(l.clone().add(0, 1.05, 0));
        return blocks.place(feet, now) ? null : "temp_cap";
    }

    /** Эндермен: телепорт в стоячую клетку в TELEPORT_RANGE блоках, не ближе 2 блоков к стримеру, раз в 2 с. */
    private String teleport(DirectorMob c, int x, int y, int z, long now) {
        if (!(c.mob instanceof Enderman)) return "not_enderman";
        if (now < c.teleportReadyAt) return "cooldown";
        Mob m = c.mob;
        World w = m.getWorld();
        Location l = m.getLocation();
        if (Math.hypot(l.getX() - (x + 0.5), l.getZ() - (z + 0.5)) > TELEPORT_RANGE || !w.isChunkLoaded(x >> 4, z >> 4) || !stage.inArea(x, z)) return "far";
        Player p = stage.streamer();
        if (p != null && p.getWorld() == w && Math.hypot(p.getLocation().getX() - (x + 0.5), p.getLocation().getZ() - (z + 0.5)) < 2) return "streamer";
        int ground = new BukkitTerrain(w).ground(x, z, y, 4, 3);
        if (ground == SpotFinder.NO_GROUND || w.getBlockAt(x, ground, z).isLiquid()) return "no_spot";
        Location to = new Location(w, x + 0.5, ground, z + 0.5, l.getYaw(), l.getPitch());
        w.playSound(l, Sound.ENTITY_ENDERMAN_TELEPORT, 1f, 1f);
        if (!m.teleport(to)) return "blocked";
        w.playSound(to, Sound.ENTITY_ENDERMAN_TELEPORT, 1f, 1f);
        c.teleportReadyAt = now + TELEPORT_COOLDOWN;
        return null;
    }

    JsonObject stats() {
        JsonObject o = new JsonObject();
        o.add("done", Json.GSON.toJsonTree(done));
        o.add("refused", Json.GSON.toJsonTree(refused));
        blocks.stats(o);
        return o;
    }
}
