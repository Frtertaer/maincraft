package maincraft.bridge.director;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import maincraft.bridge.hub.ControlResult;
import maincraft.bridge.protocol.Json;
import maincraft.bridge.world.TickStats;
import org.bukkit.Bukkit;
import org.bukkit.Chunk;
import org.bukkit.NamespacedKey;
import org.bukkit.World;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import org.bukkit.event.Listener;
import org.bukkit.persistence.PersistentDataType;
import org.bukkit.potion.PotionEffectType;

import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletionStage;
import java.util.concurrent.Executor;
import java.util.function.BooleanSupplier;
import java.util.function.LongSupplier;
import java.util.function.Supplier;

/**
 * Хост ИИ-Директора на настоящем сервере (режим show). Сам Директор (modules/ai-director, Система B) и личности
 * мобов (Система A) живут в show-сервисе; сюда приходят его решения командой control.director, а обратно — то, что
 * Директору надо знать о мире:
 *
 *   op "terrain" {x0, z0, w, d} — срез рельефа вокруг стримера (TerrainJobs); ack приходит, когда срез готов;
 *   op "frame" {spawn: [{did, kind, x, y, z, hpMul?, armorBonus?}], orders: [{id, mode, x, y, z, speed, look, ability, label}],
 *       despawn: [id], labels} — появление мобов Директора (MobSpawner), приказы и подписи; в ack — {spawned: [{did, id}],
 *       failed: [{did, reason}], missing: [id], alive, events: […], dirty, streamer};
 *   op "clear" — убрать всех мобов Директора.
 *
 * Приказы. engage — моб нацелен на стримера, бой ведёт ванильный ИИ (лук, арбалет, зелья, взрыв крипера — у них
 * своё предупреждение: натянутая тетива, шипение); move — цель снята, моб идёт к точке настоящим поиском пути сервера
 * (DirectorMob.walk); hold — стоять (можно смотреть на точку look); windup и lunge — предупреждение и рывок ближнего
 * боя (StrikeController); поле ability — способность (AbilityController). Новый моб до первого приказа стоит (hold): он
 * не знает, где стример.
 *
 * Части хоста на общей сцене (DirectorStage): StrikeController — удары и их честность, AbilityController —
 * способности, StageBlocks — временные блоки мобов и блоки стримера, NoiseListener — шумы, MobEvents — раны и
 * смерти. События копятся между кадрами и уходят в ack кадра. Кадров нет дольше orphanSeconds (сервис упал или
 * связь пропала) — мобы Директора убираются: без мозга они не должны стоять в мире.
 *
 * В clean команды отклоняет хаб (clean_mode); здесь — второй рубеж, а переход в clean убирает всех мобов (endAll).
 * Только главный поток сервера (кроме расчёта среза).
 */
public final class DirectorHost {
    static final int MAX_SPAWN_PER_FRAME = 8;
    static final int MAX_ORDERS_PER_FRAME = 64;

    public record Config(int maxAlive, double maxSpawnDistance, int orphanSeconds, int chunksPerTick, int tempBlockSeconds) {
        public static Config defaults() {
            return new Config(32, 48, 15, 12, 60);
        }
    }

    private final NamespacedKey key;
    private final DirectorStage stage;
    private final MobSpawner spawner;
    private final StrikeController strikes;
    private final StageBlocks blocks;
    private final AbilityController abilities;
    private final NoiseListener noises;
    private final MobEvents mobEvents;
    private final TerrainJobs terrain;
    private final Map<String, Integer> failed = new LinkedHashMap<>();
    private final TickStats tickMs = new TickStats(200);
    private final TickStats frameMs = new TickStats(200);
    private boolean labels = false; // дебаг-подписи видны в эфире: включает только кадр с labels: true (демо)
    private int spawned;
    private int orders;
    private int paths;
    private int orphaned;
    private int errors;

    /**
     * @param key метка мобов Директора
     * @param tempKey запись о временных блоках в данных чанка
     * @param streamer стример сейчас (null — не на сервере)
     * @param show режим show сейчас
     * @param tick текущий тик сервера
     * @param clock часы, мс (таймаут кадров)
     * @param async где считать срез рельефа (фоновый поток планировщика)
     */
    public DirectorHost(Config cfg, NamespacedKey key, NamespacedKey tempKey, Supplier<Player> streamer, BooleanSupplier show, LongSupplier tick, LongSupplier clock, Executor async) {
        this.key = key;
        stage = new DirectorStage(streamer, show, tick, clock, cfg.orphanSeconds());
        spawner = new MobSpawner(key, cfg.maxAlive(), cfg.maxSpawnDistance());
        strikes = new StrikeController(stage);
        blocks = new StageBlocks(stage, new ChunkMemo(tempKey, Bukkit::createBlockData), cfg.tempBlockSeconds() * 20);
        abilities = new AbilityController(stage, blocks);
        noises = new NoiseListener(stage);
        mobEvents = new MobEvents(stage);
        terrain = new TerrainJobs(stage, cfg.chunksPerTick(), async);
    }

    /** Слушатели событий сервера: плагин регистрирует их все. */
    public List<Listener> listeners() {
        return List.of(strikes, blocks, noises, mobEvents);
    }

    /** Прогрев при включении плагина (классы среза рельефа). Возвращает время, мс. */
    public double warmup(World w) {
        return terrain.warmup(w);
    }

    // ------------------------------------------------------------------ control.director

    /** Обработчик control.director {requestId, op, …}. */
    public CompletionStage<ControlResult> handle(JsonObject d, String role, String sessionId) {
        String op = Json.string(d.get("op"));
        if (op == null) op = "frame";
        if (!stage.show()) return ControlResult.fail("clean_mode").now();
        if (op.equals("clear")) {
            JsonObject data = new JsonObject();
            data.addProperty("removed", clear());
            return ControlResult.ok("director", data).now();
        }
        Player p = stage.streamer();
        if (p == null || !p.isOnline()) return ControlResult.fail("offline").now();
        try {
            return switch (op) {
                case "frame" -> frame(d, p).now();
                case "terrain" -> terrain.start(d, p);
                default -> ControlResult.fail("unknown_op").now();
            };
        } catch (RuntimeException e) {
            errors++;
            return ControlResult.fail("host_error", e.getMessage() != null ? e.getMessage() : e.toString()).now();
        }
    }

    private static JsonArray array(JsonObject d, String k) {
        JsonElement e = d.get(k);
        return e != null && e.isJsonArray() ? e.getAsJsonArray() : new JsonArray();
    }

    private static JsonObject object(JsonObject d, String k) {
        JsonElement e = d.get(k);
        return e != null && e.isJsonObject() ? e.getAsJsonObject() : null;
    }

    private ControlResult frame(JsonObject d, Player p) {
        long t0 = System.nanoTime();
        JsonArray spawn = array(d, "spawn");
        JsonArray ord = array(d, "orders");
        JsonArray despawn = array(d, "despawn");
        if (spawn.size() > MAX_SPAWN_PER_FRAME || ord.size() > MAX_ORDERS_PER_FRAME || despawn.size() > MAX_ORDERS_PER_FRAME) return ControlResult.fail("too_many");
        stage.frame();
        if (d.has("labels") && d.get("labels").isJsonPrimitive() && d.get("labels").getAsJsonPrimitive().isBoolean()) setLabels(d.get("labels").getAsBoolean());
        for (JsonElement e : despawn) {
            Long id = Json.integer(e);
            DirectorMob c = id == null ? null : stage.mobs.remove(id.intValue());
            if (c != null) c.mob.remove();
        }
        JsonObject out = new JsonObject();
        spawnAll(spawn, p, out);
        orderAll(ord, out);
        out.addProperty("alive", stage.mobs.size());
        out.add("events", stage.drainEvents());
        out.addProperty("dirty", stage.dirty());
        out.add("streamer", streamerState(p));
        frameMs.add((System.nanoTime() - t0) / 1e6);
        return ControlResult.ok("director", out);
    }

    /** Появление мобов кадра: в ack — spawned [{did, id}] и failed [{did, reason}]. */
    private void spawnAll(JsonArray spawn, Player p, JsonObject out) {
        JsonArray ok = new JsonArray();
        JsonArray bad = new JsonArray();
        for (JsonElement e : spawn) {
            Long did = e.isJsonObject() ? Json.integer(e.getAsJsonObject().get("did")) : null;
            if (did == null) continue;
            MobSpawner.Result r = spawner.spawn(p, did.intValue(), e.getAsJsonObject(), stage.mobs.size());
            JsonObject x = new JsonObject();
            x.addProperty("did", did);
            if (r.mob() == null) {
                failed.merge(r.reason(), 1, Integer::sum);
                x.addProperty("reason", r.reason());
                bad.add(x);
                continue;
            }
            stage.mobs.put(r.mob().mob.getEntityId(), r.mob());
            if (labels) r.mob().showLabel();
            spawned++;
            x.addProperty("id", r.mob().mob.getEntityId());
            ok.add(x);
        }
        out.add("spawned", ok);
        out.add("failed", bad);
    }

    /** Приказы кадра: в ack — missing [id] тех, кого на сцене уже нет. */
    private void orderAll(JsonArray ord, JsonObject out) {
        JsonArray missing = new JsonArray();
        for (JsonElement e : ord) {
            Long id = e.isJsonObject() ? Json.integer(e.getAsJsonObject().get("id")) : null;
            if (id == null) continue;
            DirectorMob c = stage.mobs.get(id.intValue());
            if (c == null || !c.mob.isValid()) {
                missing.add(id);
                continue;
            }
            apply(c, e.getAsJsonObject());
            orders++;
        }
        out.add("missing", missing);
    }

    /** Приказ мобу. Режима нет или он неизвестен — прежний в силе; move без точки — тоже, но предупреждение сброшено. */
    private void apply(DirectorMob c, JsonObject o) {
        long now = stage.now();
        DirectorMob.Mode m = c.allowed(DirectorMob.Mode.of(Json.string(o.get("mode"))));
        c.look = Point.of(object(o, "look"));
        if (m == DirectorMob.Mode.WINDUP || m == DirectorMob.Mode.LUNGE) strikes.order(c, m, now);
        else if (m != null) c.guard.reset();
        JsonObject ability = object(o, "ability");
        if (ability != null) abilities.start(c, ability, now);
        Point to = m == DirectorMob.Mode.MOVE ? Point.of(o) : null;
        if (to != null) c.goal(to, Json.number(o.get("speed"), 1));
        if (m != null && (m != DirectorMob.Mode.MOVE || to != null)) c.mode = m;
        String label = Json.string(o.get("label"));
        if (label == null) return;
        c.label(label);
        if (labels) c.showLabel();
    }

    /** Что зрению мобов важно о стримере: крадётся, бежит, невидим, свет у глаз, в воде. */
    private static JsonObject streamerState(Player p) {
        JsonObject s = new JsonObject();
        s.addProperty("sneaking", p.isSneaking());
        s.addProperty("sprinting", p.isSprinting());
        s.addProperty("invisible", p.isInvisible() || p.hasPotionEffect(PotionEffectType.INVISIBILITY));
        s.addProperty("light", p.getEyeLocation().getBlock().getLightLevel());
        s.addProperty("inWater", p.isInWater());
        return s;
    }

    private void setLabels(boolean on) {
        if (on == labels) return;
        labels = on;
        for (DirectorMob c : stage.mobs.values()) {
            if (on) c.showLabel();
            else c.hideLabel();
        }
    }

    // ------------------------------------------------------------------ тик

    /** Тик хоста (главный поток): снимки среза, возврат временных блоков, таймаут кадров, приказы → цели и пути. */
    public void tick() {
        long now = stage.now();
        terrain.tick();
        blocks.tick(now);
        if (stage.mobs.isEmpty()) {
            if (!stage.directing()) stage.clearEvents(); // Директор пропал: события о стримере некому отдать
            return;
        }
        long t0 = System.nanoTime();
        if (stage.silent()) {
            orphaned += clear();
            return;
        }
        Player p = stage.streamer();
        for (Iterator<DirectorMob> it = stage.mobs.values().iterator(); it.hasNext(); ) {
            DirectorMob c = it.next();
            if (c.mob.isValid() && !c.mob.isDead()) drive(c, p, now);
            else it.remove();
        }
        tickMs.add((System.nanoTime() - t0) / 1e6);
    }

    private void drive(DirectorMob c, Player p, long now) {
        abilities.tick(c, p, now);
        switch (c.mode) {
            case ENGAGE -> c.engage(p);
            case LUNGE -> strikes.tick(c, p, now);
            case MOVE -> {
                if (c.walk(now)) paths++;
            }
            case HOLD, WINDUP -> c.stand();
        }
    }

    // ------------------------------------------------------------------ уборка

    /**
     * Временные блоки прошлого запуска (сервер упал): в чанках, которые загрузились раньше плагина. Остальные вернутся,
     * когда загрузятся их чанки. Возвращает, сколько блоков ждут возврата.
     */
    public int adoptBlocks() {
        int n = 0;
        for (World w : Bukkit.getWorlds()) for (Chunk c : w.getLoadedChunks()) n += blocks.adopt(c);
        return n;
    }

    /** Убрать мобов Директора, оставшихся от прошлого запуска плагина (они не сохраняются, но живут до выгрузки чанка). */
    public int sweepStale() {
        int n = 0;
        for (World w : Bukkit.getWorlds()) {
            for (LivingEntity e : w.getLivingEntities()) {
                if (e.getPersistentDataContainer().has(key, PersistentDataType.INTEGER) && stage.mob(e) == null) {
                    e.remove();
                    n++;
                }
            }
        }
        return n;
    }

    /**
     * Убрать всех мобов Директора (переход в clean, выключение плагина, сервис пропал): отслеживаемых и, на всякий
     * случай, любые сущности мира с меткой Директора (метку несёт и копия моба, если её сделал не плагин).
     */
    private int clear() {
        int n = 0;
        for (DirectorMob c : stage.mobs.values()) {
            if (c.mob.isValid()) {
                c.mob.remove();
                n++;
            }
        }
        stage.mobs.clear();
        stage.clearEvents();
        n += sweepStale();
        blocks.revertAll();
        return n;
    }

    /** Переход в clean и выключение: мобов нет, временные блоки возвращены, срез не считается. */
    public JsonObject endAll(String reason) {
        JsonObject o = new JsonObject();
        o.addProperty("director", clear());
        blocks.forgetStreamer();
        terrain.cancel(reason);
        return o;
    }

    // ------------------------------------------------------------------ состояние

    public int alive() {
        return stage.mobs.size();
    }

    /** Для /bridge и отчёта стресс-теста. */
    public JsonObject stats() {
        JsonObject o = new JsonObject();
        o.addProperty("alive", alive());
        o.addProperty("spawned", spawned);
        o.add("failed", Json.GSON.toJsonTree(failed));
        o.addProperty("frames", stage.frames());
        o.addProperty("orders", orders);
        o.addProperty("paths", paths + strikes.paths());
        o.addProperty("labels", labels);
        terrain.stats(o);
        TickStats.Summary t = tickMs.summary();
        o.add("tickP99Ms", Json.num(TickStats.round3(t.p99())));
        o.add("tickMaxMs", Json.num(TickStats.round3(t.max())));
        TickStats.Summary f = frameMs.summary();
        o.add("frameP99Ms", Json.num(TickStats.round3(f.p99())));
        o.add("frameMaxMs", Json.num(TickStats.round3(f.max())));
        o.addProperty("orphaned", orphaned);
        o.addProperty("transformsBlocked", mobEvents.transformsBlocked());
        o.addProperty("droppedEvents", stage.droppedEvents());
        o.addProperty("errors", errors);
        o.add("strikes", strikes.stats());
        o.add("noises", noises.stats());
        o.add("abilities", abilities.stats());
        return o;
    }
}
