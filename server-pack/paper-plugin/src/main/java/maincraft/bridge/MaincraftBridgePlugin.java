package maincraft.bridge;

import com.destroystokyo.paper.event.server.ServerTickEndEvent;
import com.google.gson.JsonObject;
import com.google.gson.JsonPrimitive;
import maincraft.bridge.chaos.ChaosConfig;
import maincraft.bridge.chaos.ChaosHost;
import maincraft.bridge.chaos.DonationPolicy;
import maincraft.bridge.director.DirectorHost;
import maincraft.bridge.hub.BridgeHub;
import maincraft.bridge.hub.ControlHandler;
import maincraft.bridge.protocol.Json;
import maincraft.bridge.protocol.Protocol;
import maincraft.bridge.protocol.ProtocolException;
import maincraft.bridge.protocol.Tokens;
import maincraft.bridge.world.TickStats;
import maincraft.bridge.world.WorldSampler;
import maincraft.bridge.ws.WsConnection;
import maincraft.bridge.ws.WsServer;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.Bukkit;
import org.bukkit.NamespacedKey;
import org.bukkit.command.Command;
import org.bukkit.command.CommandSender;
import org.bukkit.configuration.file.FileConfiguration;
import org.bukkit.entity.Player;
import org.bukkit.entity.Warden;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerJoinEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.plugin.java.JavaPlugin;
import org.bukkit.scheduler.BukkitTask;

import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.concurrent.Semaphore;
import java.util.logging.Level;

/**
 * Paper-плагин моста Maincraft (Bridge Protocol v1, docs/CLOUD_ARCHITECTURE.md §5).
 *
 * Потоки. Сеть — на виртуальных потоках (WsServer): они только кладут события в очередь. Всё остальное — в главном
 * потоке сервера, в задаче планировщика на каждый тик: разобрать очередь (hello, ping, control.*), снять мир
 * (world.delta), bot.status, warden.state, телеметрию, исполнить воздействия хаоса, отправить по одному кадру
 * каждому клиенту (hub.flush) и проверить таймауты. Главный поток никогда не ждёт сеть: отправка — запись в очередь
 * соединения. Своё время на тик (bridgeMs) плагин меряет и отдаёт в telemetry.server.
 *
 * Секрет — только из переменной окружения MAINCRAFT_BRIDGE_SECRET (≥ 32 байт); без него мост не запускается,
 * а плагин честно пишет почему (/bridge status).
 */
public final class MaincraftBridgePlugin extends JavaPlugin implements Listener {
    /** Сколько необработанных сообщений одного соединения может ждать в очереди: дальше читатель ждёт (TCP тормозит клиента). */
    private static final int INBOUND_PER_CONN = 64;

    private final ConcurrentLinkedQueue<Runnable> inbound = new ConcurrentLinkedQueue<>();
    private final Map<WsConnection, Semaphore> permits = new ConcurrentHashMap<>();
    private final Map<WsConnection, BridgeHub.Client> clients = new HashMap<>();
    private final TickStats mspt = new TickStats(200);
    private final TickStats bridgeMs = new TickStats(200);
    private volatile String health = "{\"ok\":false}";
    private WsServer server;
    private BridgeHub hub;
    private ChaosHost chaos;
    private DonationPolicy donations;
    private DirectorHost director;
    private WorldSampler sampler;
    private BukkitTask task;
    private String url;
    private String disabledReason;
    private int deltaEvery = 1;
    private String lastWarden;
    private long lastWardenTick;

    @Override
    public void onEnable() {
        saveDefaultConfig();
        FileConfiguration c = getConfig();
        NamespacedKey chaosKey = new NamespacedKey(this, "chaos");
        NamespacedKey nemesisKey = new NamespacedKey(this, "nemesis");
        NamespacedKey directorKey = new NamespacedKey(this, "director");
        sampler = new WorldSampler(c.getDouble("world.radius", 48), c.getInt("world.max-entities", 128), envOr("MAINCRAFT_STREAMER", c.getString("streamer", "")),
                chaosKey, nemesisKey, directorKey);
        deltaEvery = Math.max(1, c.getInt("world.delta-every-ticks", 1));
        Bukkit.getPluginManager().registerEvents(this, this);

        String secret = System.getenv("MAINCRAFT_BRIDGE_SECRET");
        if (secret == null || secret.getBytes(StandardCharsets.UTF_8).length < Tokens.MIN_SECRET_BYTES) {
            disabledReason = "нет MAINCRAFT_BRIDGE_SECRET (≥ " + Tokens.MIN_SECRET_BYTES + " байт) в окружении сервера — мост не запущен";
            getLogger().severe(disabledReason);
            return;
        }
        ChaosConfig defaults = ChaosConfig.defaults();
        long seed = c.getLong("chaos.seed", 0);
        List<String> prot = c.getStringList("chaos.protected-items");
        List<String> surge = c.getStringList("chaos.surge-kinds");
        ChaosConfig cc = new ChaosConfig(
                c.getInt("chaos.max-alive", defaults.maxAlive()),
                c.getDouble("chaos.spawn-min", defaults.spawnMin()),
                c.getDouble("chaos.spawn-max", defaults.spawnMax()),
                c.getDouble("chaos.spawn-prefer", defaults.spawnPrefer()),
                c.getDouble("chaos.view-half-angle", defaults.viewHalfDeg()),
                prot.isEmpty() ? defaults.protectedItems() : Set.copyOf(prot),
                surge.isEmpty() ? defaults.surgeKinds() : List.copyOf(surge),
                seed != 0 ? seed : System.nanoTime());
        // флаги донатов: переменные окружения сильнее config.yml (как MAINCRAFT_MODE)
        donations = new DonationPolicy(
                DonationPolicy.parseFlag(envOr("MAINCRAFT_DONATIONS_TRIGGER_GAMEPLAY", String.valueOf(c.getBoolean("donations.triggerGameplay", false))), false),
                DonationPolicy.parseFlag(envOr("MAINCRAFT_DONATIONS_SHOW_TEXT_IN_WORLD", String.valueOf(c.getBoolean("donations.showTextInWorld", false))), false));
        getLogger().info("донаты: в игру — " + (donations.triggerGameplay() ? "да" : "нет") + ", текст в мире — " + (donations.showTextInWorld() ? "да" : "нет"));
        chaos = new ChaosHost(cc, new ChaosHost.Keys(chaosKey, nemesisKey, new NamespacedKey(this, "mutation"), new NamespacedKey(this, "curse")),
                sampler::streamer, this::publish, Bukkit::getCurrentTick, () -> hub != null && hub.isShow(), donations);

        DirectorHost.Config dd = DirectorHost.Config.defaults();
        DirectorHost.Config dc = new DirectorHost.Config(
                Math.max(1, Math.min(64, c.getInt("director.max-alive", dd.maxAlive()))),
                Math.max(8, Math.min(96, c.getDouble("director.max-spawn-distance", dd.maxSpawnDistance()))),
                Math.max(3, c.getInt("director.orphan-seconds", dd.orphanSeconds())),
                Math.max(1, Math.min(64, c.getInt("director.chunks-per-tick", dd.chunksPerTick()))),
                Math.max(5, Math.min(600, c.getInt("director.temp-block-seconds", dd.tempBlockSeconds()))));
        director = new DirectorHost(dc, directorKey, new NamespacedKey(this, "director_temp"), sampler::streamer, () -> hub != null && hub.isShow(), Bukkit::getCurrentTick, System::currentTimeMillis,
                r -> Bukkit.getScheduler().runTaskAsynchronously(this, r));
        for (Listener l : director.listeners()) Bukkit.getPluginManager().registerEvents(l, this);
        int stale = director.sweepStale();
        if (stale > 0) getLogger().info("убраны мобы Директора прошлого запуска: " + stale);
        int blocks = director.adoptBlocks();
        if (blocks > 0) getLogger().info("временные блоки мобов прошлого запуска, вернутся через несколько секунд: " + blocks);

        Map<String, ControlHandler> controls = Map.of("control.chaos", chaos::handle, "control.director", director::handle);
        hub = new BridgeHub(token -> Tokens.verify(secret, token, System.currentTimeMillis() / 1000), controls, System::currentTimeMillis,
                null, 20, BridgeHub.Limits.defaults(), inbound::add);
        String[] startMode = startMode(c.getString("mode", Protocol.MODE_DEFAULT));
        hub.initMode(startMode[0], startMode[1]);
        hub.onMode(this::modeChanged);
        getLogger().info("режим: " + Protocol.modeLabel(hub.mode()) + " (" + startMode[1] + ")");
        try {
            warmup(secret);
        } catch (RuntimeException e) {
            getLogger().log(Level.WARNING, "прогрев не удался (мост работает, но первые воздействия будут медленнее)", e);
        }

        // в Docker MAINCRAFT_BRIDGE_HOST=0.0.0.0, а наружу мост выходит только через Caddy во внутренней сети compose
        String host = envOr("MAINCRAFT_BRIDGE_HOST", c.getString("bridge.host", "127.0.0.1"));
        WsServer.Options o = WsServer.Options.of(host, c.getInt("bridge.port", 8765), c.getString("bridge.path", "/bridge"))
                .withOrigins(c.getStringList("bridge.allowed-origins"))
                .withHealth(() -> health);
        server = new WsServer(o, new WsServer.Handler() {
            @Override
            public void onOpen(WsConnection conn) {
                permits.put(conn, new Semaphore(INBOUND_PER_CONN));
                inbound.add(() -> clients.put(conn, hub.open(adapter(conn))));
            }

            @Override
            public void onText(WsConnection conn, String text) {
                Semaphore s = permits.get(conn);
                if (s != null) s.acquireUninterruptibly();
                inbound.add(() -> {
                    if (s != null) s.release();
                    BridgeHub.Client cl = clients.get(conn);
                    if (cl != null) hub.message(cl, text);
                });
            }

            @Override
            public void onClose(WsConnection conn, int code, String reason, boolean wasClean) {
                Semaphore s = permits.remove(conn);
                if (s != null) s.release(INBOUND_PER_CONN); // читатель не должен остаться ждать
                inbound.add(() -> {
                    BridgeHub.Client cl = clients.remove(conn);
                    if (cl != null) hub.closed(cl);
                });
            }
        });
        try {
            InetSocketAddress a = server.start();
            url = "ws://" + a.getHostString() + ":" + a.getPort() + o.path();
        } catch (Exception e) {
            disabledReason = "не удалось слушать " + o.host() + ":" + o.port() + " — " + e.getMessage();
            getLogger().log(Level.SEVERE, disabledReason, e);
            server = null;
            hub = null;
            return;
        }
        task = Bukkit.getScheduler().runTaskTimer(this, this::tick, 1L, 1L);
        getLogger().info("мост слушает " + url + " (" + Protocol.PROTO + ")");
    }

    /**
     * Прогрев при включении: первые HMAC, разбор и сборка JSON, сессия и кадры хаба, появление мобов и сериализация
     * предметов загружают классы — десятки мс на главном потоке. Платим здесь, а не на первом клиенте или воздействии.
     */
    private void warmup(String secret) {
        long t0 = System.nanoTime();
        long now = System.currentTimeMillis() / 1000;
        BridgeHub h = new BridgeHub(tok -> Tokens.verify(secret, tok, now), Map.of(), System::currentTimeMillis, "warmup", 20,
                BridgeHub.Limits.defaults(), Runnable::run);
        List<String> frames = new java.util.ArrayList<>();
        BridgeHub.Client c = h.open(new BridgeHub.Conn() {
            @Override
            public boolean send(String text) {
                return frames.add(text);
            }

            @Override
            public void close(int code, String reason) {}

            @Override
            public long bufferedAmount() {
                return 0;
            }
        });
        h.message(c, "{\"v\":1,\"t\":\"hello\",\"d\":{\"proto\":\"" + Protocol.PROTO + "\",\"role\":\"tool\",\"token\":\""
                + Tokens.issue(secret, "tool", now + 60, null, now) + "\"}}");
        h.world(List.of(maincraft.bridge.hub.Entity.of(1, "zombie", 0.5, 64, 0.5, 0, 20, 20, 0)));
        h.flush();
        h.world(List.of(maincraft.bridge.hub.Entity.of(1, "zombie", 1.5, 64, 0.5, 90, 18, 20, 8)));
        JsonObject d = new JsonObject();
        d.addProperty("tps", 20);
        h.publish("telemetry.server", d);
        h.message(c, "{\"v\":1,\"t\":\"ping\",\"d\":{\"id\":1,\"ts\":0}}");
        h.flush();
        h.closed(c);
        h.sweep();
        double hubMs = (System.nanoTime() - t0) / 1e6;
        double chaosMs = chaos.warmup(Bukkit.getWorlds().get(0));
        double directorMs = director.warmup(Bukkit.getWorlds().get(0));
        getLogger().info(String.format(java.util.Locale.ROOT, "прогрев: хаб %.1f мс (%d кадров), воздействия %.1f мс, срез рельефа %.1f мс", hubMs, frames.size(),
                chaosMs, directorMs));
    }

    /** Режим при запуске: MAINCRAFT_MODE сильнее конфига; неизвестное значение — clean (безопасный режим). */
    private String[] startMode(String configured) {
        String env = System.getenv("MAINCRAFT_MODE");
        boolean fromEnv = env != null && !env.isBlank();
        String raw = (fromEnv ? env : configured == null ? "" : configured).strip().toLowerCase(java.util.Locale.ROOT);
        if (Protocol.MODES.contains(raw)) return new String[] {raw, fromEnv ? "env" : "config"};
        getLogger().severe("режим «" + raw + "» неизвестен (clean или show) — включён clean");
        return new String[] {Protocol.MODE_DEFAULT, "fallback"};
    }

    /** Смена режима (главный поток): в clean убрать всё, что внесли зрители и Директор. */
    private void modeChanged(String mode, String source) {
        refreshHealth();
        if (!"show".equals(mode)) {
            JsonObject removed = chaos.endAll("clean_mode");
            removed.add("director", director.endAll("clean_mode").get("director"));
            getLogger().info("режим: CLEAN RUN (" + source + "), снято: " + removed);
        } else {
            getLogger().info("режим: SHOW MODE (" + source + ")");
        }
    }

    @Override
    public void onDisable() {
        if (task != null) task.cancel();
        if (chaos != null) chaos.shutdown();
        if (director != null) director.endAll("shutdown");
        // читатели, ждущие места в очереди, не должны пережить плагин
        for (Semaphore s : permits.values()) s.release(INBOUND_PER_CONN);
        if (server != null) server.close();
        inbound.clear();
        clients.clear();
    }

    private static BridgeHub.Conn adapter(WsConnection c) {
        return new BridgeHub.Conn() {
            @Override
            public boolean send(String text) {
                return c.send(text);
            }

            @Override
            public void close(int code, String reason) {
                c.close(code, reason);
            }

            @Override
            public long bufferedAmount() {
                return c.bufferedAmount();
            }
        };
    }

    private void publish(String t, JsonObject d) {
        if (hub == null) return;
        try {
            hub.publish(t, d);
        } catch (ProtocolException e) {
            getLogger().warning("мост: " + t + " не отправлено — " + e.code());
        }
    }

    @EventHandler(priority = EventPriority.MONITOR)
    public void onTickEnd(ServerTickEndEvent e) {
        mspt.add(e.getTickDuration());
    }

    @EventHandler
    public void onQuit(PlayerQuitEvent e) {
        if (chaos != null) chaos.quit(e.getPlayer());
    }

    @EventHandler
    public void onJoin(PlayerJoinEvent e) {
        if (chaos != null) chaos.join(e.getPlayer());
    }

    /** Тик моста (главный поток). */
    private void tick() {
        long t0 = System.nanoTime();
        int n = Bukkit.getCurrentTick();
        hub.tick = n;
        for (int i = 0; i < 4096; i++) { // предел на тик: остальное — в следующем
            Runnable r = inbound.poll();
            if (r == null) break;
            try {
                r.run();
            } catch (RuntimeException ex) {
                getLogger().log(Level.WARNING, "мост: ошибка разбора сообщения", ex);
            }
        }
        Player p = sampler.streamer();
        try {
            if (n % deltaEvery == 0) hub.world(p == null ? List.of() : sampler.sample(p));
            if (p != null && n % 10 == 0) publish("bot.status", sampler.botStatus(p, chaos.cursesOf(p.getUniqueId())));
            wardenTick(p, n);
            chaos.tick();
            director.tick();
        } catch (RuntimeException ex) {
            getLogger().log(Level.WARNING, "мост: ошибка снятия мира", ex);
        }
        if (n % 20 == 0) telemetry(p);
        hub.flush();
        if (n % 5 == 0) hub.sweep();
        bridgeMs.add((System.nanoTime() - t0) / 1e6);
    }

    /** warden.state: 20 Гц, пока Варден зол или ближе 16 блоков, иначе раз в 10 тиков; без повторов того же состояния (но не реже раза в секунду). */
    private void wardenTick(Player p, int n) {
        Warden w = p == null ? null : sampler.nearestWarden(p);
        if (w == null && lastWarden == null) return;
        boolean hot = w != null && (w.getAnger(p) > 0 || w.getLocation().distance(p.getLocation()) < 16);
        if (!hot && n % 10 != 0 && w != null) return;
        JsonObject s = sampler.wardenState(p, w);
        String key = s.toString();
        if (key.equals(lastWarden) && n - lastWardenTick < 20) return;
        if (w == null) {
            publish("warden.state", s);
            lastWarden = null;
            return;
        }
        publish("warden.state", s);
        lastWarden = key;
        lastWardenTick = n;
    }

    private void telemetry(Player p) {
        TickStats.Summary ms = mspt.summary();
        TickStats.Summary bs = bridgeMs.summary();
        JsonObject d = new JsonObject();
        d.add("tps", tpsNow());
        d.add("mspt", percentiles(ms));
        // длительности последних 20 тиков (с прошлой телеметрии): по ним тесты считают точные перцентили за прогон
        com.google.gson.JsonArray lastTicks = new com.google.gson.JsonArray();
        for (double v : mspt.last(20)) lastTicks.add(Json.num(Math.round(v * 100) / 100.0));
        d.add("msptLast", lastTicks);
        d.add("bridgeMs", percentiles(bs));
        d.addProperty("players", Bukkit.getOnlinePlayers().size());
        d.addProperty("entities", hub.worldSize());
        d.addProperty("clients", hub.clientCount());
        d.addProperty("streamer", p == null ? null : p.getName());
        d.addProperty("mode", hub.mode());
        d.addProperty("director", director.alive());
        d.add("donations", donations.toJson());
        publish("telemetry.server", d);
        refreshHealth();
    }

    private static JsonPrimitive tpsNow() {
        return Json.num(Math.round(Bukkit.getTPS()[0] * 100) / 100.0);
    }

    /** Снимок для /health: раз в секунду вместе с telemetry.server и сразу при смене режима. */
    private void refreshHealth() {
        JsonObject h = new JsonObject();
        h.addProperty("ok", true);
        h.addProperty("proto", Protocol.PROTO);
        h.addProperty("clients", hub.clientCount());
        h.addProperty("seq", hub.seq());
        h.addProperty("tick", hub.tick);
        h.add("tps", tpsNow());
        h.addProperty("mode", hub.mode());
        health = h.toString();
    }

    private static JsonObject percentiles(TickStats.Summary s) {
        JsonObject o = new JsonObject();
        o.add("p50", Json.num(TickStats.round3(s.p50())));
        o.add("p95", Json.num(TickStats.round3(s.p95())));
        o.add("p99", Json.num(TickStats.round3(s.p99())));
        o.add("max", Json.num(TickStats.round3(s.max())));
        return o;
    }

    /** Переменная окружения сильнее config.yml (так настраивает docker-compose); не задана или пустая — значение из конфига. */
    static String envOr(String name, String configured) {
        String v = System.getenv(name);
        return v == null || v.isBlank() ? configured : v.strip();
    }

    @Override
    public boolean onCommand(CommandSender sender, Command command, String label, String[] args) {
        if (args.length >= 2 && args[0].equalsIgnoreCase("streamer")) {
            sampler.setStreamerName(args[1]);
            sender.sendMessage(Component.text("стример: " + args[1], NamedTextColor.GREEN));
            return true;
        }
        if (hub == null) {
            sender.sendMessage(Component.text("мост не запущен: " + disabledReason, NamedTextColor.RED));
            return true;
        }
        if (args.length >= 1 && args[0].equalsIgnoreCase("mode")) {
            if (args.length == 1) {
                sender.sendMessage(Component.text("режим: " + Protocol.modeLabel(hub.mode()) + " " + hub.modeState(), NamedTextColor.AQUA));
                return true;
            }
            maincraft.bridge.hub.ControlResult r = hub.setMode(args[1].toLowerCase(java.util.Locale.ROOT), "command");
            if (!r.ok()) sender.sendMessage(Component.text("режим: clean или show", NamedTextColor.RED));
            else sender.sendMessage(Component.text("режим: " + Protocol.modeLabel(hub.mode()) + (r.error() != null ? " (уборка: " + r.error() + ")" : ""),
                    "show".equals(hub.mode()) ? NamedTextColor.GOLD : NamedTextColor.GREEN));
            return true;
        }
        if (args.length >= 1 && args[0].equalsIgnoreCase("donations")) {
            // /bridge donations [gameplay|text on|off] — до перезапуска, как /bridge mode
            if (args.length >= 3) {
                String which = args[1].toLowerCase(java.util.Locale.ROOT);
                String raw = args[2].toLowerCase(java.util.Locale.ROOT);
                boolean known = raw.equals("on") || raw.equals("off");
                if (!known || !(which.equals("gameplay") || which.equals("text"))) {
                    sender.sendMessage(Component.text("донаты: /bridge donations [gameplay|text on|off]", NamedTextColor.RED));
                    return true;
                }
                if (which.equals("gameplay")) donations.setTriggerGameplay(raw.equals("on"));
                else donations.setShowTextInWorld(raw.equals("on"));
            }
            sender.sendMessage(Component.text("донаты: " + donations.toJson(), NamedTextColor.AQUA));
            return true;
        }
        Player p = sampler.streamer();
        TickStats.Summary bs = bridgeMs.summary();
        JsonObject s = hub.summary();
        s.addProperty("url", url);
        s.addProperty("streamer", p == null ? "(нет)" : p.getName());
        s.add("bridgeMs", percentiles(bs));
        s.add("chaos", chaos.stats());
        s.add("director", director.stats());
        sender.sendMessage(Component.text(s.toString(), NamedTextColor.AQUA));
        return true;
    }

    /** Для отладки и тестов: какие клиенты сейчас у хаба (главный поток). */
    Set<BridgeHub.Client> clientsView() {
        return new HashSet<>(clients.values());
    }
}
