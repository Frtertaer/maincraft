package maincraft.bridge.chaos;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import maincraft.bridge.hub.ControlResult;
import maincraft.bridge.protocol.Json;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.Bukkit;
import org.bukkit.Difficulty;
import org.bukkit.GameEvent;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.Registry;
import org.bukkit.Sound;
import org.bukkit.SoundCategory;
import org.bukkit.World;
import org.bukkit.attribute.Attribute;
import org.bukkit.attribute.AttributeInstance;
import org.bukkit.entity.Display;
import org.bukkit.entity.Entity;
import org.bukkit.entity.EntityType;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Mob;
import org.bukkit.entity.Monster;
import org.bukkit.entity.Player;
import org.bukkit.entity.Pose;
import org.bukkit.entity.TextDisplay;
import org.bukkit.entity.Warden;
import org.bukkit.persistence.PersistentDataType;
import org.bukkit.util.Vector;

import java.util.ArrayList;
import java.util.EnumSet;
import java.util.HashSet;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.SplittableRandom;
import java.util.UUID;
import java.util.concurrent.CompletionStage;
import java.util.function.BiConsumer;
import java.util.function.LongSupplier;
import java.util.function.Supplier;

/**
 * Хост хаоса на настоящем сервере: исполняет control.chaos от приложения (его ChaosDirector уже решил, что, когда
 * и с какими параметрами) и честно отвечает, получилось ли. Те же воздействия и причины отказа, что у хоста
 * песочницы (modules/chaos-director/sim/host.js); параметры клиента сервер не принимает на веру — проверяет и
 * ограничивает. Ни одно воздействие не наносит урон само.
 *
 * Отказы: unknown_effect (нет в каталоге), unsupported (vote_torture решается голосованием в приложении), clean_mode,
 * donations_off (воздействие от зрителей при выключенном donations.triggerGameplay), offline (стримера нет на сервере),
 * peaceful (мирная сложность), capacity, no_spot, spawn_blocked, unknown_kind, no_warden, warden_far, warden_busy,
 * unknown_variant, unknown_archetype, no_boss, no_mob, host_error. При выключенном donations.showTextInWorld текст
 * и ники зрителей до мира не доходят (DonationPolicy).
 *
 * Только главный поток сервера.
 */
public final class ChaosHost {
    public static final List<String> CATALOG = List.of("taunt", "menace_surge", "inventory_curse", "boss_mutation", "warden_lure", "nemesis", "vote_torture");
    public static final List<String> NEMESIS_KINDS = List.of("vindicator", "zombie", "husk", "spider", "enderman", "creeper", "witch", "skeleton", "pillager");
    public static final List<String> ARCHETYPES = List.of("berserker", "stalker", "food_hunter");
    public static final List<String> CURSES = List.of("rotten_food", "shuffle_hotbar");
    static final int TAUNT_TICKS = 80;
    static final double BOSS_RANGE = 32;
    static final double NEMESIS_RANGE = 64;
    static final double TAUNT_RANGE = 16;
    static final double WARDEN_SEARCH = 64;
    static final double WARDEN_HEAR = 48;

    /** Ключи PDC: метки мобов от зрителей, оригинал проклятой еды. */
    public record Keys(NamespacedKey chaos, NamespacedKey nemesis, NamespacedKey mutation, NamespacedKey curse) {}

    private final ChaosConfig cfg;
    private final Keys keys;
    private final Supplier<Player> streamer;
    private final BiConsumer<String, JsonObject> publish;
    private final LongSupplier tick;
    private final java.util.function.BooleanSupplier show;
    private final DonationPolicy donations;
    private final SplittableRandom rng;
    private final InventoryCurse curse;
    private final Mutations mutations;
    private final Map<TextDisplay, Long> taunts = new LinkedHashMap<>();
    private final Map<String, Integer> executed = new LinkedHashMap<>();
    private final Map<String, Integer> failed = new LinkedHashMap<>();
    /** Время исполнения воздействий на главном потоке, мс (поиск точки, появление мобов, лучи): последние 16 и максимум. */
    private final Map<String, java.util.ArrayDeque<Double>> execMs = new LinkedHashMap<>();
    private final Map<String, Double> execMaxMs = new LinkedHashMap<>();
    private int errors;
    /** Исполнение дольше SLOW_MS: последние 8 с разбивкой по фазам и временем сборки мусора за исполнение. */
    private static final double SLOW_MS = 25;
    private final java.util.ArrayDeque<JsonObject> slow = new java.util.ArrayDeque<>();
    /** Первое исполнение каждого эффекта — с той же разбивкой, какой бы ни была длительность. */
    private final Map<String, JsonObject> firstExec = new LinkedHashMap<>();
    /** Фазы текущего исполнения, мс (точка, появление, цель, проверка взгляда); заполняют spawnOutOfSight и nemesis. */
    private final Map<String, Double> phases = new LinkedHashMap<>();
    /** Прогрев поиска точки у стримера при его входе (рельеф вокруг него, а не у точки появления мира), мс. */
    private UUID warmedFor;
    private double joinWarmMs = -1;
    private int nemesisSpawned;
    private int nemesisInSight;

    /**
     * @param streamer стример сейчас (null — не на сервере)
     * @param publish публикация сообщения потока (chaos.event) в мост
     * @param tick текущий тик сервера
     * @param show режим show сейчас: в clean воздействия не исполняются (второй рубеж после хаба)
     * @param donations флаги donations.* (воздействия от зрителей)
     */
    public ChaosHost(ChaosConfig cfg, Keys keys, Supplier<Player> streamer, BiConsumer<String, JsonObject> publish, LongSupplier tick,
                     java.util.function.BooleanSupplier show, DonationPolicy donations) {
        this.cfg = cfg;
        this.keys = keys;
        this.streamer = streamer;
        this.publish = publish;
        this.tick = tick;
        this.show = show;
        this.donations = donations;
        this.rng = new SplittableRandom(cfg.seed());
        Set<Material> prot = EnumSet.noneOf(Material.class);
        for (String id : cfg.protectedItems()) {
            Material m = Material.matchMaterial(id);
            if (m != null) prot.add(m);
        }
        this.curse = new InventoryCurse(keys.curse(), prot, rng);
        this.mutations = new Mutations(cfg.viewHalfRad());
    }

    // ------------------------------------------------------------------ control.chaos

    /** Обработчик control.chaos {requestId, effect, params, source?, amount?}. */
    public CompletionStage<ControlResult> handle(JsonObject d, String role, String sessionId) {
        String requestId = Json.string(d.get("requestId"));
        String effect = Json.string(d.get("effect"));
        String source = Json.string(d.get("source"));
        JsonObject params = d.has("params") && d.get("params").isJsonObject() ? d.getAsJsonObject("params") : new JsonObject();
        ControlResult r;
        String refused = donations.refuse(source);
        if (effect == null || !CATALOG.contains(effect)) r = ControlResult.fail("unknown_effect");
        else if (effect.equals("vote_torture")) r = ControlResult.fail("unsupported");
        else if (!show.getAsBoolean()) r = ControlResult.fail("clean_mode");
        else if (refused != null) r = ControlResult.fail(refused);
        else {
            Player p = streamer.get();
            if (p == null || !p.isOnline()) r = ControlResult.fail("offline");
            else {
                phases.clear();
                long gc0 = gcMillis();
                long t0 = System.nanoTime();
                try {
                    // в мир — параметры без текста и ников зрителей, если так велит donations.showTextInWorld
                    r = run(effect, p, donations.worldParams(source, params));
                } catch (RuntimeException e) {
                    errors++;
                    r = ControlResult.fail("host_error", e.getMessage() != null ? e.getMessage() : e.toString());
                }
                double ms = (System.nanoTime() - t0) / 1e6;
                execMaxMs.merge(effect, ms, Math::max);
                java.util.ArrayDeque<Double> q = execMs.computeIfAbsent(effect, k -> new java.util.ArrayDeque<>());
                if (q.size() == 16) q.removeFirst();
                q.addLast(ms);
                if (ms > SLOW_MS || !firstExec.containsKey(effect)) noteSlow(effect, ms, gcMillis() - gc0);
            }
        }
        (r.ok() ? executed : failed).merge(effect == null ? "?" : effect, 1, Integer::sum);
        if (effect != null && CATALOG.contains(effect)) announce(requestId, effect, d, params, r);
        return r.now();
    }

    private void announce(String requestId, String effect, JsonObject d, JsonObject params, ControlResult r) {
        JsonObject ev = new JsonObject();
        ev.addProperty("id", requestId);
        String source = Json.string(d.get("source"));
        // пустой источник — не владелец (DonationPolicy.fromViewers): на оверлей уходит как есть, «unknown»
        ev.addProperty("source", source != null ? Names.clean(source, 16) : "unknown");
        ev.addProperty("effect", effect);
        JsonElement amount = d.get("amount");
        ev.add("amount", Json.isNumber(amount) ? Json.num(Json.number(amount, 0)) : null);
        String viewer = Json.string(params.get("donor"));
        ev.addProperty("viewer", Names.sanitizeName(viewer)); // ник как в имени немезиды: подчёркивания и дефисы остаются
        ev.addProperty("status", r.ok() ? "executed" : "failed");
        ev.addProperty("reason", r.reason());
        ev.add("target", r.target());
        // подробности для оверлея — только то, что сервер уже проверил и показал в мире
        if (r.ok() && r.data() instanceof JsonObject data) {
            for (String k : new String[] {"kind", "archetype", "text"}) {
                if (data.has(k)) ev.add(k, data.get(k));
            }
        }
        if (r.ok() && "inventory_curse".equals(effect)) ev.add("variant", r.target());
        publish.accept("chaos.event", ev);
    }

    private ControlResult run(String effect, Player p, JsonObject params) {
        return switch (effect) {
            case "nemesis" -> nemesis(p, params);
            case "menace_surge" -> surge(p, params);
            case "warden_lure" -> lure(p, params);
            case "inventory_curse" -> inventoryCurse(p, params);
            case "boss_mutation" -> mutation(p, params);
            case "taunt" -> taunt(p, params);
            default -> ControlResult.fail("unknown_effect");
        };
    }

    // ------------------------------------------------------------------ мобы от зрителей

    /** Рост моба по виду (блоки) — для проверки «вне взгляда» до появления. */
    static double height(String kind) {
        return switch (kind) {
            case "spider" -> 0.9;
            case "enderman" -> 2.9;
            case "creeper" -> 1.7;
            case "skeleton" -> 1.99;
            default -> 1.95;
        };
    }

    /** Живых мобов от зрителей в мире стримера. */
    public int chaosAlive(World w) {
        int n = 0;
        for (LivingEntity e : w.getLivingEntities()) {
            if (!e.isDead() && e.getPersistentDataContainer().has(keys.chaos(), PersistentDataType.BYTE)) n++;
        }
        return n;
    }

    private record Spawned(Mob mob, SpotFinder.Spot spot) {}

    /** Долгое или первое исполнение: эффект, мс, сборка мусора за это время (мс, по GarbageCollectorMXBean) и фазы. */
    private void noteSlow(String effect, double ms, long gcMs) {
        JsonObject o = new JsonObject();
        o.addProperty("effect", effect);
        o.add("ms", Json.num(Math.round(ms * 1000) / 1000.0));
        o.addProperty("gcMs", gcMs);
        JsonObject ph = new JsonObject();
        phases.forEach((k, v) -> ph.add(k, Json.num(Math.round(v * 1000) / 1000.0)));
        o.add("phases", ph);
        o.addProperty("first", execMs.getOrDefault(effect, new java.util.ArrayDeque<>()).size() <= 1);
        firstExec.putIfAbsent(effect, o);
        if (ms <= SLOW_MS) return;
        if (slow.size() == 8) slow.removeFirst();
        slow.addLast(o);
    }

    private static long gcMillis() {
        long t = 0;
        for (java.lang.management.GarbageCollectorMXBean b : java.lang.management.ManagementFactory.getGarbageCollectorMXBeans()) {
            long c = b.getCollectionTime();
            if (c > 0) t += c;
        }
        return t;
    }

    private void phase(String name, long t0) {
        phases.merge(name, (System.nanoTime() - t0) / 1e6, Double::sum);
    }

    /** Моб вида kind вне взгляда стримера, с меткой chaos (и nemesis), нацеленный на стримера; null — нет точки. */
    private Spawned spawnOutOfSight(Player p, String kind, double r0, double r1, java.util.function.Consumer<Mob> init) {
        EntityType type = Registry.ENTITY_TYPE.get(NamespacedKey.minecraft(kind));
        if (type == null || type.getEntityClass() == null || !Mob.class.isAssignableFrom(type.getEntityClass())) return null;
        World w = p.getWorld();
        BukkitTerrain terrain = new BukkitTerrain(w);
        long t0 = System.nanoTime();
        SpotFinder.Spot s = SpotFinder.find(Mutations.viewer(p), terrain, r0, r1, cfg.spawnPrefer(), 32, height(kind), cfg.viewHalfRad(), rng);
        phase("spot", t0);
        if (s == null) return null;
        // лицом к стримеру: yaw Minecraft — направление (−sin, cos)
        float yaw = (float) Math.toDegrees(Math.atan2(-(p.getLocation().getX() - s.x()), p.getLocation().getZ() - s.z()));
        Location at = new Location(w, s.x(), s.y(), s.z(), yaw, 0);
        java.util.function.Consumer<Entity> setup = e -> {
            Mob m = (Mob) e;
            m.getPersistentDataContainer().set(keys.chaos(), PersistentDataType.BYTE, (byte) 1);
            m.setRemoveWhenFarAway(false);
            init.accept(m);
        };
        long t1 = System.nanoTime();
        Entity e = w.spawn(at, type.getEntityClass(), setup);
        phase("spawn", t1);
        if (!(e instanceof Mob mob) || !mob.isValid() || mob.isDead()) return null;
        long t2 = System.nanoTime();
        mob.setTarget(p);
        phase("target", t2);
        return new Spawned(mob, s);
    }

    private ControlResult nemesis(Player p, JsonObject params) {
        String kind = Json.string(params.get("kind"));
        if (kind == null) kind = NEMESIS_KINDS.get(rng.nextInt(NEMESIS_KINDS.size()));
        kind = kind.toLowerCase(Locale.ROOT);
        if (!NEMESIS_KINDS.contains(kind)) return ControlResult.fail("unknown_kind");
        World w = p.getWorld();
        if (w.getDifficulty() == Difficulty.PEACEFUL) return ControlResult.fail("peaceful");
        if (chaosAlive(w) >= cfg.maxAlive()) return ControlResult.fail("capacity");
        String name = Names.name(Json.string(params.get("name")), Json.string(params.get("donor")));
        double hpMul = Math.max(1, Math.min(3, Json.number(params.get("hpMul"), 1.5)));
        Spawned sp = spawnOutOfSight(p, kind, cfg.spawnMin(), cfg.spawnMax(), m -> {
            m.getPersistentDataContainer().set(keys.nemesis(), PersistentDataType.BYTE, (byte) 1);
            m.customName(Component.text(name, NamedTextColor.RED));
            m.setCustomNameVisible(true);
            AttributeInstance hp = m.getAttribute(Attribute.GENERIC_MAX_HEALTH);
            if (hp != null) {
                hp.setBaseValue(hp.getBaseValue() * hpMul);
                m.setHealth(hp.getValue());
            }
        });
        if (sp == null) return ControlResult.fail("no_spot");
        nemesisSpawned++;
        Mob m = sp.mob();
        Location l = m.getLocation();
        // проверка после появления: моб мог сдвинуться — считаем честно по месту моба
        long tc = System.nanoTime();
        boolean seen = SpotFinder.mobVisible(Mutations.viewer(p), new BukkitTerrain(w), l.getX(), l.getY(), l.getZ(), m.getHeight(), cfg.viewHalfRad());
        phase("check", tc);
        if (seen) nemesisInSight++;
        JsonObject data = new JsonObject();
        data.addProperty("id", m.getEntityId());
        data.addProperty("kind", kind);
        data.add("x", Json.num(round2(l.getX())));
        data.add("y", Json.num(round2(l.getY())));
        data.add("z", Json.num(round2(l.getZ())));
        data.add("dist", Json.num(round2(Math.hypot(l.getX() - p.getLocation().getX(), l.getZ() - p.getLocation().getZ()))));
        data.addProperty("inSight", seen);
        data.add("hp", Json.num(round2(m.getHealth())));
        return ControlResult.ok(name, data);
    }

    private ControlResult surge(Player p, JsonObject params) {
        World w = p.getWorld();
        if (w.getDifficulty() == Difficulty.PEACEFUL) return ControlResult.fail("peaceful");
        double amount = Math.max(0.05, Math.min(1, Json.number(params.get("amount"), 0.3)));
        int want = (int) Math.max(1, Math.min(4, Math.round(amount * 10)));
        int room = cfg.maxAlive() - chaosAlive(w);
        if (room <= 0) return ControlResult.fail("capacity");
        int n = Math.min(want, room);
        int spawned = 0;
        List<String> kinds = new ArrayList<>();
        for (int i = 0; i < n; i++) {
            String kind = cfg.surgeKinds().get(i % cfg.surgeKinds().size());
            Spawned sp = spawnOutOfSight(p, kind, cfg.spawnMin(), cfg.spawnMax() + 4, m -> { });
            if (sp == null) continue;
            spawned++;
            kinds.add(kind);
        }
        if (spawned == 0) return ControlResult.fail("no_spot");
        JsonObject data = new JsonObject();
        data.addProperty("spawned", spawned);
        data.addProperty("wanted", want);
        data.add("kinds", Json.GSON.toJsonTree(kinds));
        return ControlResult.ok("squad", data);
    }

    // ------------------------------------------------------------------ Варден

    private ControlResult lure(Player p, JsonObject params) {
        double dist = Math.max(4, Math.min(16, Json.number(params.get("distance"), 8)));
        World w = p.getWorld();
        Location pl = p.getLocation();
        Warden warden = null;
        double best = Double.MAX_VALUE;
        for (Warden x : w.getNearbyEntitiesByType(Warden.class, pl, WARDEN_SEARCH)) {
            if (!x.isValid() || x.isDead()) continue;
            double dd = x.getLocation().distance(pl);
            if (dd < best) {
                best = dd;
                warden = x;
            }
        }
        if (warden == null) return ControlResult.fail("no_warden");
        if (best > WARDEN_HEAR) return ControlResult.fail("warden_far");
        Pose pose = warden.getPose();
        if (pose == Pose.EMERGING || pose == Pose.DIGGING || pose == Pose.ROARING) return ControlResult.fail("warden_busy");
        if (warden.getAngerLevel() == Warden.AngerLevel.ANGRY && warden.getEntityAngryAt() != null) return ControlResult.fail("warden_busy");
        // точка на прямой стример → Варден: не ближе dist к стримеру и не дальше 15 от Вардена (слышит в 16)
        Vector to = warden.getLocation().toVector().subtract(pl.toVector());
        double D = to.length();
        double along = Math.max(dist, D - 15);
        Vector dir = D < 1e-6 ? new Vector(1, 0, 0) : to.clone().multiply(1 / D);
        Vector pt = pl.toVector().add(dir.multiply(along));
        BukkitTerrain terrain = new BukkitTerrain(w);
        int bx = pt.getBlockX();
        int bz = pt.getBlockZ();
        int y = terrain.ground(bx, bz, pt.getBlockY(), 6, 1);
        if (y == SpotFinder.NO_GROUND) return ControlResult.fail("no_spot");
        Location at = new Location(w, bx + 0.5, y, bz + 0.5);
        warden.setDisturbanceLocation(at);
        w.sendGameEvent(null, GameEvent.PROJECTILE_LAND, at.toVector());
        w.playSound(at, Sound.BLOCK_AMETHYST_BLOCK_CHIME, SoundCategory.BLOCKS, 1.5f, 1.2f);
        double fromBot = round1(Math.hypot(at.getX() - pl.getX(), at.getZ() - pl.getZ()));
        JsonObject data = new JsonObject();
        data.addProperty("wardenId", warden.getEntityId());
        data.add("x", Json.num(at.getX()));
        data.add("y", Json.num(at.getY()));
        data.add("z", Json.num(at.getZ()));
        data.add("fromBot", Json.num(fromBot));
        data.add("fromWarden", Json.num(round1(at.distance(warden.getLocation()))));
        return ControlResult.ok("варден, " + fmt(fromBot) + " бл.", data);
    }

    // ------------------------------------------------------------------ проклятие, мутация, насмешка

    private ControlResult inventoryCurse(Player p, JsonObject params) {
        String variant = Json.string(params.get("variant"));
        if (variant == null || !CURSES.contains(variant)) return ControlResult.fail("unknown_variant");
        double seconds = Math.max(5, Math.min(120, Json.number(params.get("duration"), 45)));
        long now = tick.getAsLong();
        long until = now + Math.round(seconds * 20);
        int touched = curse.apply(p, variant, now, until);
        JsonObject data = new JsonObject();
        data.addProperty("slots", touched);
        data.addProperty("untilTick", curse.activeFor(p.getUniqueId()).getOrDefault(variant, until));
        return ControlResult.ok(variant, data);
    }

    /** «Босс»: ближайшая живая немезида в 64 блоках, иначе самый крепкий монстр в 32 (кроме Вардена). */
    Mob boss(Player p) {
        Location pl = p.getLocation();
        Mob best = null;
        double bs = Double.NEGATIVE_INFINITY;
        for (Mob m : p.getWorld().getNearbyEntitiesByType(Mob.class, pl, NEMESIS_RANGE)) {
            if (!m.isValid() || m.isDead() || m instanceof Warden) continue;
            boolean nem = m.getPersistentDataContainer().has(keys.nemesis(), PersistentDataType.BYTE);
            double d = m.getLocation().distance(pl);
            if (!nem && (d > BOSS_RANGE || !(m instanceof Monster))) continue;
            AttributeInstance hp = m.getAttribute(Attribute.GENERIC_MAX_HEALTH);
            double score = (nem ? 1e6 : 0) + (hp == null ? 0 : hp.getValue()) * 100 - d;
            if (score > bs) {
                bs = score;
                best = m;
            }
        }
        return best;
    }

    private ControlResult mutation(Player p, JsonObject params) {
        String archetype = Json.string(params.get("archetype"));
        if (archetype == null || !ARCHETYPES.contains(archetype)) return ControlResult.fail("unknown_archetype");
        double seconds = Math.max(10, Math.min(180, Json.number(params.get("duration"), 90)));
        Mob m = boss(p);
        if (m == null) return ControlResult.fail("no_boss");
        mutations.mutate(m, archetype, (int) Math.round(seconds * 20), p, tick.getAsLong());
        m.getPersistentDataContainer().set(keys.mutation(), PersistentDataType.STRING, archetype);
        JsonObject data = new JsonObject();
        data.addProperty("id", m.getEntityId());
        data.addProperty("kind", m.getType().getKey().getKey());
        data.addProperty("archetype", archetype);
        return ControlResult.ok(nameOf(m), data);
    }

    private ControlResult taunt(Player p, JsonObject params) {
        Location pl = p.getLocation();
        Mob best = null;
        double bd = Double.MAX_VALUE;
        boolean bestChaos = false;
        for (Mob m : p.getWorld().getNearbyEntitiesByType(Mob.class, pl, TAUNT_RANGE)) {
            if (!m.isValid() || m.isDead()) continue;
            boolean chaos = m.getPersistentDataContainer().has(keys.chaos(), PersistentDataType.BYTE);
            if (!chaos && !(m instanceof Monster)) continue;
            double d = m.getLocation().distance(pl);
            if (d > TAUNT_RANGE) continue;
            // насмешку передаёт моб от зрителей, если он рядом; иначе ближайший монстр
            if ((chaos && !bestChaos) || (chaos == bestChaos && d < bd)) {
                best = m;
                bd = d;
                bestChaos = chaos;
            }
        }
        if (best == null) return ControlResult.fail("no_mob");
        String donor = Names.clean(Json.string(params.get("donor")), 24);
        String text = Names.clean(Json.string(params.get("text")), 90);
        if (text.isEmpty()) text = (donor.isEmpty() ? "Зритель" : donor) + " передаёт привет";
        String name = nameOf(best);
        Mob speaker = best;
        Component line = Component.text(text, NamedTextColor.WHITE);
        TextDisplay display = speaker.getWorld().spawn(speaker.getLocation().add(0, speaker.getHeight() + 0.6, 0), TextDisplay.class, t -> {
            t.text(line);
            t.setBillboard(Display.Billboard.CENTER);
            t.setPersistent(false);
            t.setShadowed(true);
        });
        speaker.addPassenger(display);
        taunts.put(display, tick.getAsLong() + TAUNT_TICKS);
        Bukkit.getServer().broadcast(Component.text("<" + name + "> ", NamedTextColor.RED).append(line));
        JsonObject data = new JsonObject();
        data.addProperty("id", speaker.getEntityId());
        data.addProperty("text", text);
        return ControlResult.ok(name, data);
    }

    private static String nameOf(Entity e) {
        Component c = e.customName();
        if (c != null) {
            String s = net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer.plainText().serialize(c);
            if (!s.isBlank()) return s;
        }
        return e.getType().getKey().getKey();
    }

    // ------------------------------------------------------------------ прогрев

    /**
     * Прогрев при включении плагина (до входа игроков): первое появление моба каждого вида, первый поиск точки с лучами
     * и первая сериализация предмета стоят десятки–сотни мс (загрузка и инициализация классов сервера). Без прогрева
     * за это платит первое воздействие посреди стрима — тик на 0.2 с. Мобы создаются без добавления в мир.
     * @return затраченное время, мс
     */
    public double warmup(World w) {
        long t0 = System.nanoTime();
        Location at = w.getSpawnLocation();
        Set<String> kinds = new java.util.LinkedHashSet<>(NEMESIS_KINDS);
        kinds.addAll(cfg.surgeKinds());
        for (String kind : kinds) {
            EntityType type = Registry.ENTITY_TYPE.get(NamespacedKey.minecraft(kind));
            if (type == null || type.getEntityClass() == null) continue;
            Entity e = w.createEntity(at, type.getEntityClass());
            if (e instanceof Mob m) {
                m.getPersistentDataContainer().set(keys.chaos(), PersistentDataType.BYTE, (byte) 1);
                m.customName(Component.text(kind, NamedTextColor.RED));
                AttributeInstance hp = m.getAttribute(Attribute.GENERIC_MAX_HEALTH);
                if (hp != null) hp.setBaseValue(hp.getBaseValue());
                nameOf(m);
            }
        }
        TextDisplay t = w.createEntity(at, TextDisplay.class);
        t.text(Component.text("·", NamedTextColor.WHITE));
        t.setBillboard(Display.Billboard.CENTER);
        // лучи и блоки у точки появления мира: её чанки загружены, незагруженные BukkitTerrain не трогает
        SpotFinder.find(new SpotFinder.Viewer(at.getX(), at.getY(), at.getZ(), 1.62, at.getYaw()), new BukkitTerrain(w), cfg.spawnMin(), cfg.spawnMax(),
                cfg.spawnPrefer(), 4, height("zombie"), cfg.viewHalfRad(), new SplittableRandom(1));
        curse.warmup();
        Names.name("Прогрев", null);
        return (System.nanoTime() - t0) / 1e6;
    }

    /**
     * Прогрев у стримера, один раз при его входе: поиск точки и проверка взгляда по настоящему рельефу вокруг него.
     * Прогрев при включении плагина идёт у точки появления мира без игроков, а первое воздействие стоило 8–16 мс
     * против 1–2 мс у следующих (21.12, 22 прогона paper-it), раз — 221 мс. Без побочных эффектов: ничего не создаёт.
     */
    private double warmNear(Player p) {
        long t0 = System.nanoTime();
        World w = p.getWorld();
        BukkitTerrain terrain = new BukkitTerrain(w);
        SpotFinder.Viewer v = Mutations.viewer(p);
        SpotFinder.Spot s = SpotFinder.find(v, terrain, cfg.spawnMin(), cfg.spawnMax(), cfg.spawnPrefer(), 32, height("zombie"), cfg.viewHalfRad(), new SplittableRandom(2));
        if (s != null) SpotFinder.mobVisible(v, terrain, s.x(), s.y(), s.z(), height("zombie"), cfg.viewHalfRad());
        return (System.nanoTime() - t0) / 1e6;
    }

    // ------------------------------------------------------------------ тик, остановка

    /** Каждый тик: сроки проклятий и насмешек, контроллеры мутаций. */
    public void tick() {
        long now = tick.getAsLong();
        Player p = streamer.get();
        if (p != null && p.isOnline() && !p.getUniqueId().equals(warmedFor)) {
            warmedFor = p.getUniqueId();
            joinWarmMs = warmNear(p);
        }
        curse.tick(now, Bukkit::getPlayer, (pl, variant) -> ended("inventory_curse", variant, pl.getName()));
        mutations.tick(now, p, Bukkit::getEntity, (id, archetype) -> ended("boss_mutation", archetype, null));
        for (Iterator<Map.Entry<TextDisplay, Long>> it = taunts.entrySet().iterator(); it.hasNext(); ) {
            Map.Entry<TextDisplay, Long> e = it.next();
            if (now >= e.getValue() || !e.getKey().isValid()) {
                e.getKey().remove();
                it.remove();
            }
        }
    }

    private void ended(String effect, String variant, String player) {
        ended(effect, variant, player, null);
    }

    private void ended(String effect, String variant, String player, String reason) {
        JsonObject ev = new JsonObject();
        ev.add("id", null);
        ev.addProperty("source", "server");
        ev.addProperty("effect", effect);
        ev.addProperty("variant", variant);
        ev.addProperty("viewer", (String) null);
        ev.addProperty("status", "ended");
        if (player != null) ev.addProperty("player", player);
        if (reason != null) ev.addProperty("reason", reason);
        publish.accept("chaos.event", ev);
    }

    /**
     * Убрать из мира всё, что внесли зрители и Директор (переход в clean): проклятия снимаются с возвратом предметов,
     * мутации и надписи снимаются, мобы хаоса (метка PDC) исчезают. О каждом снятом длительном воздействии —
     * chaos.event ended с причиной.
     *
     * @return сколько снято: {curses, mutations, labels, mobs}
     */
    public JsonObject endAll(String reason) {
        int[] n = new int[2];
        curse.endEveryone(Bukkit::getPlayer, (pl, variant) -> {
            n[0]++;
            ended("inventory_curse", variant, pl.getName(), reason);
        });
        mutations.endAll(Bukkit::getEntity, (id, archetype) -> {
            n[1]++;
            ended("boss_mutation", archetype, null, reason);
        });
        int labels = taunts.size();
        for (TextDisplay t : taunts.keySet()) t.remove();
        taunts.clear();
        int mobs = 0;
        for (World w : Bukkit.getWorlds()) {
            for (LivingEntity e : w.getLivingEntities()) {
                if (e.getPersistentDataContainer().has(keys.chaos(), PersistentDataType.BYTE)) {
                    e.remove();
                    mobs++;
                }
            }
        }
        JsonObject o = new JsonObject();
        o.addProperty("curses", n[0]);
        o.addProperty("mutations", n[1]);
        o.addProperty("labels", labels);
        o.addProperty("mobs", mobs);
        return o;
    }

    /** Игрок вышел: проклятие снимается сразу (и следы прошлого запуска — при входе). */
    public void quit(Player p) {
        curse.endAll(p);
    }

    public void join(Player p) {
        curse.restoreFood(p);
    }

    /** Остановка плагина: снять проклятия, мутации и надписи. */
    public void shutdown() {
        curse.endEveryone(Bukkit::getPlayer);
        mutations.endAll(Bukkit::getEntity);
        for (TextDisplay t : taunts.keySet()) t.remove();
        taunts.clear();
    }

    public JsonObject stats() {
        JsonObject o = new JsonObject();
        o.add("executed", Json.GSON.toJsonTree(executed));
        o.add("failed", Json.GSON.toJsonTree(failed));
        o.addProperty("errors", errors);
        JsonObject max = new JsonObject();
        execMaxMs.forEach((k, v) -> max.add(k, Json.num(Math.round(v * 1000) / 1000.0)));
        o.add("execMaxMs", max);
        JsonObject recent = new JsonObject();
        execMs.forEach((k, q) -> {
            com.google.gson.JsonArray a = new com.google.gson.JsonArray();
            for (double v : q) a.add(Json.num(Math.round(v * 1000) / 1000.0));
            recent.add(k, a);
        });
        o.add("execMs", recent);
        com.google.gson.JsonArray sl = new com.google.gson.JsonArray();
        for (JsonObject x : slow) sl.add(x);
        o.add("slow", sl);
        o.add("firstExec", Json.GSON.toJsonTree(firstExec));
        if (joinWarmMs >= 0) o.add("joinWarmMs", Json.num(Math.round(joinWarmMs * 1000) / 1000.0));
        o.addProperty("nemesisSpawned", nemesisSpawned);
        o.addProperty("nemesisInSight", nemesisInSight);
        o.add("donations", donations.toJson());
        o.addProperty("mutations", mutations.size());
        o.addProperty("taunts", taunts.size());
        return o;
    }

    /** Активные проклятия стримера (для bot.status). */
    public Set<String> cursesOf(UUID player) {
        return new HashSet<>(curse.activeFor(player).keySet());
    }

    private static double round1(double v) {
        return Math.round(v * 10) / 10.0;
    }

    private static double round2(double v) {
        return Math.round(v * 100) / 100.0;
    }

    private static String fmt(double v) {
        return v == Math.rint(v) ? Long.toString((long) v) : Double.toString(v);
    }
}
