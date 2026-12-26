package maincraft.bridge.director;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import maincraft.bridge.protocol.Json;
import org.bukkit.World;
import org.bukkit.block.Block;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Player;

import java.util.ArrayDeque;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.function.BooleanSupplier;
import java.util.function.LongSupplier;
import java.util.function.Supplier;

/**
 * Сцена Директора — общее для частей хоста (DirectorHost, StrikeController, AbilityController, StageBlocks,
 * NoiseListener, MobEvents, TerrainJobs): мобы на сцене, стример, часы, связь с Директором, область последнего среза
 * рельефа и очередь событий, которые уходят в ack кадра. Только главный поток сервера.
 */
final class DirectorStage {
    static final int MAX_EVENTS = 512;
    static final int MAX_EVENTS_PER_ACK = 256;

    /** Мобы Директора по id сущности. */
    final Map<Integer, DirectorMob> mobs = new LinkedHashMap<>();

    private final Supplier<Player> streamer;
    private final BooleanSupplier show;
    private final LongSupplier tick;
    private final LongSupplier clock;
    private final long orphanMs;
    private final ArrayDeque<JsonObject> events = new ArrayDeque<>();
    private int droppedEvents;
    private long lastFrameAt;
    private int frames;
    private int[] area; // x0, z0, x1, z1 последнего среза
    private boolean dirty;

    /**
     * @param streamer стример сейчас (null — не на сервере)
     * @param show режим show сейчас
     * @param tick текущий тик сервера
     * @param clock часы, мс
     * @param orphanSeconds сколько секунд без кадров — Директор пропал
     */
    DirectorStage(Supplier<Player> streamer, BooleanSupplier show, LongSupplier tick, LongSupplier clock, int orphanSeconds) {
        this.streamer = streamer;
        this.show = show;
        this.tick = tick;
        this.clock = clock;
        this.orphanMs = orphanSeconds * 1000L;
    }

    Player streamer() {
        return streamer.get();
    }

    boolean show() {
        return show.getAsBoolean();
    }

    long now() {
        return tick.getAsLong();
    }

    /** Моб Директора — эта сущность; null — чужая (или сущности нет). */
    DirectorMob mob(Entity e) {
        return e == null ? null : mobs.get(e.getEntityId());
    }

    // ------------------------------------------------------------------ связь с Директором

    /** Пришёл кадр. */
    void frame() {
        lastFrameAt = clock.getAsLong();
        frames++;
    }

    int frames() {
        return frames;
    }

    /** Кадров нет дольше orphanSeconds: сервис упал или связь пропала. */
    boolean silent() {
        return clock.getAsLong() - lastFrameAt > orphanMs;
    }

    /**
     * Директор на связи: шоу идёт и кадры приходят. События о стримере (поставил блок, ранен, умер) нужны Директору и
     * без мобов на сцене: в режиме «Чужой» все охотники бывают в тени, а привычку «ставит стены» он копит и тогда.
     */
    boolean directing() {
        return frames > 0 && show() && !silent();
    }

    // ------------------------------------------------------------------ события для ack кадра

    static JsonObject event(String type) {
        JsonObject o = new JsonObject();
        o.addProperty("type", type);
        return o;
    }

    /** Координата события с точностью 0.01 блока. */
    static void coords(JsonObject o, double x, double y, double z) {
        o.add("x", Json.num(Math.round(x * 100) / 100.0));
        o.add("y", Json.num(Math.round(y * 100) / 100.0));
        o.add("z", Json.num(Math.round(z * 100) / 100.0));
    }

    /** В очередь; переполнена — старейшее событие вытесняется и считается. */
    void push(JsonObject e) {
        if (events.size() >= MAX_EVENTS) {
            events.removeFirst();
            droppedEvents++;
        }
        events.addLast(e);
    }

    /** События в ack: не больше MAX_EVENTS_PER_ACK, остальные — в следующем кадре. */
    JsonArray drainEvents() {
        JsonArray a = new JsonArray();
        while (!events.isEmpty() && a.size() < MAX_EVENTS_PER_ACK) a.add(events.removeFirst());
        return a;
    }

    void clearEvents() {
        events.clear();
    }

    int droppedEvents() {
        return droppedEvents;
    }

    // ------------------------------------------------------------------ область среза рельефа

    /** Новый срез: блоки в нём ещё не менялись. */
    void area(int x0, int z0, int w, int d) {
        area = new int[] {x0, z0, x0 + w, z0 + d};
        dirty = false;
    }

    boolean inArea(int x, int z) {
        int[] a = area;
        return a != null && x >= a[0] && z >= a[1] && x < a[2] && z < a[3];
    }

    /** Блок поменялся: если он в области среза и в мире стримера — срез устарел. */
    void touch(Block b) {
        if (dirty || !inArea(b.getX(), b.getZ())) return;
        Player p = streamer();
        World w = b.getWorld();
        if (p != null && p.getWorld() == w) dirty = true;
    }

    boolean dirty() {
        return dirty;
    }
}
