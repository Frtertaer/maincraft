package maincraft.bridge.director;

import com.google.gson.JsonObject;
import maincraft.bridge.protocol.Json;
import org.bukkit.Location;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.world.GenericGameEvent;

/**
 * Слух мобов Директора (M16): шумы стримера (GenericGameEvent: шаги, плеск, выстрел, блоки) и взрывы рядом с ним уходят
 * событием noise, если рядом есть кому услышать (NoiseGate: радиус + 4 блока, не чаще раза в 2–6 тиков на вид, не
 * больше 20 в секунду). Только главный поток.
 */
public final class NoiseListener implements Listener {
    /** Взрывы дальше от стримера — не его шум. */
    private static final double EXPLOSION_RANGE = 48;

    private final DirectorStage stage;
    private final NoiseGate gate = new NoiseGate();

    NoiseListener(DirectorStage stage) {
        this.stage = stage;
    }

    /** Вид шума Директора по игровому событию сервера; null — не шум для охотников. */
    static String noiseKind(String gameEvent) {
        return switch (gameEvent) {
            case "step", "swim", "splash", "projectile_shoot", "block_place", "block_destroy", "hit_ground", "eat", "entity_damage", "explode", "prime_fuse",
                    "container_open", "block_open", "item_interact_start" -> gameEvent;
            default -> null;
        };
    }

    /** Радиус шума, блоков. */
    static double noiseRadius(String kind, boolean sprinting) {
        return switch (kind) {
            case "step" -> sprinting ? 10 : 6;
            case "swim", "hit_ground", "container_open", "block_open" -> 6;
            case "splash", "block_destroy", "entity_damage" -> 10;
            case "block_place", "prime_fuse" -> 8;
            case "projectile_shoot" -> 12;
            case "explode" -> 24;
            default -> 4;
        };
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onGameEvent(GenericGameEvent e) {
        if (stage.mobs.isEmpty()) return;
        Player p = stage.streamer();
        if (p == null) return;
        String kind = noiseKind(e.getEvent().getKey().getKey());
        if (kind == null) return;
        boolean explosion = kind.equals("explode");
        if (e.getEntity() != p && !explosion) return;
        Location l = e.getLocation();
        if (l.getWorld() != p.getWorld()) return;
        if (explosion && l.distanceSquared(p.getLocation()) > EXPLOSION_RANGE * EXPLOSION_RANGE) return;
        double r = noiseRadius(kind, p.isSprinting());
        if (!gate.accept(kind, r, nearestMob(l), stage.now())) return;
        JsonObject o = DirectorStage.event("noise");
        o.addProperty("kind", kind);
        DirectorStage.coords(o, l.getX(), l.getY(), l.getZ());
        o.add("radius", Json.num(r));
        stage.push(o);
    }

    /** Расстояние по горизонтали до ближайшего моба Директора в этом мире; Infinity — мобов нет. */
    private double nearestMob(Location l) {
        double nearest = Double.POSITIVE_INFINITY;
        for (DirectorMob c : stage.mobs.values()) {
            Location m = c.mob.getLocation();
            if (m.getWorld() == l.getWorld()) nearest = Math.min(nearest, Math.hypot(m.getX() - l.getX(), m.getZ() - l.getZ()));
        }
        return nearest;
    }

    JsonObject stats() {
        JsonObject o = new JsonObject();
        o.addProperty("passed", gate.passed());
        o.addProperty("far", gate.far());
        o.addProperty("throttled", gate.throttled());
        return o;
    }
}
