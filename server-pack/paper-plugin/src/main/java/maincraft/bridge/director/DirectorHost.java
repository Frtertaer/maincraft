package maincraft.bridge.director;

import com.destroystokyo.paper.entity.Pathfinder;
import com.destroystokyo.paper.entity.ai.GoalType;
import com.destroystokyo.paper.entity.ai.MobGoals;
import com.destroystokyo.paper.entity.ai.VanillaGoal;
import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import maincraft.bridge.chaos.BukkitTerrain;
import maincraft.bridge.hub.ControlResult;
import maincraft.bridge.protocol.Json;
import maincraft.bridge.world.TickStats;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.Bukkit;
import org.bukkit.GameEvent;
import org.bukkit.Particle;
import org.bukkit.Sound;
import org.bukkit.block.data.BlockData;
import org.bukkit.potion.PotionEffectType;
import org.bukkit.event.world.GenericGameEvent;
import org.bukkit.ChunkSnapshot;
import org.bukkit.Difficulty;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.Registry;
import org.bukkit.World;
import org.bukkit.block.Block;
import org.bukkit.entity.Ageable;
import org.bukkit.entity.Creature;
import org.bukkit.entity.Creeper;
import org.bukkit.entity.Enderman;
import org.bukkit.entity.Entity;
import org.bukkit.entity.EntityType;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Mob;
import org.bukkit.entity.Player;
import org.bukkit.entity.Projectile;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.block.BlockBreakEvent;
import org.bukkit.event.block.BlockExplodeEvent;
import org.bukkit.event.block.BlockPlaceEvent;
import org.bukkit.event.entity.EntityChangeBlockEvent;
import org.bukkit.event.entity.EntityDamageByEntityEvent;
import org.bukkit.event.entity.EntityDamageEvent;
import org.bukkit.event.entity.EntityDeathEvent;
import org.bukkit.event.entity.EntityExplodeEvent;
import org.bukkit.event.entity.EntityTransformEvent;
import org.bukkit.persistence.PersistentDataType;
import org.bukkit.projectiles.ProjectileSource;
import org.bukkit.util.BoundingBox;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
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
 *   op "terrain" {x0, z0, w, d} — срез рельефа вокруг стримера (TerrainSlice): снимки чанков в главном потоке
 *       (не больше chunksPerTick за тик), обход — в фоновом потоке; ack приходит, когда срез готов;
 *   op "frame" {spawn: [{did, kind, x, y, z}], orders: [{id, mode, x, y, z, speed, label}], despawn: [id], labels}
 *       — появление мобов Директора (метка maincraft:director = did), приказы и подписи; в ack — {spawned: [{did, id}],
 *       failed: [{did, reason}], missing: [id], alive, events: […], dirty};
 *   op "clear" — убрать всех мобов Директора.
 *
 * Приказы. engage — моб нацелен на стримера, бой ведёт ванильный ИИ (лук, арбалет, зелья, взрыв крипера — у них
 * своё предупреждение: натянутая тетива, шипение); move — цель снята, моб идёт к точке настоящим поиском пути сервера
 * (Pathfinder), путь перестраивается не чаще раза в 5 тиков на моба и только если точка сдвинулась больше чем на 1.5
 * блока или моб встал; hold — стоять (можно смотреть на точку look); windup — стоять, смотреть на точку и рычать
 * (звук и частицы в начале); lunge — рывок: на окно StrikeGuard.LUNGE_WINDOW тиков моб сам бежит к стримеру (путь
 * каждые 4 тика, скорость LUNGE_SPEED) и бьёт, как только дотянулся (досягаемость ванильная, inMeleeReach), один удар.
 * Ванильную цель рывок не ставит: MeleeAttackGoal проверяет цель не чаще раза в 20 тиков — столько же длится окно, и
 * моб часто не успевал даже побежать. Ванильные цели выбора жертвы (TARGET) и случайные прогулки у мобов Директора
 * сняты: кого и когда атаковать, решает Директор. Новый моб до первого приказа стоит (hold): он не знает, где стример.
 *
 * Честность (M16): удар ближнего боя моба Директора по стримеру проходит, только если моб стоял и предупреждал
 * (windup) не меньше 10 тиков, в окне рывка, один раз за рывок и при линии видимости (StrikeGuard); иначе удар
 * отменяется и считается (strikes.refused, strikes.throughWall).
 *
 * Чувства (M16): шумы стримера (GenericGameEvent: шаги, плеск, выстрел, блоки) уходят событием noise, если рядом есть
 * моб Директора (NoiseGate: радиус + 4 блока, не чаще раза в 2–6 тиков на вид, не больше 20 в секунду); в ack —
 * состояние стримера {sneaking, sprinting, invisible, light, inWater} для зрения мобов.
 *
 * Способности (M16, поле ability приказа): break — сломать блок, который стример поставил во время шоу (постройки до
 * шоу не трогаются); place — временный булыжник (мост) на воздухе или жидкости; tower — моб ставит булыжник под себя;
 * teleport — эндермен в стоячую клетку в 32 блоках. Булыжник мобов временный (TempBlocks: возвращается через
 * tempBlockSeconds, при clean и выключении — сразу) и без дропа. Ломание и постановка занимают 15 и 20 тиков, моб
 * должен оставаться рядом (до 4.5 блока).
 *
 * События для Директора копятся между кадрами и уходят в ack кадра: mob_hurt, mob_died (мобы Директора), bot_hurt,
 * bot_died, bot_placed (стример — и когда мобов на сцене нет: охотники бывают в тени), блоки в области среза
 * поменялись — dirty. Кадров нет дольше orphanSeconds (сервис упал или связь пропала) — мобы Директора убираются:
 * без мозга они не должны стоять в мире.
 *
 * В clean команды отклоняет хаб (clean_mode); здесь — второй рубеж, а переход в clean убирает всех мобов (endAll).
 * Только главный поток сервера (кроме расчёта среза).
 */
public final class DirectorHost implements Listener {
    /** Виды, которые Директор может вызвать (MOBS в modules/ai-director/src/mobs.js). */
    public static final List<String> KINDS = List.of("zombie", "husk", "drowned", "skeleton", "spider", "creeper", "vindicator", "pillager", "witch",
            "enderman");
    public static final List<String> MODES = List.of("hold", "move", "engage", "windup", "lunge");
    public static final List<String> ABILITIES = List.of("break", "place", "tower", "teleport");
    /** Виды с дальним боем: им engage (своё предупреждение у ванильного ИИ), остальным — windup и lunge. */
    static final List<String> RANGED = List.of("skeleton", "pillager", "witch");
    static final int BREAK_TICKS = 15;
    static final int PLACE_TICKS = 20;
    static final double ABILITY_REACH = 4.5;
    static final int TELEPORT_COOLDOWN = 40;
    static final int MAX_TEMP_BLOCKS = 256;
    static final int MAX_STREAMER_BLOCKS = 4096;
    static final int MAX_SPAWN_PER_FRAME = 8;
    static final int MAX_ORDERS_PER_FRAME = 64;
    static final int MAX_EVENTS = 512;
    static final int MAX_EVENTS_PER_ACK = 256;
    static final int REPATH_EVERY = 5;
    /** Досягаемость удара ближнего боя, как у ванильного моба (Mob.isWithinMeleeAttackRange): рамка шире на √2.04 − 0.6. */
    static final double MELEE_REACH = Math.sqrt(2.04) - 0.6;
    /** Рывок чуть быстрее шага (множитель скорости Pathfinder). */
    static final double LUNGE_SPEED = 1.2;
    /** В рывке путь к стримеру — каждые столько тиков, замах при досягаемости — не чаще. */
    static final int LUNGE_REPATH = 4;
    static final int SWING_EVERY = 4;
    static final int MAX_LABEL = 40;

    public record Config(int maxAlive, double maxSpawnDistance, int orphanSeconds, int chunksPerTick, double maxTerrainDistance, int tempBlockSeconds) {
        public static Config defaults() {
            return new Config(32, 48, 15, 12, 96, 60);
        }
    }

    private static final class Ctl {
        final Mob mob;
        final int did;
        final String kind;
        int mode = 0; // до первого приказа — стоять: моб не знает, где стример
        final StrikeGuard guard = new StrikeGuard();
        boolean look;
        double lx;
        double ly;
        double lz;
        String ability; // способность в работе
        int ax;
        int ay;
        int az;
        long abilitySince;
        long teleportReadyAt;
        double gx;
        double gy;
        double gz;
        double speed = 1;
        double px = Double.NaN;
        double py;
        double pz;
        long lungePathAt;
        long swingAt;
        String label;

        Ctl(Mob mob, int did, String kind) {
            this.mob = mob;
            this.did = did;
            this.kind = kind;
        }
    }

    private static final class TerrainJob {
        final World world;
        final int x0;
        final int z0;
        final int w;
        final int d;
        final int sx;
        final int sy;
        final int sz;
        final List<long[]> chunks = new ArrayList<>();
        final Map<Long, ChunkSnapshot> snaps = new HashMap<>();
        final CompletableFuture<ControlResult> future = new CompletableFuture<>();
        int next;
        boolean submitted;
        double mainMs;

        TerrainJob(World world, int x0, int z0, int w, int d, int sx, int sy, int sz) {
            this.world = world;
            this.x0 = x0;
            this.z0 = z0;
            this.w = w;
            this.d = d;
            this.sx = sx;
            this.sy = sy;
            this.sz = sz;
            for (int cx = x0 >> 4; cx <= (x0 + w - 1) >> 4; cx++)
                for (int cz = z0 >> 4; cz <= (z0 + d - 1) >> 4; cz++) chunks.add(new long[] {cx, cz});
        }
    }

    private final Config cfg;
    private final NamespacedKey key;
    private final Supplier<Player> streamer;
    private final BooleanSupplier show;
    private final LongSupplier tick;
    private final LongSupplier clock;
    private final Executor async;
    private final byte[] table;
    private final Map<Integer, Ctl> mobs = new LinkedHashMap<>();
    private final ArrayDeque<JsonObject> events = new ArrayDeque<>();
    private final Map<String, Integer> failed = new LinkedHashMap<>();
    private final TickStats tickMs = new TickStats(200);
    private final TickStats frameMs = new TickStats(200);
    private TerrainJob job;
    private int[] area; // x0, z0, x1, z1 последнего среза: блоки в ней поменялись — dirty
    private boolean dirty;
    private boolean labels = false; // дебаг-подписи видны в эфире: включает только кадр с labels: true (демо)
    private long lastFrameAt;
    private int spawned;
    private int frames;
    private int orders;
    private int paths;
    private int terrainJobs;
    private double terrainMainMax;
    private double terrainAsyncLast;
    private int orphaned;
    private int transformsBlocked;
    private int droppedEvents;
    private int errors;
    private final TempBlocks<BlockData> blocks = new TempBlocks<>(MAX_TEMP_BLOCKS, MAX_STREAMER_BLOCKS);
    private final NoiseGate noise = new NoiseGate();
    private int strikesAllowed;
    private int strikesRefused;
    private int strikesThroughWall;
    private int windups;
    private final Map<String, Integer> abilityDone = new LinkedHashMap<>();
    private final Map<String, Integer> abilityRefused = new LinkedHashMap<>();
    private int reverted;

    /**
     * @param streamer стример сейчас (null — не на сервере)
     * @param show режим show сейчас
     * @param tick текущий тик сервера
     * @param clock часы, мс (таймаут кадров)
     * @param async где считать срез рельефа (фоновый поток планировщика)
     */
    public DirectorHost(Config cfg, NamespacedKey key, Supplier<Player> streamer, BooleanSupplier show, LongSupplier tick, LongSupplier clock, Executor async) {
        this.cfg = cfg;
        this.key = key;
        this.streamer = streamer;
        this.show = show;
        this.tick = tick;
        this.clock = clock;
        this.async = async;
        this.table = SnapshotVoxels.table();
    }

    public NamespacedKey key() {
        return key;
    }

    /** Убрать мобов Директора, оставшихся от прошлого запуска плагина (они не сохраняются, но живут до выгрузки чанка). */
    public int sweepStale() {
        int n = 0;
        for (World w : Bukkit.getWorlds()) {
            for (LivingEntity e : w.getLivingEntities()) {
                if (e.getPersistentDataContainer().has(key, PersistentDataType.INTEGER) && !mobs.containsKey(e.getEntityId())) {
                    e.remove();
                    n++;
                }
            }
        }
        return n;
    }

    /**
     * Прогрев при включении плагина: снимок чанка и срез 16 × 16 у точки появления мира загружают классы — платим здесь,
     * а не на первом запросе среза. Возвращает время, мс.
     */
    public double warmup(World w) {
        long t0 = System.nanoTime();
        Location at = w.getSpawnLocation();
        int cx = at.getBlockX() >> 4;
        int cz = at.getBlockZ() >> 4;
        if (!w.isChunkLoaded(cx, cz)) return 0;
        Map<Long, ChunkSnapshot> snaps = new HashMap<>();
        snaps.put(SnapshotVoxels.key(cx, cz), w.getChunkAt(cx, cz).getChunkSnapshot(false, false, false));
        int x0 = cx << 4;
        int z0 = cz << 4;
        int sx = Math.max(x0, Math.min(x0 + 15, at.getBlockX()));
        int sz = Math.max(z0, Math.min(z0 + 15, at.getBlockZ()));
        TerrainSlice.compute(new SnapshotVoxels(snaps, table, w.getMinHeight(), w.getMaxHeight()), x0, z0, 16, 16, sx, at.getBlockY(), sz, w.getMinHeight(), w.getMaxHeight())
                .toJson();
        return (System.nanoTime() - t0) / 1e6;
    }

    // ------------------------------------------------------------------ control.director

    /** Обработчик control.director {requestId, op, …}. */
    public CompletionStage<ControlResult> handle(JsonObject d, String role, String sessionId) {
        String op = Json.string(d.get("op"));
        if (op == null) op = "frame";
        if (!show.getAsBoolean()) return ControlResult.fail("clean_mode").now();
        if (op.equals("clear")) {
            JsonObject data = new JsonObject();
            data.addProperty("removed", clear());
            return ControlResult.ok("director", data).now();
        }
        Player p = streamer.get();
        if (p == null || !p.isOnline()) return ControlResult.fail("offline").now();
        try {
            return switch (op) {
                case "frame" -> frame(d, p).now();
                case "terrain" -> terrain(d, p);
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

    private ControlResult frame(JsonObject d, Player p) {
        long t0 = System.nanoTime();
        JsonArray spawn = array(d, "spawn");
        JsonArray ord = array(d, "orders");
        JsonArray despawn = array(d, "despawn");
        if (spawn.size() > MAX_SPAWN_PER_FRAME || ord.size() > MAX_ORDERS_PER_FRAME || despawn.size() > MAX_ORDERS_PER_FRAME) return ControlResult.fail("too_many");
        lastFrameAt = clock.getAsLong();
        frames++;
        if (d.has("labels") && d.get("labels").isJsonPrimitive() && d.get("labels").getAsJsonPrimitive().isBoolean()) setLabels(d.get("labels").getAsBoolean());
        for (JsonElement e : despawn) {
            Long id = Json.integer(e);
            Ctl c = id == null ? null : mobs.remove(id.intValue());
            if (c != null) c.mob.remove();
        }
        JsonArray ok = new JsonArray();
        JsonArray bad = new JsonArray();
        for (JsonElement e : spawn) {
            if (!e.isJsonObject()) continue;
            JsonObject s = e.getAsJsonObject();
            Long did = Json.integer(s.get("did"));
            if (did == null) continue;
            Object r = spawnOne(p, did.intValue(), s);
            JsonObject x = new JsonObject();
            x.addProperty("did", did);
            if (r instanceof Integer id) {
                x.addProperty("id", id);
                ok.add(x);
            } else {
                failed.merge((String) r, 1, Integer::sum);
                x.addProperty("reason", (String) r);
                bad.add(x);
            }
        }
        JsonArray missing = new JsonArray();
        for (JsonElement e : ord) {
            if (!e.isJsonObject()) continue;
            JsonObject o = e.getAsJsonObject();
            Long id = Json.integer(o.get("id"));
            if (id == null) continue;
            Ctl c = mobs.get(id.intValue());
            if (c == null || !c.mob.isValid()) {
                missing.add(id);
                continue;
            }
            apply(c, o);
            orders++;
        }
        JsonObject out = new JsonObject();
        out.add("spawned", ok);
        out.add("failed", bad);
        out.add("missing", missing);
        out.addProperty("alive", mobs.size());
        out.add("events", drainEvents());
        out.addProperty("dirty", dirty);
        out.add("streamer", streamerState(p));
        frameMs.add((System.nanoTime() - t0) / 1e6);
        return ControlResult.ok("director", out);
    }

    /** Что зрению мобов важно о стримере: крадётся, бежит, невидим, свет у глаз, в воде. */
    static JsonObject streamerState(Player p) {
        JsonObject s = new JsonObject();
        s.addProperty("sneaking", p.isSneaking());
        s.addProperty("sprinting", p.isSprinting());
        s.addProperty("invisible", p.isInvisible() || p.hasPotionEffect(PotionEffectType.INVISIBILITY));
        s.addProperty("light", p.getEyeLocation().getBlock().getLightLevel());
        s.addProperty("inWater", p.isInWater());
        return s;
    }

    private void apply(Ctl c, JsonObject o) {
        String mode = Json.string(o.get("mode"));
        int m = mode == null ? -1 : MODES.indexOf(mode);
        long now = tick.getAsLong();
        // дальний бой и крипер — ванильный ИИ со своим предупреждением; ближний бой — только через windup и lunge
        if (m == 2 && !RANGED.contains(c.kind) && !c.kind.equals("creeper")) m = 0;
        JsonObject look = o.get("look") != null && o.get("look").isJsonObject() ? o.get("look").getAsJsonObject() : null;
        c.look = false;
        if (look != null) {
            double x = Json.number(look.get("x"), Double.NaN);
            double y = Json.number(look.get("y"), Double.NaN);
            double z = Json.number(look.get("z"), Double.NaN);
            if (Double.isFinite(x) && Double.isFinite(y) && Double.isFinite(z)) {
                c.look = true;
                c.lx = x;
                c.ly = y;
                c.lz = z;
            }
        }
        if (m == 3) {
            c.mode = 3;
            if (c.guard.windup(now)) growl(c);
        } else if (m == 4) {
            if (!c.guard.lunge(now)) {
                // кадр с предупреждением потерялся: предупреждение начинается сейчас, рывок подождёт минимум
                if (c.guard.windup(now)) growl(c);
                c.guard.lunge(now);
            }
            c.mode = 4;
        } else if (m >= 0) c.guard.reset();
        JsonObject ab = o.get("ability") != null && o.get("ability").isJsonObject() ? o.get("ability").getAsJsonObject() : null;
        if (ab != null) startAbility(c, ab, now);
        if (m == 1) {
            double x = Json.number(o.get("x"), Double.NaN);
            double y = Json.number(o.get("y"), Double.NaN);
            double z = Json.number(o.get("z"), Double.NaN);
            if (Double.isFinite(x) && Double.isFinite(y) && Double.isFinite(z)) {
                c.gx = x;
                c.gy = y;
                c.gz = z;
                c.speed = Math.max(0.3, Math.min(1.6, Json.number(o.get("speed"), 1)));
                c.mode = 1;
            }
        } else if (m >= 0 && m <= 2) c.mode = m;
        String label = Json.string(o.get("label"));
        if (label != null) {
            label = label.length() > MAX_LABEL ? label.substring(0, MAX_LABEL) : label;
            c.label = label;
            if (labels) showLabel(c);
        }
    }

    private void showLabel(Ctl c) {
        if (c.label == null) return;
        NamedTextColor color = c.mode == 2 || c.mode == 4 ? NamedTextColor.RED : c.mode == 3 ? NamedTextColor.LIGHT_PURPLE : c.mode == 1 ? NamedTextColor.GOLD : NamedTextColor.GRAY;
        c.mob.customName(Component.text(c.label, color));
        c.mob.setCustomNameVisible(true);
    }

    private void setLabels(boolean on) {
        if (on == labels) return;
        labels = on;
        for (Ctl c : mobs.values()) {
            if (on) showLabel(c);
            else {
                c.mob.customName(null);
                c.mob.setCustomNameVisible(false);
            }
        }
    }

    /** Появление моба Директора; итог — id сущности или причина отказа. */
    private Object spawnOne(Player p, int did, JsonObject s) {
        String kind = Json.string(s.get("kind"));
        if (kind == null || !KINDS.contains(kind.toLowerCase(Locale.ROOT))) return "unknown_kind";
        kind = kind.toLowerCase(Locale.ROOT);
        World w = p.getWorld();
        if (w.getDifficulty() == Difficulty.PEACEFUL) return "peaceful";
        if (mobs.size() >= cfg.maxAlive()) return "capacity";
        double x = Json.number(s.get("x"), Double.NaN);
        double z = Json.number(s.get("z"), Double.NaN);
        if (!Double.isFinite(x) || !Double.isFinite(z)) return "bad_point";
        Location pl = p.getLocation();
        if (Math.hypot(x - pl.getX(), z - pl.getZ()) > cfg.maxSpawnDistance()) return "too_far";
        int yHint = (int) Math.floor(Json.number(s.get("y"), pl.getY()));
        EntityType type = Registry.ENTITY_TYPE.get(NamespacedKey.minecraft(kind));
        if (type == null || type.getEntityClass() == null || !Mob.class.isAssignableFrom(type.getEntityClass())) return "unknown_kind";
        Location at = spot(w, x, z, yHint, height(kind), kind.equals("drowned"));
        if (at == null) return "no_spot";
        at.setYaw((float) Math.toDegrees(Math.atan2(-(pl.getX() - at.getX()), pl.getZ() - at.getZ())));
        Entity e = w.spawn(at, type.getEntityClass(), ent -> {
            Mob m = (Mob) ent;
            m.getPersistentDataContainer().set(key, PersistentDataType.INTEGER, did);
            m.setRemoveWhenFarAway(false);
            m.setPersistent(false); // в мир не сохраняются: после перезапуска сервера мобов Директора нет
            if (m instanceof Ageable a) a.setAdult();
            MobGoals goals = Bukkit.getMobGoals();
            goals.removeAllGoals(m, GoalType.TARGET);
            if (m instanceof Creature c) {
                goals.removeGoal(c, VanillaGoal.RANDOM_STROLL);
                goals.removeGoal(c, VanillaGoal.WATER_AVOIDING_RANDOM_STROLL);
            }
        });
        if (!(e instanceof Mob mob) || !mob.isValid() || mob.isDead()) return "spawn_blocked";
        Entity vehicle = mob.getVehicle(); // куриный жокей: курица не наша
        if (vehicle != null) {
            vehicle.eject();
            vehicle.remove();
        }
        Ctl c = new Ctl(mob, did, kind);
        c.label = kind;
        mobs.put(mob.getEntityId(), c);
        mob.setTarget(null); // где стример, моб узнает сам (зрение, слух) — Директор ему не подсказывает
        if (labels) showLabel(c);
        spawned++;
        return mob.getEntityId();
    }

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
        if (y != maincraft.bridge.chaos.SpotFinder.NO_GROUND) return new Location(w, bx + 0.5, y, bz + 0.5);
        if (!swimmer || !w.isChunkLoaded(bx >> 4, bz >> 4)) return null;
        for (int i = 0; i <= 16; i++) {
            int yy = yHint + ((i % 2 == 0) ? i / 2 : -(i + 1) / 2);
            Block feet = w.getBlockAt(bx, yy, bz);
            Block head = w.getBlockAt(bx, yy + 1, bz);
            if (feet.getType() == Material.WATER && (head.getType() == Material.WATER || head.isPassable())) return new Location(w, bx + 0.5, yy, bz + 0.5);
        }
        return null;
    }

    private CompletionStage<ControlResult> terrain(JsonObject d, Player p) {
        if (job != null) return ControlResult.fail("busy").now();
        Long x0 = Json.integer(d.get("x0"));
        Long z0 = Json.integer(d.get("z0"));
        Long w = Json.integer(d.get("w"));
        Long dd = Json.integer(d.get("d"));
        if (x0 == null || z0 == null || w == null || dd == null) return ControlResult.fail("bad_request").now();
        if (w < TerrainSlice.MIN_SIDE || dd < TerrainSlice.MIN_SIDE || w > TerrainSlice.MAX_SIDE || dd > TerrainSlice.MAX_SIDE) return ControlResult.fail("bad_size").now();
        Location l = p.getLocation();
        int sx = l.getBlockX();
        int sy = l.getBlockY();
        int sz = l.getBlockZ();
        if (sx < x0 || sz < z0 || sx >= x0 + w || sz >= z0 + dd) return ControlResult.fail("out_of_area").now();
        job = new TerrainJob(p.getWorld(), x0.intValue(), z0.intValue(), w.intValue(), dd.intValue(), sx, sy, sz);
        area = new int[] {job.x0, job.z0, job.x0 + job.w, job.z0 + job.d};
        dirty = false;
        terrainJobs++;
        capture(); // первые чанки — сразу, остальные — в следующих тиках
        return job.future;
    }

    /** Снимки следующих чанков задания (не больше chunksPerTick за тик); все сняты — расчёт в фоне. */
    private void capture() {
        TerrainJob j = job;
        if (j == null || j.submitted) return;
        long t0 = System.nanoTime();
        int n = 0;
        while (j.next < j.chunks.size() && n < cfg.chunksPerTick()) {
            long[] c = j.chunks.get(j.next++);
            int cx = (int) c[0];
            int cz = (int) c[1];
            if (!j.world.isChunkLoaded(cx, cz)) continue; // незагруженный чанк не грузим: клетки будут UNKNOWN
            j.snaps.put(SnapshotVoxels.key(cx, cz), j.world.getChunkAt(cx, cz).getChunkSnapshot(false, false, false));
            n++;
        }
        j.mainMs += (System.nanoTime() - t0) / 1e6;
        if (j.next < j.chunks.size()) return;
        j.submitted = true;
        terrainMainMax = Math.max(terrainMainMax, j.mainMs);
        int minY = j.world.getMinHeight();
        int maxY = j.world.getMaxHeight();
        async.execute(() -> {
            long a0 = System.nanoTime();
            try {
                TerrainSlice s = TerrainSlice.compute(new SnapshotVoxels(j.snaps, table, minY, maxY), j.x0, j.z0, j.w, j.d, j.sx, j.sy, j.sz, minY, maxY);
                double ms = (System.nanoTime() - a0) / 1e6;
                terrainAsyncLast = ms;
                JsonObject o = s.toJson();
                o.addProperty("chunks", j.snaps.size());
                o.add("mainMs", Json.num(TickStats.round3(j.mainMs)));
                o.add("asyncMs", Json.num(TickStats.round3(ms)));
                j.future.complete(ControlResult.ok("terrain", o));
            } catch (RuntimeException e) {
                j.future.complete(ControlResult.fail("host_error", e.toString()));
            }
        });
    }

    // ------------------------------------------------------------------ тик

    /** Тик хоста (главный поток): приказы → цели и пути, снимки среза, таймаут кадров. */
    public void tick() {
        if (job != null && job.future.isDone()) job = null;
        if (job != null) capture();
        long n0 = tick.getAsLong();
        if (n0 % 20 == 0 && blocks.tempCount() > 0) revertDue(n0);
        if (mobs.isEmpty()) {
            if (!events.isEmpty() && !directing()) events.clear(); // Директор пропал: события о стримере некому отдать
            return;
        }
        long t0 = System.nanoTime();
        if (clock.getAsLong() - lastFrameAt > cfg.orphanSeconds() * 1000L) {
            orphaned += clear();
            return;
        }
        long n = tick.getAsLong();
        Player p = streamer.get();
        for (Iterator<Ctl> it = mobs.values().iterator(); it.hasNext(); ) {
            Ctl c = it.next();
            Mob m = c.mob;
            if (!m.isValid() || m.isDead()) {
                it.remove();
                continue;
            }
            if (c.ability != null) tickAbility(c, n, p);
            switch (c.mode) {
                case 2 -> {
                    if (p != null && m.getTarget() != p && p.getWorld() == m.getWorld()) m.setTarget(p);
                }
                case 3 -> stand(c, p);
                case 4 -> {
                    if (c.guard.active(n) && p != null && p.getWorld() == m.getWorld()) lunge(c, p, n);
                    else stand(c, p);
                }
                case 1 -> {
                    if (m.getTarget() != null) m.setTarget(null);
                    if (m.isAggressive()) m.setAggressive(false);
                    if ((n + m.getEntityId()) % REPATH_EVERY != 0) break;
                    Pathfinder pf = m.getPathfinder();
                    Location l = m.getLocation();
                    double moved = Double.isNaN(c.px) ? Double.MAX_VALUE : Math.abs(c.gx - c.px) + Math.abs(c.gy - c.py) + Math.abs(c.gz - c.pz);
                    double far = Math.hypot(l.getX() - c.gx, l.getZ() - c.gz);
                    if (moved > 1.5 || (!pf.hasPath() && far > 1.5)) {
                        pf.moveTo(new Location(m.getWorld(), c.gx, c.gy, c.gz), c.speed);
                        c.px = c.gx;
                        c.py = c.gy;
                        c.pz = c.gz;
                        paths++;
                    }
                }
                default -> {
                    stand(c, p);
                }
            }
        }
        tickMs.add((System.nanoTime() - t0) / 1e6);
    }

    /** Стоять (без цели и пути) и смотреть на точку приказа, если она есть. */
    private void stand(Ctl c, Player p) {
        Mob m = c.mob;
        if (m.getTarget() != null) m.setTarget(null);
        if (m.isAggressive()) m.setAggressive(false);
        if (m.getPathfinder().hasPath()) m.getPathfinder().stopPathfinding();
        c.px = Double.NaN;
        c.lungePathAt = 0;
        if (c.look) m.lookAt(c.lx, c.ly, c.lz);
    }

    /**
     * Рывок (окно StrikeGuard открыто): моб сам бежит к стримеру и бьёт, как только дотянулся. Засчитать ли удар,
     * решает onStrike (окно, один удар, линия видимости); игрок в кадрах неуязвимости удар не принимает — замах
     * повторится через SWING_EVERY тиков, пока окно открыто.
     */
    private void lunge(Ctl c, Player p, long n) {
        Mob m = c.mob;
        if (m.getTarget() != null) m.setTarget(null);
        if (!m.isAggressive()) m.setAggressive(true); // зомби поднимает руки: рывок виден
        m.lookAt(p);
        c.px = Double.NaN;
        if (n >= c.swingAt && inMeleeReach(m.getBoundingBox(), p.getBoundingBox()) && m.hasLineOfSight(p)) {
            c.swingAt = n + SWING_EVERY;
            m.swingMainHand();
            m.attack(p);
            return;
        }
        if (n >= c.lungePathAt || !m.getPathfinder().hasPath()) {
            c.lungePathAt = n + LUNGE_REPATH;
            if (m.getPathfinder().moveTo(p, LUNGE_SPEED)) paths++;
        }
    }

    /** Досягает ли моб цели ударом: рамка моба шире на MELEE_REACH по горизонтали пересекает рамку цели. */
    static boolean inMeleeReach(BoundingBox mob, BoundingBox target) {
        return mob.clone().expand(MELEE_REACH, 0, MELEE_REACH).overlaps(target);
    }

    /** Начало предупреждения: рык (звук вида) и частицы над головой — зритель и стример видят замах. */
    private void growl(Ctl c) {
        windups++;
        Mob m = c.mob;
        Location l = m.getEyeLocation();
        Sound snd = switch (c.kind) {
            case "spider" -> Sound.ENTITY_SPIDER_AMBIENT;
            case "enderman" -> Sound.ENTITY_ENDERMAN_STARE;
            case "vindicator" -> Sound.ENTITY_VINDICATOR_CELEBRATE;
            case "husk" -> Sound.ENTITY_HUSK_AMBIENT;
            case "drowned" -> Sound.ENTITY_DROWNED_AMBIENT;
            default -> Sound.ENTITY_ZOMBIE_AMBIENT;
        };
        m.getWorld().playSound(l, snd, 1.2f, 0.7f);
        m.getWorld().spawnParticle(Particle.ANGRY_VILLAGER, l.clone().add(0, 0.5, 0), 3, 0.25, 0.1, 0.25, 0);
    }

    // ------------------------------------------------------------------ способности

    private static String abilityKind(String a) {
        return a == null || !ABILITIES.contains(a) ? null : a;
    }

    private void refuseAbility(String type, String why) {
        abilityRefused.merge(type + ":" + why, 1, Integer::sum);
    }

    /** Приказ способности: проверка и начало (ломание и постановка занимают время, телепорт — сразу). */
    private void startAbility(Ctl c, JsonObject a, long now) {
        String type = abilityKind(Json.string(a.get("type")));
        if (type == null) return;
        if (c.ability != null && c.ability.equals(type) && type.equals("tower")) return;
        int x = (int) Math.floor(Json.number(a.get("x"), Double.NaN));
        int y = (int) Math.floor(Json.number(a.get("y"), Double.NaN));
        int z = (int) Math.floor(Json.number(a.get("z"), Double.NaN));
        if (!type.equals("tower") && (x == Integer.MIN_VALUE || !Double.isFinite(Json.number(a.get("x"), Double.NaN)) || !Double.isFinite(Json.number(a.get("y"), Double.NaN))
                || !Double.isFinite(Json.number(a.get("z"), Double.NaN)))) {
            refuseAbility(type, "bad_point");
            return;
        }
        if (type.equals("teleport")) {
            teleport(c, x, y, z, now);
            return;
        }
        if (c.ability != null && c.ability.equals(type) && c.ax == x && c.ay == y && c.az == z) return; // уже в работе
        c.ability = type;
        c.ax = x;
        c.ay = y;
        c.az = z;
        c.abilitySince = now;
    }

    private void tickAbility(Ctl c, long now, Player p) {
        String type = c.ability;
        int need = type.equals("break") ? BREAK_TICKS : PLACE_TICKS;
        Mob m = c.mob;
        Location l = m.getLocation();
        if (type.equals("tower")) {
            c.ax = l.getBlockX();
            c.ay = l.getBlockY();
            c.az = l.getBlockZ();
        } else if (Math.hypot(l.getX() - (c.ax + 0.5), l.getZ() - (c.az + 0.5)) > ABILITY_REACH || Math.abs(l.getY() - c.ay) > 4) {
            refuseAbility(type, "far");
            c.ability = null;
            return;
        }
        if (now - c.abilitySince < need) {
            if (type.equals("break") && (now - c.abilitySince) % 5 == 0) m.swingMainHand();
            return;
        }
        c.ability = null;
        World w = m.getWorld();
        if (!w.isChunkLoaded(c.ax >> 4, c.az >> 4) || !inArea(c.ax, c.az)) {
            refuseAbility(type, "outside");
            return;
        }
        Block b = w.getBlockAt(c.ax, c.ay, c.az);
        long pos = TempBlocks.pack(c.ax, c.ay, c.az);
        switch (type) {
            case "break" -> {
                // только блок, который стример поставил во время шоу; временный булыжник мобов — тоже можно
                if (!blocks.breakable(pos) && !blocks.isTemp(pos)) {
                    refuseAbility(type, "not_streamer_block");
                    return;
                }
                BlockData was = b.getBlockData();
                w.spawnParticle(Particle.BLOCK, b.getLocation().add(0.5, 0.5, 0.5), 24, 0.3, 0.3, 0.3, was);
                w.playSound(b.getLocation(), was.getSoundGroup().getBreakSound(), 1f, 0.9f);
                b.setType(Material.AIR, true);
                blocks.broken(pos);
                blocks.forget(pos);
                touch(w, c.ax, c.az);
                abilityDone.merge(type, 1, Integer::sum);
            }
            case "place" -> {
                if (!placeable(b, p)) {
                    refuseAbility(type, "occupied");
                    return;
                }
                if (!placeTemp(b, now)) refuseAbility(type, "temp_cap");
                else abilityDone.merge(type, 1, Integer::sum);
            }
            case "tower" -> {
                // моб поднимается на блок и ставит булыжник туда, где стоял; над головой нужно 2 свободных блока
                Block feet = w.getBlockAt(c.ax, c.ay, c.az);
                Block h1 = w.getBlockAt(c.ax, c.ay + (int) Math.ceil(height(c.kind)), c.az);
                Block h2 = w.getBlockAt(c.ax, c.ay + (int) Math.ceil(height(c.kind)) + 1, c.az);
                if (!feet.isPassable() || feet.isLiquid() || !h1.isPassable() || !h2.isPassable() || (p != null && p.getLocation().getBlockX() == c.ax && p.getLocation().getBlockZ() == c.az)) {
                    refuseAbility(type, "no_room");
                    return;
                }
                if (p != null && l.getY() > p.getLocation().getY() + 2) {
                    refuseAbility(type, "high_enough");
                    return;
                }
                if (!blocks.canPlace()) {
                    refuseAbility(type, "temp_cap");
                    return;
                }
                m.teleport(l.clone().add(0, 1.05, 0));
                if (placeTemp(feet, now)) abilityDone.merge(type, 1, Integer::sum);
            }
            default -> {
            }
        }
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

    private boolean placeTemp(Block b, long now) {
        long pos = TempBlocks.pack(b.getX(), b.getY(), b.getZ());
        BlockData was = b.getBlockData();
        if (!blocks.placed(pos, was, now, cfg.tempBlockSeconds() * 20)) return false;
        b.setType(Material.COBBLESTONE, false);
        b.getWorld().playSound(b.getLocation(), Sound.BLOCK_STONE_PLACE, 1f, 1f);
        touch(b.getWorld(), b.getX(), b.getZ());
        return true;
    }

    /** Эндермен: телепорт в стоячую клетку в 32 блоках, не ближе 2 блоков к стримеру, раз в 2 с. */
    private void teleport(Ctl c, int x, int y, int z, long now) {
        if (!(c.mob instanceof Enderman)) {
            refuseAbility("teleport", "not_enderman");
            return;
        }
        if (now < c.teleportReadyAt) {
            refuseAbility("teleport", "cooldown");
            return;
        }
        Mob m = c.mob;
        World w = m.getWorld();
        Location l = m.getLocation();
        if (Math.hypot(l.getX() - (x + 0.5), l.getZ() - (z + 0.5)) > 32 || !w.isChunkLoaded(x >> 4, z >> 4) || !inArea(x, z)) {
            refuseAbility("teleport", "far");
            return;
        }
        Player p = streamer.get();
        if (p != null && p.getWorld() == w && Math.hypot(p.getLocation().getX() - (x + 0.5), p.getLocation().getZ() - (z + 0.5)) < 2) {
            refuseAbility("teleport", "streamer");
            return;
        }
        int ground = new BukkitTerrain(w).ground(x, z, y, 4, 3);
        if (ground == maincraft.bridge.chaos.SpotFinder.NO_GROUND || w.getBlockAt(x, ground, z).isLiquid()) {
            refuseAbility("teleport", "no_spot");
            return;
        }
        Location to = new Location(w, x + 0.5, ground, z + 0.5, l.getYaw(), l.getPitch());
        w.playSound(l, Sound.ENTITY_ENDERMAN_TELEPORT, 1f, 1f);
        if (m.teleport(to)) {
            w.playSound(to, Sound.ENTITY_ENDERMAN_TELEPORT, 1f, 1f);
            c.teleportReadyAt = now + TELEPORT_COOLDOWN;
            abilityDone.merge("teleport", 1, Integer::sum);
        } else refuseAbility("teleport", "blocked");
    }

    private boolean inArea(int x, int z) {
        int[] a = area;
        return a != null && x >= a[0] && z >= a[1] && x < a[2] && z < a[3];
    }

    /** Вернуть временные блоки, срок которых вышел (только если там всё ещё наш булыжник). */
    private void revertDue(long now) {
        for (TempBlocks.Entry<BlockData> e : blocks.due(now)) revert(e);
    }

    private void revert(TempBlocks.Entry<BlockData> e) {
        World w = null;
        Player p = streamer.get();
        if (p != null) w = p.getWorld();
        if (w == null) w = Bukkit.getWorlds().isEmpty() ? null : Bukkit.getWorlds().get(0);
        if (w == null) return;
        int x = TempBlocks.x(e.pos());
        int y = TempBlocks.y(e.pos());
        int z = TempBlocks.z(e.pos());
        if (!w.isChunkLoaded(x >> 4, z >> 4)) return;
        Block b = w.getBlockAt(x, y, z);
        if (b.getType() != Material.COBBLESTONE) return; // стример уже сломал или заменил — не трогаем
        // стример стоит в клетке, куда вернётся вода или воздух, — безопасно; блок под ногами стримера не убираем
        if (p != null && p.getWorld() == w && p.getLocation().getBlockX() == x && p.getLocation().getBlockZ() == z && p.getLocation().getBlockY() == y + 1) {
            blocks.placed(e.pos(), e.original(), tick.getAsLong(), 200);
            return;
        }
        b.setBlockData(e.original(), true);
        reverted++;
        touch(w, x, z);
    }

    /** Вернуть все временные блоки (clean, выключение, clear). */
    public int revertAll() {
        int before = reverted;
        for (TempBlocks.Entry<BlockData> e : blocks.drain()) revert(e);
        return reverted - before;
    }

    /**
     * Убрать всех мобов Директора (переход в clean, выключение плагина, сервис пропал): отслеживаемых и, на всякий
     * случай, любые сущности мира с меткой Директора (метку несёт и копия моба, если её сделал не плагин).
     */
    public int clear() {
        int n = 0;
        for (Ctl c : mobs.values()) {
            if (c.mob.isValid()) {
                c.mob.remove();
                n++;
            }
        }
        mobs.clear();
        events.clear();
        n += sweepStale();
        revertAll();
        return n;
    }

    /** Переход в clean и выключение: мобов нет, срез не считается. */
    public JsonObject endAll(String reason) {
        JsonObject o = new JsonObject();
        o.addProperty("director", clear());
        blocks.clearStreamer();
        if (job != null) job.future.complete(ControlResult.fail(reason));
        job = null;
        return o;
    }

    // ------------------------------------------------------------------ события мира

    /**
     * Директор на связи: шоу идёт и кадры приходят (последний — не дольше orphanSeconds назад). События о стримере
     * (поставил блок, ранен, умер) нужны Директору и без мобов на сцене: в режиме «Чужой» все охотники бывают в тени,
     * а привычку «ставит стены» Директор копит и тогда.
     */
    private boolean directing() {
        return frames > 0 && show.getAsBoolean() && clock.getAsLong() - lastFrameAt <= cfg.orphanSeconds() * 1000L;
    }

    private void push(JsonObject e) {
        if (events.size() >= MAX_EVENTS) {
            events.removeFirst();
            droppedEvents++;
        }
        events.addLast(e);
    }

    private JsonArray drainEvents() {
        JsonArray a = new JsonArray();
        while (!events.isEmpty() && a.size() < MAX_EVENTS_PER_ACK) a.add(events.removeFirst());
        return a;
    }

    private boolean ours(Entity e) {
        return e != null && mobs.containsKey(e.getEntityId());
    }

    /** Кто нанёс удар: сущность-источник (стрелок у снаряда). */
    private static Entity source(EntityDamageEvent e) {
        if (!(e instanceof EntityDamageByEntityEvent ee)) return null;
        Entity d = ee.getDamager();
        if (d instanceof Projectile pr) {
            ProjectileSource s = pr.getShooter();
            return s instanceof Entity se ? se : null;
        }
        return d;
    }

    private static String via(EntityDamageEvent e) {
        if (!(e instanceof EntityDamageByEntityEvent ee)) return "other";
        Entity d = ee.getDamager();
        if (d instanceof Projectile) return "arrow";
        if (d instanceof Creeper || e.getCause() == EntityDamageEvent.DamageCause.ENTITY_EXPLOSION) return "explosion";
        return "melee";
    }

    /**
     * Честный удар: ближний бой моба Директора по стримеру — только после предупреждения, в окне рывка, один раз и
     * при линии видимости. Дальний бой (снаряд) и взрыв не проверяются: у них своё ванильное предупреждение.
     */
    @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
    public void onStrike(EntityDamageByEntityEvent e) {
        if (mobs.isEmpty()) return;
        Entity d = e.getDamager();
        Ctl c = d == null ? null : mobs.get(d.getEntityId());
        if (c == null || d instanceof Projectile || c.kind.equals("creeper")) return;
        if (e.getCause() == EntityDamageEvent.DamageCause.ENTITY_EXPLOSION) return;
        Player p = streamer.get();
        if (p == null || e.getEntity() != p) {
            // мобы Директора охотятся только на стримера: зрители и другие игроки не задеваются
            if (e.getEntity() instanceof Player) e.setCancelled(true);
            return;
        }
        long now = tick.getAsLong();
        if (!c.mob.hasLineOfSight(p)) {
            strikesThroughWall++;
            e.setCancelled(true);
            return;
        }
        if (!c.guard.allowHit(now)) {
            strikesRefused++;
            e.setCancelled(true);
            return;
        }
        strikesAllowed++;
    }

    /** Вид шума Директора и его радиус (блоков) по игровому событию сервера; null — не шум для охотников. */
    static String noiseKind(String gameEvent) {
        return switch (gameEvent) {
            case "step", "swim", "splash", "projectile_shoot", "block_place", "block_destroy", "hit_ground", "eat", "entity_damage", "explode", "prime_fuse",
                    "container_open", "block_open", "item_interact_start" -> gameEvent;
            default -> null;
        };
    }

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

    /** Шумы стримера (и взрывы рядом с ним) — событием noise, если рядом есть кому услышать (NoiseGate). */
    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onGameEvent(GenericGameEvent e) {
        if (mobs.isEmpty()) return;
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
        for (Ctl c : mobs.values()) {
            Location m = c.mob.getLocation();
            if (m.getWorld() != l.getWorld()) continue;
            nearest = Math.min(nearest, Math.hypot(m.getX() - l.getX(), m.getZ() - l.getZ()));
        }
        if (!noise.accept(kind, r, nearest, tick.getAsLong())) return;
        JsonObject o = new JsonObject();
        o.addProperty("type", "noise");
        o.addProperty("kind", kind);
        o.add("x", Json.num(Math.round(l.getX() * 100) / 100.0));
        o.add("y", Json.num(Math.round(l.getY() * 100) / 100.0));
        o.add("z", Json.num(Math.round(l.getZ() * 100) / 100.0));
        o.add("radius", Json.num(r));
        push(o);
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onDamage(EntityDamageEvent e) {
        if (mobs.isEmpty() && !directing()) return;
        Entity victim = e.getEntity();
        Player p = streamer.get();
        if (ours(victim)) {
            JsonObject o = new JsonObject();
            o.addProperty("type", "mob_hurt");
            o.addProperty("id", victim.getEntityId());
            o.add("amount", Json.num(TickStats.round3(e.getFinalDamage())));
            o.addProperty("byBot", p != null && source(e) == p);
            o.addProperty("via", via(e));
            push(o);
        } else if (p != null && victim == p && directing()) {
            Entity src = source(e);
            JsonObject o = new JsonObject();
            o.addProperty("type", "bot_hurt");
            o.addProperty("by", ours(src) ? src.getEntityId() : null);
            o.add("amount", Json.num(TickStats.round3(e.getFinalDamage())));
            String how = via(e);
            o.addProperty("via", how);
            // удар ближнего боя прошёл onStrike: сколько тиков моб предупреждал перед ним (живая проверка честности)
            Ctl c = ours(src) && how.equals("melee") ? mobs.get(src.getEntityId()) : null;
            if (c != null && c.guard.lastHitWindup() >= 0) o.addProperty("windup", c.guard.lastHitWindup());
            push(o);
        }
    }

    /**
     * Ванильное превращение (зомби под водой → утопленник, кадавр → зомби, скелет в рыхлом снегу → зимогор) делает
     * из моба Директора новую сущность с той же подписью: ни Директор, ни плагин о ней не знают, и CLEAN RUN её не
     * уберёт (нашёл полный стресс, сцена «вода»). Мобы Директора — его марионетки: превращение отменяется, Spigot сам
     * останавливает таймер превращения (без повтора события каждый тик).
     */
    @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
    public void onTransform(EntityTransformEvent e) {
        if (ours(e.getEntity())) {
            e.setCancelled(true);
            transformsBlocked++;
        }
    }

    @EventHandler(priority = EventPriority.MONITOR)
    public void onDeath(EntityDeathEvent e) {
        LivingEntity le = e.getEntity();
        Player p = streamer.get();
        if (ours(le)) {
            Location l = le.getLocation();
            JsonObject o = new JsonObject();
            o.addProperty("type", "mob_died");
            o.addProperty("id", le.getEntityId());
            o.addProperty("byBot", p != null && le.getKiller() == p);
            o.add("x", Json.num(Math.round(l.getX() * 100) / 100.0));
            o.add("y", Json.num(Math.round(l.getY() * 100) / 100.0));
            o.add("z", Json.num(Math.round(l.getZ() * 100) / 100.0));
            push(o);
            mobs.remove(le.getEntityId());
        } else if (p != null && le == p && directing()) {
            EntityDamageEvent last = le.getLastDamageCause();
            Entity src = last == null ? null : source(last);
            JsonObject o = new JsonObject();
            o.addProperty("type", "bot_died");
            o.addProperty("by", ours(src) ? src.getEntityId() : null);
            push(o);
        }
    }

    private void touch(World w, int x, int z) {
        int[] a = area;
        if (a == null || dirty) return;
        Player p = streamer.get();
        if (p == null || p.getWorld() != w) return;
        if (x >= a[0] && z >= a[1] && x < a[2] && z < a[3]) dirty = true;
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onPlace(BlockPlaceEvent e) {
        Block b = e.getBlockPlaced();
        touch(b.getWorld(), b.getX(), b.getZ());
        long pos = TempBlocks.pack(b.getX(), b.getY(), b.getZ());
        blocks.forget(pos); // на месте нашего временного блока теперь блок игрока — возвращать нечего
        Player p = streamer.get();
        if (p != null && e.getPlayer() == p && show.getAsBoolean()) {
            blocks.streamerPlaced(pos);
            JsonObject o = new JsonObject();
            o.addProperty("type", "bot_placed");
            o.addProperty("x", b.getX());
            o.addProperty("y", b.getY());
            o.addProperty("z", b.getZ());
            if (directing()) push(o);
        }
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onBreak(BlockBreakEvent e) {
        Block b = e.getBlock();
        touch(b.getWorld(), b.getX(), b.getZ());
        long pos = TempBlocks.pack(b.getX(), b.getY(), b.getZ());
        blocks.broken(pos);
        if (blocks.isTemp(pos)) {
            e.setDropItems(false); // булыжник мобов — не добыча
            blocks.forget(pos);
        }
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onExplode(EntityExplodeEvent e) {
        for (Block b : e.blockList()) {
            long pos = TempBlocks.pack(b.getX(), b.getY(), b.getZ());
            blocks.broken(pos);
            blocks.forget(pos);
            touch(b.getWorld(), b.getX(), b.getZ());
        }
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onBlockExplode(BlockExplodeEvent e) {
        for (Block b : e.blockList()) {
            touch(b.getWorld(), b.getX(), b.getZ());
            if (dirty) return;
        }
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onChange(EntityChangeBlockEvent e) {
        Block b = e.getBlock();
        touch(b.getWorld(), b.getX(), b.getZ());
    }

    // ------------------------------------------------------------------ состояние

    public int alive() {
        return mobs.size();
    }

    /** Для /bridge и отчёта стресс-теста. */
    public JsonObject stats() {
        JsonObject o = new JsonObject();
        o.addProperty("alive", mobs.size());
        o.addProperty("spawned", spawned);
        o.add("failed", Json.GSON.toJsonTree(failed));
        o.addProperty("frames", frames);
        o.addProperty("orders", orders);
        o.addProperty("paths", paths);
        o.addProperty("labels", labels);
        o.addProperty("terrainJobs", terrainJobs);
        o.add("terrainMainMaxMs", Json.num(TickStats.round3(terrainMainMax)));
        o.add("terrainAsyncLastMs", Json.num(TickStats.round3(terrainAsyncLast)));
        TickStats.Summary t = tickMs.summary();
        o.add("tickP99Ms", Json.num(TickStats.round3(t.p99())));
        o.add("tickMaxMs", Json.num(TickStats.round3(t.max())));
        TickStats.Summary f = frameMs.summary();
        o.add("frameP99Ms", Json.num(TickStats.round3(f.p99())));
        o.add("frameMaxMs", Json.num(TickStats.round3(f.max())));
        o.addProperty("orphaned", orphaned);
        o.addProperty("transformsBlocked", transformsBlocked);
        o.addProperty("droppedEvents", droppedEvents);
        o.addProperty("errors", errors);
        JsonObject st = new JsonObject();
        st.addProperty("windups", windups);
        st.addProperty("allowed", strikesAllowed);
        st.addProperty("refused", strikesRefused);
        st.addProperty("throughWall", strikesThroughWall);
        o.add("strikes", st);
        JsonObject ns = new JsonObject();
        ns.addProperty("passed", noise.passed());
        ns.addProperty("far", noise.far());
        ns.addProperty("throttled", noise.throttled());
        o.add("noises", ns);
        JsonObject ab = new JsonObject();
        ab.add("done", Json.GSON.toJsonTree(abilityDone));
        ab.add("refused", Json.GSON.toJsonTree(abilityRefused));
        ab.addProperty("tempBlocks", blocks.tempCount());
        ab.addProperty("streamerBlocks", blocks.streamerCount());
        ab.addProperty("reverted", reverted);
        o.add("abilities", ab);
        return o;
    }
}
