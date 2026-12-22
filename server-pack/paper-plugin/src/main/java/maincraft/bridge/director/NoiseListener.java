package maincraft.bridge.director;

import com.google.gson.JsonObject;
import maincraft.bridge.protocol.Json;
import org.bukkit.GameEvent;
import org.bukkit.Location;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Player;
import org.bukkit.event.world.GenericGameEvent;

import java.util.Collection;
import java.util.function.Consumer;
import java.util.function.LongSupplier;
import java.util.function.Supplier;

/**
 * Шумы стримера для слуха охотников (R1.g: вынесено из DirectorHost): игровое событие сервера (шаг, плеск, выстрел,
 * блоки, взрыв рядом) уходит событием noise, если рядом есть моб Директора — NoiseGate решает по радиусу шума и
 * частоте. Счётчики — {@code noises} в stats(): passed, far, throttled.
 */
final class NoiseListener {
    private final Supplier<Player> streamer;
    private final LongSupplier tick;
    private final Collection<DirectorHost.Ctl> mobs;
    private final Consumer<JsonObject> push;
    private final NoiseGate gate = new NoiseGate();

    /**
     * @param streamer игрок-стример (null — нет в сети)
     * @param tick текущий тик сервера
     * @param mobs мобы Директора на сцене (живой вид коллекции DirectorHost)
     * @param push событие для Директора (уйдёт в ack кадра)
     */
    NoiseListener(Supplier<Player> streamer, LongSupplier tick, Collection<DirectorHost.Ctl> mobs, Consumer<JsonObject> push) {
        this.streamer = streamer;
        this.tick = tick;
        this.mobs = mobs;
        this.push = push;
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

    /** Шум стримера (или взрыв рядом с ним) — событием noise, если рядом есть кому услышать. */
    void onGameEvent(GenericGameEvent e) {
        Player p = streamer.get();
        if (p == null) return;
        GameEvent ge = e.getEvent();
        String kind = noiseKind(ge.getKey().getKey());
        if (kind == null) return;
        Entity src = e.getEntity();
        if (src != p && !kind.equals("explode")) return;
        Location l = e.getLocation();
        if (l.getWorld() != p.getWorld()) return;
        if (kind.equals("explode") && l.distanceSquared(p.getLocation()) > 48 * 48) return;
        double r = noiseRadius(kind, p.isSprinting());
        double nearest = Double.POSITIVE_INFINITY;
        for (DirectorHost.Ctl c : mobs) {
            Location m = c.mob.getLocation();
            if (m.getWorld() != l.getWorld()) continue;
            nearest = Math.min(nearest, Math.hypot(m.getX() - l.getX(), m.getZ() - l.getZ()));
        }
        if (!gate.accept(kind, r, nearest, tick.getAsLong())) return;
        JsonObject o = new JsonObject();
        o.addProperty("type", "noise");
        o.addProperty("kind", kind);
        o.add("x", Json.num(Math.round(l.getX() * 100) / 100.0));
        o.add("y", Json.num(Math.round(l.getY() * 100) / 100.0));
        o.add("z", Json.num(Math.round(l.getZ() * 100) / 100.0));
        o.add("radius", Json.num(r));
        push.accept(o);
    }

    JsonObject stats() {
        JsonObject ns = new JsonObject();
        ns.addProperty("passed", gate.passed());
        ns.addProperty("far", gate.far());
        ns.addProperty("throttled", gate.throttled());
        return ns;
    }
}
