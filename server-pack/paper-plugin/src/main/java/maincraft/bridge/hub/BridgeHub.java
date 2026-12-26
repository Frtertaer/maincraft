package maincraft.bridge.hub;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonNull;
import com.google.gson.JsonObject;
import maincraft.bridge.protocol.Json;
import maincraft.bridge.protocol.Protocol;
import maincraft.bridge.protocol.ProtocolException;
import maincraft.bridge.protocol.Tokens;

import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashMap;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CancellationException;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionException;
import java.util.concurrent.CompletionStage;
import java.util.concurrent.Executor;
import java.util.function.Function;
import java.util.function.LongSupplier;

/**
 * Сервер протокола моста без транспорта — перенос modules/bridge/src/hub.js один в один: сессии, роли, каналы,
 * resume, батчи по тику, keyframe, backpressure, control.* с ограничением частоты, идемпотентностью и таймаутом.
 * Совместимость обеих реализаций проверяет modules/bridge/conformance/conformance.mjs.
 *
 * Только главный поток: open/message/closed приходят из очереди, которую разбирает задача планировщика Paper;
 * асинхронные итоги команд возвращаются через executor callbacks в тот же поток. Таймеров нет: время — из now(),
 * таймауты проверяет sweep().
 *
 * Тик сервера: tick = N; world(list) и publish(t, d) сколько нужно; flush() — по одному отправлению каждому клиенту.
 * Сообщения потока получают seq при publish и хранятся в кольце канала (resume). Сообщения одному клиенту (welcome,
 * pong, error, control.ack, keyframe) несут seq последнего доставленного ему сообщения потока.
 */
public final class BridgeHub {
    public static final int BATCH_OVERHEAD = 96;

    /** Транспорт: соединение WebSocket или тестовая заглушка. */
    public interface Conn {
        boolean send(String text);

        void close(int code, String reason);

        long bufferedAmount();
    }

    public record Limits(int maxFrameBytes, int resumeWindow, int keyframeEveryTicks, long backpressureBytes, long timeoutMs,
                         long helloTimeoutMs, double controlPerSec, long controlTimeoutMs, int requestIdMax, int recentRequests,
                         int maxErrors) {
        public static Limits defaults() {
            return new Limits(Protocol.MAX_FRAME_BYTES, Protocol.RESUME_WINDOW, Protocol.KEYFRAME_EVERY_TICKS, Protocol.BACKPRESSURE_BYTES,
                    Protocol.TIMEOUT_MS, Protocol.HELLO_TIMEOUT_MS, Protocol.CONTROL_PER_SEC, Protocol.CONTROL_TIMEOUT_MS,
                    Protocol.REQUEST_ID_MAX, Protocol.RECENT_REQUESTS, Protocol.MAX_ERRORS);
        }

        public Limits withResumeWindow(int n) {
            return new Limits(maxFrameBytes, n, keyframeEveryTicks, backpressureBytes, timeoutMs, helloTimeoutMs, controlPerSec,
                    controlTimeoutMs, requestIdMax, recentRequests, maxErrors);
        }
    }

    public enum State { HELLO, READY, CLOSED }

    public static final class Client {
        final Conn conn;
        State state = State.HELLO;
        final long openedAt;
        long lastHeard;
        String role;
        final Set<String> channels = new LinkedHashSet<>();
        Session session;
        long lastSeq;
        boolean needKeyframe;
        boolean lagging;
        int errors;

        Client(Conn conn, long now) {
            this.conn = conn;
            this.openedAt = now;
            this.lastHeard = now;
        }

        public State state() {
            return state;
        }

        public String role() {
            return role;
        }

        public Set<String> channels() {
            return Collections.unmodifiableSet(channels);
        }

        public String sessionId() {
            return session == null ? null : session.id;
        }
    }

    static final class Session {
        final String id;
        final String role;
        Client client;
        long closedAt = -1;
        boolean needKeyframe;
        final LinkedHashMap<String, Pending> recent = new LinkedHashMap<>();
        double tokens;
        long at;

        Session(String id, String role, double tokens, long at) {
            this.id = id;
            this.role = role;
            this.tokens = tokens;
            this.at = at;
        }
    }

    static final class Pending {
        boolean done;
        ControlResult result;
        final long at;

        Pending(long at) {
            this.at = at;
        }
    }

    /** Сообщение: seq, канал (null — сообщение одному клиенту), текст конверта, тик. */
    record Item(long seq, String ch, String t, String text, long tick) {}

    static final class Ring {
        final Item[] a;
        int head;
        int size;
        long evictedMax;

        Ring(int capacity) {
            a = new Item[capacity];
        }

        Item at(int i) {
            return a[(head + i) % a.length];
        }

        void push(Item it) {
            if (size < a.length) {
                a[(head + size) % a.length] = it;
                size++;
            } else {
                a[head] = it;
                head = (head + 1) % a.length;
            }
        }
    }

    /** Счётчики (имена как в stats у hub.js). */
    public static final class Stats {
        public long connections;
        public long rejected;
        public long published;
        public long frames;
        public long bytes;
        public long keyframes;
        public long skippedDeltas;
        public long replayed;
        public long resumes;
        public long controls;
        public long rateLimited;
        public long duplicates;
        public long timeouts;
        public long errors;
        /** Команды, отклонённые в clean (clean_mode). */
        public long cleanRefused;
        public long modeChanges;
    }

    /** Слушатель смены режима: зовётся в главном потоке после публикации mode.state. */
    @FunctionalInterface
    public interface ModeListener {
        void changed(String mode, String source);
    }

    private final Function<String, Tokens.Result> verify;
    private final Map<String, ControlHandler> controls;
    private final LongSupplier now;
    private final Executor callbacks;
    public final String epoch;
    public final int tickRate;
    public final Limits limits;
    /** Тик сервера: ставит владелец перед world/publish/flush. */
    public long tick;
    private long seq;
    private long flushedSeq;
    private final List<Item> outbox = new ArrayList<>();
    private final Map<String, Ring> rings = new HashMap<>();
    private final WorldTracker world = new WorldTracker();
    private long kf;
    private long lastKeyframeTick = Long.MIN_VALUE / 2;
    private final Set<Client> clients = new LinkedHashSet<>();
    private final Map<String, Session> sessions = new LinkedHashMap<>();
    private long sessionSeq;
    public final Stats stats = new Stats();
    private String mode = Protocol.MODE_DEFAULT;
    private long modeSince;
    private String modeSource = "default";
    private ModeListener modeListener;

    /**
     * @param verify проверка токена (Tokens.verify с секретом сервера)
     * @param controls обработчики control.* по типу
     * @param now часы, мс
     * @param epoch метка запуска сервера: resume только в пределах одного запуска (null — из часов)
     * @param callbacks куда возвращать асинхронные итоги команд (главный поток)
     */
    public BridgeHub(Function<String, Tokens.Result> verify, Map<String, ControlHandler> controls, LongSupplier now, String epoch,
                     int tickRate, Limits limits, Executor callbacks) {
        this.verify = verify;
        this.controls = Map.copyOf(controls);
        this.now = now;
        this.epoch = epoch != null ? epoch : Long.toString(now.getAsLong(), 36);
        this.tickRate = tickRate;
        this.limits = limits;
        this.callbacks = callbacks;
        this.modeSince = now.getAsLong();
    }

    // ------------------------------------------------------------------ режим clean | show

    /** Режим при запуске (из конфига или окружения): без публикации и без слушателя. */
    public void initMode(String m, String source) {
        if (m == null || !Protocol.MODES.contains(m)) throw new IllegalArgumentException("режим: clean или show, а не " + m);
        mode = m;
        modeSource = source;
        modeSince = now.getAsLong();
    }

    public void onMode(ModeListener listener) {
        this.modeListener = listener;
    }

    public String mode() {
        return mode;
    }

    public boolean isShow() {
        return "show".equals(mode);
    }

    /** {mode, label, since, source} — то же, что в mode.state. */
    public JsonObject modeState() {
        JsonObject o = new JsonObject();
        o.addProperty("mode", mode);
        o.addProperty("label", Protocol.modeLabel(mode));
        o.add("since", Json.num(modeSince));
        o.addProperty("source", modeSource);
        return o;
    }

    /**
     * Сменить режим. Публикует mode.state (канал mode: оверлей, приложение, инструменты) и зовёт слушателя — плагин при
     * переходе в clean снимает всё, что внесли зрители и Директор. Тот же режим — ok, changed: false.
     *
     * @param source кто сменил: control (команда app), command (/bridge mode), …
     */
    public ControlResult setMode(String m, String source) {
        if (m == null || !Protocol.MODES.contains(m)) return ControlResult.fail("bad_mode");
        boolean changed = !m.equals(mode);
        String error = null;
        if (changed) {
            mode = m;
            modeSince = now.getAsLong();
            modeSource = source;
            stats.modeChanges++;
            publish("mode.state", modeState());
            if (modeListener != null) {
                try {
                    modeListener.changed(m, source);
                } catch (RuntimeException e) {
                    stats.errors++;
                    error = message(e); // режим сменён; ошибка уборки — в ack, чтобы её увидели
                }
            }
        }
        JsonObject data = modeState();
        data.addProperty("changed", changed);
        return new ControlResult(true, null, null, data, error);
    }

    // ------------------------------------------------------------------ транспорт

    /** Новое соединение: ждём hello. */
    public Client open(Conn conn) {
        Client c = new Client(conn, now.getAsLong());
        clients.add(c);
        stats.connections++;
        return c;
    }

    /** Текст от клиента. */
    public void message(Client client, String text) {
        if (client.state == State.CLOSED) return;
        client.lastHeard = now.getAsLong();
        Json.Message m;
        try {
            m = Json.decode(text);
        } catch (ProtocolException e) {
            if (client.state == State.HELLO) drop(client, Protocol.CLOSE_PROTOCOL, e.code());
            else error(client, e.code());
            return;
        }
        if (client.state == State.HELLO) {
            hello(client, m);
            return;
        }
        switch (m.t()) {
            case "ping" -> {
                JsonObject d = new JsonObject();
                d.add("id", orNull(m.d().get("id")));
                d.add("ts", orNull(m.d().get("ts")));
                d.add("serverTime", Json.num(now.getAsLong()));
                direct(client, "pong", d);
            }
            case "control.chaos", "control.director", "control.bot", "control.mode" -> control(client, m.t(), m.d());
            case "hello" -> error(client, "already_hello");
            default -> error(client, "unknown_type");
        }
    }

    private static JsonElement orNull(JsonElement el) {
        return el == null ? JsonNull.INSTANCE : el;
    }

    /** Соединение закрыто (любой стороной). */
    public void closed(Client client) {
        if (client.state == State.CLOSED) return;
        client.state = State.CLOSED;
        clients.remove(client);
        Session s = client.session;
        if (s != null && s.client == client) {
            s.client = null;
            s.closedAt = now.getAsLong();
            s.needKeyframe = client.needKeyframe;
        }
    }

    void drop(Client client, int code, String reason) {
        if (client.state == State.HELLO) stats.rejected++;
        client.conn.close(code, reason);
        closed(client);
    }

    private static List<String> wantList(JsonElement el) {
        if (el == null || !el.isJsonArray()) return null;
        List<String> out = new ArrayList<>();
        for (JsonElement x : el.getAsJsonArray()) out.add(Json.string(x)); // не строка — null: длину сохраняем, как в JS
        return out;
    }

    private void hello(Client client, Json.Message m) {
        if (!m.t().equals("hello")) {
            drop(client, Protocol.CLOSE_PROTOCOL, "hello_expected");
            return;
        }
        JsonObject d = m.d();
        if (!Protocol.PROTO.equals(Json.string(d.get("proto")))) {
            drop(client, Protocol.CLOSE_PROTOCOL, "bad_proto");
            return;
        }
        Tokens.Result auth = verify.apply(Json.string(d.get("token")));
        if (auth == null || !auth.ok()) {
            drop(client, Protocol.CLOSE_UNAUTHORIZED, auth == null || auth.reason() == null ? "unauthorized" : auth.reason());
            return;
        }
        if (d.has("role") && !auth.role().equals(Json.string(d.get("role")))) {
            drop(client, Protocol.CLOSE_UNAUTHORIZED, "role_mismatch");
            return;
        }
        client.role = auth.role();
        client.channels.clear();
        client.channels.addAll(Protocol.grantedChannels(auth.role(), wantList(d.get("want"))));
        client.state = State.READY;

        // resume: та же сессия этого запуска сервера
        Session session = null;
        boolean resumed = false;
        List<String> missed = new ArrayList<>();
        JsonElement r = d.get("resume");
        if (r != null && r.isJsonObject()) {
            JsonObject ro = r.getAsJsonObject();
            String sid = Json.string(ro.get("sessionId"));
            if (sid != null) {
                Session s = sessions.get(sid);
                Long ls = Json.integer(ro.get("lastSeq"));
                Long lastSeq = ls != null && ls >= 0 && ls <= flushedSeq ? ls : null;
                if (s != null && s.role.equals(auth.role()) && lastSeq != null) {
                    if (s.client != null && s.client != client) {
                        // старое соединение ещё числится живым — новое забирает сессию
                        Client old = s.client;
                        closed(old);
                        old.conn.close(Protocol.CLOSE_NORMAL, "сессия продолжена другим соединением");
                    }
                    session = s;
                    resumed = true;
                    stats.resumes++;
                    client.lastSeq = lastSeq;
                }
            }
        }
        if (session == null) {
            session = new Session(epoch + "-" + (++sessionSeq), auth.role(), limits.controlPerSec(), now.getAsLong());
            sessions.put(session.id, session);
        }
        session.client = client;
        session.closedAt = -1;
        client.session = session;

        List<Item> replay = new ArrayList<>();
        boolean worldCovered = true;
        if (resumed) {
            for (String ch : client.channels) {
                Ring ring = rings.get(ch);
                if (ring != null && ring.evictedMax > client.lastSeq) {
                    if (ch.equals("world")) worldCovered = false;
                    else missed.add(ch);
                    continue;
                }
                if (ring == null) continue;
                for (int i = 0; i < ring.size; i++) {
                    Item it = ring.at(i);
                    if (it.seq() > client.lastSeq && it.seq() <= flushedSeq) replay.add(it);
                }
            }
            replay.sort(Comparator.comparingLong(Item::seq));
        }
        client.needKeyframe = client.channels.contains("world") && (!resumed || session.needKeyframe || !worldCovered);
        if (client.needKeyframe) replay.removeIf(it -> "world".equals(it.ch()));

        // tick у welcome — не позже первого досылаемого сообщения: в соединении и seq, и tick не убывают
        long welcomeTick = replay.isEmpty() ? tick : replay.get(0).tick();
        JsonObject w = new JsonObject();
        w.addProperty("sessionId", session.id);
        w.add("serverTime", Json.num(now.getAsLong()));
        w.addProperty("tickRate", tickRate);
        w.addProperty("keyframeEvery", limits.keyframeEveryTicks());
        w.addProperty("role", auth.role());
        w.addProperty("mode", mode);
        JsonArray chs = new JsonArray();
        for (String ch : client.channels) chs.add(ch);
        w.add("channels", chs);
        w.addProperty("resumed", resumed);
        JsonArray ms = new JsonArray();
        for (String ch : missed) ms.add(ch);
        w.add("missed", ms);
        direct(client, "welcome", w, welcomeTick);
        if (!replay.isEmpty()) {
            send(client, replay);
            stats.replayed += replay.size();
        }
        if (resumed) client.lastSeq = Math.max(client.lastSeq, flushedSeq);
    }

    // ------------------------------------------------------------------ сообщения

    /** Сообщение только этому клиенту (сессия, ответы). */
    void direct(Client client, String t, JsonElement d) {
        direct(client, t, d, tick);
    }

    void direct(Client client, String t, JsonElement d, long atTick) {
        if (client.state != State.READY && !t.equals("error")) return;
        String text = Json.envelope(t, Json.encode(d), client.lastSeq, atTick, now.getAsLong());
        send(client, List.of(new Item(client.lastSeq, null, t, text, atTick)));
    }

    private void error(Client client, String code) {
        stats.errors++;
        client.errors++;
        if (client.errors > limits.maxErrors()) {
            drop(client, Protocol.CLOSE_PROTOCOL, "too_many_errors");
            return;
        }
        JsonObject d = new JsonObject();
        d.addProperty("code", code);
        direct(client, "error", d);
    }

    /** Сообщение потока: seq, кольцо канала, отправка на ближайшем flush. */
    public long publish(String t, JsonElement d) {
        return publishRaw(t, Json.encode(d));
    }

    /** То же с уже закодированной нагрузкой d (JSON-объект). */
    public long publishRaw(String t, String d) {
        String ch = Protocol.channelOf(t);
        if (ch == null || ch.equals("control")) throw new ProtocolException("bad_type", "publish: " + t + " не сообщение потока");
        long s = ++seq;
        String text = Json.envelope(t, d, s, tick, now.getAsLong());
        int bytes = Protocol.utf8Length(text);
        if (bytes > limits.maxFrameBytes() - BATCH_OVERHEAD) throw new ProtocolException("too_big", t + ": " + bytes + " байт");
        Ring r = rings.computeIfAbsent(ch, k -> new Ring(limits.resumeWindow()));
        if (r.size == r.a.length) r.evictedMax = r.at(0).seq();
        Item item = new Item(s, ch, t, text, tick);
        r.push(item);
        outbox.add(item);
        stats.published++;
        return s;
    }

    /** Полный список сущностей тика (Entity.of): delta относительно прошлого тика, если есть изменения. */
    public String world(List<Entity> list) {
        String delta = world.update(list);
        if (delta != null) publishRaw("world.delta", delta);
        return delta;
    }

    /** Части keyframe текущего мира (seq — последний выданный: keyframe покрывает весь мир на этот момент). */
    private List<Item> keyframeItems() {
        long k = ++kf;
        long s = seq;
        List<Item> out = new ArrayList<>();
        for (WorldTracker.Part p : WorldTracker.split(world.list(), k, limits.maxFrameBytes(), 256)) {
            out.add(new Item(s, "world", "world.keyframe", Json.envelope("world.keyframe", p.json(), s, tick, now.getAsLong()), tick));
        }
        return out;
    }

    /** Отправка накопленного за тик: одно сообщение или batch ≤ maxFrameBytes на клиента. */
    public void flush() {
        boolean periodic = tick - lastKeyframeTick >= limits.keyframeEveryTicks();
        if (periodic) lastKeyframeTick = tick;
        List<Item> kfItems = null;
        for (Client client : new ArrayList<>(clients)) {
            if (client.state != State.READY) continue;
            boolean wantsWorld = client.channels.contains("world");
            boolean congested = client.conn.bufferedAmount() > limits.backpressureBytes();
            if (congested && wantsWorld) {
                client.needKeyframe = true;
                client.lagging = true; // пропуски из-за затора считаются отдельно от ожидания первого keyframe
            }
            List<Item> items = new ArrayList<>();
            for (Item it : outbox) {
                if (!client.channels.contains(it.ch())) continue;
                if (it.t().equals("world.delta") && client.needKeyframe) {
                    if (client.lagging) stats.skippedDeltas++;
                    continue;
                }
                items.add(it);
            }
            if (wantsWorld && !congested && (client.needKeyframe || periodic)) {
                if (kfItems == null) kfItems = keyframeItems();
                items.addAll(kfItems);
                client.needKeyframe = false;
                client.lagging = false;
                stats.keyframes++;
            }
            client.lastSeq = seq;
            if (!items.isEmpty()) send(client, items);
        }
        flushedSeq = seq;
        outbox.clear();
    }

    /**
     * Отправка сообщений по порядку: одно — как есть, несколько — batch, каждый кадр ≤ maxFrameBytes.
     * seq батча — наибольший seq в нём (seq у клиента не убывает).
     */
    private void send(Client client, List<Item> items) {
        if (items.size() == 1) {
            write(client, items.get(0).text());
            return;
        }
        int limit = limits.maxFrameBytes() - BATCH_OVERHEAD;
        List<String> cur = new ArrayList<>();
        int size = 0;
        long top = 0;
        for (Item it : items) {
            int n = Protocol.utf8Length(it.text()) + 1;
            if (!cur.isEmpty() && size + n > limit) {
                out(client, cur, top);
                cur = new ArrayList<>();
                size = 0;
                top = 0;
            }
            cur.add(it.text());
            size += n;
            if (it.seq() > top) top = it.seq();
        }
        out(client, cur, top);
    }

    private void out(Client client, List<String> cur, long top) {
        if (cur.size() == 1) write(client, cur.get(0));
        else if (!cur.isEmpty()) write(client, Json.batch(cur, top, tick, now.getAsLong()));
    }

    private void write(Client client, String text) {
        if (!client.conn.send(text)) return;
        stats.frames++;
        stats.bytes += Protocol.utf8Length(text);
    }

    // ------------------------------------------------------------------ control.*

    private void control(Client client, String t, JsonObject d) {
        String requestId = Json.string(d.get("requestId"));
        if (requestId == null || requestId.isEmpty() || requestId.length() > limits.requestIdMax()) {
            error(client, "bad_request");
            return;
        }
        if (!Protocol.canWrite(client.role, t)) {
            ack(client.session, requestId, ControlResult.fail("forbidden"));
            return;
        }
        Session s = client.session;
        Pending prev = s.recent.get(requestId);
        if (prev != null) {
            stats.duplicates++;
            if (prev.done) ack(s, requestId, prev.result);
            return; // ещё исполняется — ack придёт, когда будет готов
        }
        // режим переключает сам хаб; в clean команды, меняющие мир, не доходят ни до лимита, ни до обработчиков
        if (t.equals("control.mode")) {
            finish(s, requestId, remember(s, requestId), setMode(Json.string(d.get("mode")), "control"));
            return;
        }
        if (Protocol.GATED.contains(t) && !isShow()) {
            stats.cleanRefused++;
            finish(s, requestId, remember(s, requestId), ControlResult.fail("clean_mode"));
            return;
        }
        if (t.equals("control.chaos")) {
            long n = now.getAsLong();
            s.tokens = Math.min(limits.controlPerSec(), s.tokens + ((n - s.at) / 1000.0) * limits.controlPerSec());
            s.at = n;
            if (s.tokens < 1) {
                stats.rateLimited++;
                ack(s, requestId, ControlResult.fail("rate_limited"));
                return;
            }
            s.tokens -= 1;
        }
        ControlHandler handler = controls.get(t);
        if (handler == null) {
            ack(s, requestId, ControlResult.fail("unsupported"));
            return;
        }
        Pending entry = remember(s, requestId);
        stats.controls++;
        CompletionStage<ControlResult> res;
        try {
            res = handler.handle(d, client.role, s.id);
        } catch (Exception e) {
            finish(s, requestId, entry, ControlResult.fail("host_error", message(e)));
            return;
        }
        if (res == null) {
            finish(s, requestId, entry, ControlResult.fail("host_error", "хост не вернул итог"));
            return;
        }
        CompletableFuture<ControlResult> f = res.toCompletableFuture();
        if (f.isDone()) {
            ControlResult r = null;
            Throwable err = null;
            try {
                r = f.join();
            } catch (CompletionException | CancellationException x) {
                err = x;
            }
            settle(s, requestId, entry, r, err);
        } else {
            res.whenComplete((r, e) -> callbacks.execute(() -> settle(s, requestId, entry, r, e)));
        }
    }

    /** Запомнить requestId: повтор вернёт тот же ack и не исполнит команду снова. */
    private Pending remember(Session s, String requestId) {
        Pending entry = new Pending(now.getAsLong());
        s.recent.put(requestId, entry);
        if (s.recent.size() > limits.recentRequests()) {
            Iterator<String> it = s.recent.keySet().iterator();
            it.next();
            it.remove();
        }
        return entry;
    }

    private void settle(Session s, String requestId, Pending entry, ControlResult r, Throwable e) {
        Throwable cause = e instanceof CompletionException && e.getCause() != null ? e.getCause() : e;
        if (cause != null) finish(s, requestId, entry, ControlResult.fail("host_error", message(cause)));
        else if (r == null) finish(s, requestId, entry, ControlResult.fail("host_error", "хост не вернул итог"));
        else finish(s, requestId, entry, r);
    }

    private void finish(Session s, String requestId, Pending entry, ControlResult result) {
        if (entry.done) return;
        entry.done = true;
        entry.result = result;
        ack(s, requestId, result);
    }

    private static String message(Throwable e) {
        return e.getMessage() != null ? e.getMessage() : e.toString();
    }

    /** ack идёт текущему соединению сессии (после переподключения — новому). */
    private void ack(Session session, String requestId, ControlResult result) {
        Client c = session == null ? null : session.client;
        if (c == null || c.state != State.READY) return;
        direct(c, "control.ack", result.ack(requestId));
    }

    // ------------------------------------------------------------------ время

    /** Таймауты: hello, молчание клиента, исполнение команд; старые сессии. */
    public void sweep() {
        long n = now.getAsLong();
        for (Client c : new ArrayList<>(clients)) {
            if (c.state == State.HELLO && n - c.openedAt > limits.helloTimeoutMs()) drop(c, Protocol.CLOSE_TIMEOUT, "hello_timeout");
            else if (c.state == State.READY && n - c.lastHeard > limits.timeoutMs()) drop(c, Protocol.CLOSE_TIMEOUT, "timeout");
        }
        for (Iterator<Session> it = sessions.values().iterator(); it.hasNext(); ) {
            Session s = it.next();
            for (Map.Entry<String, Pending> e : s.recent.entrySet()) {
                Pending p = e.getValue();
                if (!p.done && n - p.at > limits.controlTimeoutMs()) {
                    p.done = true;
                    p.result = ControlResult.fail("timeout");
                    stats.timeouts++;
                    ack(s, e.getKey(), p.result);
                }
            }
            if (s.client == null && s.closedAt >= 0 && n - s.closedAt > limits.timeoutMs() * 4) it.remove();
        }
    }

    // ------------------------------------------------------------------ состояние

    public int clientCount() {
        return clients.size();
    }

    public int sessionCount() {
        return sessions.size();
    }

    public long seq() {
        return seq;
    }

    public long flushedSeq() {
        return flushedSeq;
    }

    /** Текущий мир сервера (для проверок и keyframe). */
    public List<Entity> worldList() {
        return world.list();
    }

    public int worldSize() {
        return world.size();
    }

    public JsonObject summary() {
        JsonObject o = new JsonObject();
        o.addProperty("clients", clients.size());
        o.addProperty("sessions", sessions.size());
        o.addProperty("seq", seq);
        o.addProperty("entities", world.size());
        o.addProperty("connections", stats.connections);
        o.addProperty("rejected", stats.rejected);
        o.addProperty("published", stats.published);
        o.addProperty("frames", stats.frames);
        o.addProperty("bytes", stats.bytes);
        o.addProperty("keyframes", stats.keyframes);
        o.addProperty("skippedDeltas", stats.skippedDeltas);
        o.addProperty("replayed", stats.replayed);
        o.addProperty("resumes", stats.resumes);
        o.addProperty("controls", stats.controls);
        o.addProperty("rateLimited", stats.rateLimited);
        o.addProperty("duplicates", stats.duplicates);
        o.addProperty("timeouts", stats.timeouts);
        o.addProperty("errors", stats.errors);
        o.addProperty("mode", mode);
        o.addProperty("cleanRefused", stats.cleanRefused);
        o.addProperty("modeChanges", stats.modeChanges);
        return o;
    }
}
