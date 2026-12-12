package maincraft.bridge.world;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import maincraft.bridge.hub.Entity;
import maincraft.bridge.protocol.Json;
import org.bukkit.Bukkit;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.World;
import org.bukkit.attribute.Attribute;
import org.bukkit.attribute.AttributeInstance;
import org.bukkit.entity.ArmorStand;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Mob;
import org.bukkit.entity.Player;
import org.bukkit.entity.Pose;
import org.bukkit.entity.Warden;
import org.bukkit.inventory.ItemStack;
import org.bukkit.persistence.PersistentDataContainer;
import org.bukkit.persistence.PersistentDataType;

import java.util.ArrayList;
import java.util.Collection;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Что видит мост на сервере: стример, сущности в радиусе интереса (world.*), состояние стримера (bot.status) и
 * ближайшего Вардена (warden.state). Только главный поток сервера.
 *
 * Сущности: стример первым, остальные живые сущности по расстоянию, не больше maxEntities. Пометки как в оверлее:
 * near — ближе 3 блоков по горизонтали, chaos и nemesis — метки хоста хаоса, hunting — моб нацелен на стримера
 * (или Варден зол на него), director — моб ИИ-Директора.
 */
public final class WorldSampler {
    private final double radius;
    private final int maxEntities;
    private final NamespacedKey chaosKey;
    private final NamespacedKey nemesisKey;
    private final NamespacedKey directorKey;
    private volatile String streamerName;

    public WorldSampler(double radius, int maxEntities, String streamerName, NamespacedKey chaosKey, NamespacedKey nemesisKey, NamespacedKey directorKey) {
        this.radius = radius;
        this.maxEntities = Math.max(1, maxEntities);
        this.streamerName = streamerName == null ? "" : streamerName.trim();
        this.chaosKey = chaosKey;
        this.nemesisKey = nemesisKey;
        this.directorKey = directorKey;
    }

    public String streamerName() {
        return streamerName;
    }

    public void setStreamerName(String name) {
        streamerName = name == null ? "" : name.trim();
    }

    /** Стример сейчас: игрок с заданным ником или, если ник не задан, первый игрок онлайн; null — нет. */
    public Player streamer() {
        String n = streamerName;
        if (!n.isEmpty()) {
            Player p = Bukkit.getPlayerExact(n);
            return p != null && p.isOnline() ? p : null;
        }
        for (Player p : Bukkit.getOnlinePlayers()) return p;
        return null;
    }

    private static double maxHealth(LivingEntity e) {
        AttributeInstance a = e.getAttribute(Attribute.GENERIC_MAX_HEALTH);
        return a == null ? e.getHealth() : a.getValue();
    }

    /** Сущности мира в радиусе интереса (уже округлённые для протокола). */
    public List<Entity> sample(Player p) {
        Location c = p.getLocation();
        List<LivingEntity> near = new ArrayList<>();
        double r2 = radius * radius;
        for (org.bukkit.entity.Entity e : p.getWorld().getNearbyEntities(c, radius, radius, radius)) {
            if (!(e instanceof LivingEntity le) || e instanceof ArmorStand || e == p || !le.isValid() || le.isDead()) continue;
            double dx = e.getX() - c.getX();
            double dz = e.getZ() - c.getZ();
            if (dx * dx + dz * dz > r2) continue;
            near.add(le);
        }
        near.sort(Comparator.comparingDouble(e -> e.getLocation().distanceSquared(c)));
        List<Entity> out = new ArrayList<>(Math.min(near.size() + 1, maxEntities));
        out.add(Entity.of(p.getEntityId(), "player", c.getX(), c.getY(), c.getZ(), c.getYaw(), p.getHealth(), maxHealth(p), 0));
        for (LivingEntity le : near) {
            if (out.size() >= maxEntities) break;
            Location l = le.getLocation();
            int flags = 0;
            if (Math.hypot(l.getX() - c.getX(), l.getZ() - c.getZ()) < 3) flags |= Entity.NEAR;
            PersistentDataContainer pdc = le.getPersistentDataContainer();
            if (pdc.has(chaosKey, PersistentDataType.BYTE)) flags |= Entity.CHAOS;
            if (pdc.has(nemesisKey, PersistentDataType.BYTE)) flags |= Entity.NEMESIS;
            if (pdc.has(directorKey, PersistentDataType.INTEGER)) flags |= Entity.DIRECTOR;
            if ((le instanceof Mob m && m.getTarget() == p) || (le instanceof Warden w && w.getEntityAngryAt() == p)) flags |= Entity.HUNTING;
            out.add(Entity.of(le.getEntityId(), le.getType().getKey().getKey(), l.getX(), l.getY(), l.getZ(), l.getYaw(), le.getHealth(),
                    maxHealth(le), flags));
        }
        return out;
    }

    static String dimension(World w) {
        return switch (w.getEnvironment()) {
            case NETHER -> "the_nether";
            case THE_END -> "the_end";
            default -> "overworld";
        };
    }

    /** bot.status: состояние стримера с точки зрения сервера (поля как у botSnapshot агента, что известно серверу). */
    public JsonObject botStatus(Player p, Collection<String> curses) {
        Location l = p.getLocation();
        World w = p.getWorld();
        JsonObject o = new JsonObject();
        o.addProperty("username", p.getName());
        o.addProperty("entityId", p.getEntityId());
        o.add("health", Json.num(Math.round(p.getHealth() * 10) / 10.0));
        o.add("maxHealth", Json.num(maxHealth(p)));
        o.addProperty("food", p.getFoodLevel());
        o.add("saturation", Json.num(Math.round(p.getSaturation() * 10) / 10.0));
        AttributeInstance armor = p.getAttribute(Attribute.GENERIC_ARMOR);
        o.add("armor", Json.num(armor == null ? 0 : armor.getValue()));
        o.addProperty("xpLevel", p.getLevel());
        JsonObject pos = new JsonObject();
        pos.addProperty("x", Math.round(l.getX()));
        pos.addProperty("y", Math.round(l.getY()));
        pos.addProperty("z", Math.round(l.getZ()));
        o.add("position", pos);
        o.add("yaw", Json.num(Math.round(l.getYaw() * 10) / 10.0));
        o.addProperty("dimension", dimension(w));
        long time = w.getTime();
        o.addProperty("timeOfDay", time);
        o.addProperty("isDay", time < 12300 || time > 23850);
        o.addProperty("gameMode", p.getGameMode().name().toLowerCase(java.util.Locale.ROOT));
        o.addProperty("eating", p.isHandRaised() && p.getActiveItem() != null && p.getActiveItem().getType().isEdible());
        Map<String, Integer> items = new LinkedHashMap<>();
        for (ItemStack it : p.getInventory().getContents()) {
            if (it == null || it.getType() == Material.AIR) continue;
            items.merge(it.getType().getKey().getKey(), it.getAmount(), Integer::sum);
        }
        JsonArray inv = new JsonArray();
        items.entrySet().stream().sorted((a, b) -> b.getValue() - a.getValue()).limit(36).forEach(e -> {
            JsonObject x = new JsonObject();
            x.addProperty("name", e.getKey());
            x.addProperty("count", e.getValue());
            inv.add(x);
        });
        o.add("inventory", inv);
        JsonArray players = new JsonArray();
        for (Player other : w.getPlayers()) {
            if (other == p) continue;
            JsonObject x = new JsonObject();
            x.addProperty("name", other.getName());
            x.addProperty("distance", Math.round(other.getLocation().distance(l)));
            players.add(x);
        }
        o.add("players", players);
        JsonArray cs = new JsonArray();
        for (String c : curses) cs.add(c);
        o.add("curses", cs);
        return o;
    }

    /** Ближайший к стримеру Варден в 48 блоках или null. */
    public Warden nearestWarden(Player p) {
        Warden best = null;
        double bd = Double.MAX_VALUE;
        Location l = p.getLocation();
        for (Warden w : p.getWorld().getNearbyEntitiesByType(Warden.class, l, 48)) {
            if (!w.isValid() || w.isDead()) continue;
            double d = w.getLocation().distanceSquared(l);
            if (d < bd) {
                bd = d;
                best = w;
            }
        }
        return best;
    }

    static String pose(Warden w, Player p) {
        Pose pose = w.getPose();
        if (pose == Pose.ROARING) return "roar";
        if (pose == Pose.SNIFFING) return "sniff";
        if (pose == Pose.EMERGING) return "emerge";
        if (pose == Pose.DIGGING) return "dig";
        if (w.getAngerLevel() == Warden.AngerLevel.ANGRY && w.getEntityAngryAt() != null) return "fight";
        return "idle";
    }

    /**
     * warden.state: {present, id, anger (к стримеру), highestAnger, angerLevel, angerTarget, pose, dist, hunting, x, y, z,
     * boomCharge, darknessIn}. Заряд звукового удара и тьму API сервера не отдаёт — null (честно «неизвестно»).
     */
    public JsonObject wardenState(Player p, Warden w) {
        JsonObject o = new JsonObject();
        if (w == null) {
            o.addProperty("present", false);
            return o;
        }
        Location l = w.getLocation();
        LivingEntity target = w.getEntityAngryAt();
        o.addProperty("present", true);
        o.addProperty("id", w.getEntityId());
        o.addProperty("anger", w.getAnger(p));
        o.addProperty("highestAnger", w.getHighestAnger());
        o.addProperty("angerLevel", w.getAngerLevel().name().toLowerCase(java.util.Locale.ROOT));
        o.addProperty("angerTarget", target == null ? null : target.getName());
        o.addProperty("pose", pose(w, p));
        o.add("dist", Json.num(Math.round(l.distance(p.getLocation()) * 10) / 10.0));
        o.addProperty("hunting", target == p);
        o.add("x", Json.num(Math.round(l.getX() * 100) / 100.0));
        o.add("y", Json.num(Math.round(l.getY() * 100) / 100.0));
        o.add("z", Json.num(Math.round(l.getZ() * 100) / 100.0));
        o.add("boomCharge", null);
        o.add("darknessIn", null);
        return o;
    }
}
