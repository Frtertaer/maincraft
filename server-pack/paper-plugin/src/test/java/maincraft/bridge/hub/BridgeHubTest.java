package maincraft.bridge.hub;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import maincraft.bridge.protocol.Json;
import maincraft.bridge.protocol.Protocol;
import maincraft.bridge.protocol.ProtocolException;
import maincraft.bridge.protocol.Tokens;
import org.junit.jupiter.api.Test;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.function.IntConsumer;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

/** Перенос modules/bridge/test/hub.test.mjs: те же сценарии и ожидания для хаба на Java. */
class BridgeHubTest {
    static final Map<String, String> TOKENS = Map.of("tok-app", "app", "tok-operator", "operator", "tok-overlay", "overlay", "tok-tool", "tool");

    static Tokens.Result verify(String tok) {
        String role = tok == null ? null : TOKENS.get(tok);
        return role != null ? new Tokens.Result(true, role, 0, null, null) : new Tokens.Result(false, null, 0, null, "bad_signature");
    }

    static final class Clock {
        long t = 1_000_000;
    }

    static final class Setup {
        final BridgeHub hub;
        final Clock clock;

        Setup(BridgeHub hub, Clock clock) {
            this.hub = hub;
            this.clock = clock;
        }
    }

    static Setup makeHub(Map<String, ControlHandler> controls, BridgeHub.Limits limits) {
        Clock clock = new Clock();
        return new Setup(new BridgeHub(BridgeHubTest::verify, controls, () -> clock.t, "e1", 20, limits, Runnable::run), clock);
    }

    static Setup makeHub() {
        return makeHub(Map.of(), BridgeHub.Limits.defaults());
    }

    static final class FakeConn implements BridgeHub.Conn {
        final List<String> frames = new ArrayList<>();
        int[] closedCode;
        String closedReason;
        long buffered;

        @Override
        public boolean send(String text) {
            if (closedCode != null) return false;
            frames.add(text);
            return true;
        }

        @Override
        public void close(int code, String reason) {
            if (closedCode == null) {
                closedCode = new int[]{code};
                closedReason = reason;
            }
        }

        @Override
        public long bufferedAmount() {
            return buffered;
        }

        Integer code() {
            return closedCode == null ? null : closedCode[0];
        }

        /** Все сообщения из пришедших кадров (батчи развёрнуты), кадры очищаются. */
        List<JsonObject> take() {
            List<JsonObject> out = new ArrayList<>();
            for (String f : frames) {
                JsonObject m = JsonParser.parseString(f).getAsJsonObject();
                if (m.get("t").getAsString().equals("batch")) for (JsonElement e : m.getAsJsonArray("d")) out.add(e.getAsJsonObject());
                else out.add(m);
            }
            frames.clear();
            return out;
        }
    }

    record Conn(FakeConn conn, BridgeHub.Client client) {}

    static Conn connect(BridgeHub hub, String token, String extra) {
        FakeConn conn = new FakeConn();
        BridgeHub.Client client = hub.open(conn);
        hub.message(client, "{\"v\":1,\"t\":\"hello\",\"d\":{\"proto\":\"" + Protocol.PROTO + "\",\"token\":\"" + token + "\"" + (extra.isEmpty() ? "" : "," + extra) + "}}");
        return new Conn(conn, client);
    }

    static void send(BridgeHub hub, BridgeHub.Client c, String t, String d) {
        hub.message(c, "{\"v\":1,\"t\":\"" + t + "\",\"d\":" + d + "}");
    }

    /** Мир на тик: n мобов, двигаются по тику. */
    static List<Entity> worldAt(int tick) {
        List<Entity> out = new ArrayList<>();
        for (int i = 0; i < 5; i++) out.add(Entity.of(i + 1, "zombie", i + tick * 0.1, 64, -i, tick % 360, 20, 20, 0));
        return out;
    }

    static void step(BridgeHub hub, int tick, IntConsumer extra) {
        hub.tick = tick;
        hub.world(worldAt(tick));
        if (extra != null) extra.accept(tick);
        hub.flush();
    }

    /** Мир на стороне клиента (как WorldState в protocol.js). */
    static final class WorldState {
        Map<Integer, JsonObject> entities = new LinkedHashMap<>();
        Map<Integer, JsonObject> pending;
        long pendingKf = -1;
        int got;
        boolean ready;
        int keyframes;
        int deltas;
        JsonObject welcome;

        void applyKeyframe(JsonObject d) {
            long kf = d.get("kf").getAsLong();
            int part = d.get("part").getAsInt();
            if (part == 0 || pending == null || pendingKf != kf) {
                pending = new LinkedHashMap<>();
                pendingKf = kf;
                got = 0;
            }
            if (got != part) {
                pending = null;
                return;
            }
            for (JsonElement e : d.getAsJsonArray("entities")) pending.put(e.getAsJsonObject().get("id").getAsInt(), e.getAsJsonObject().deepCopy());
            got++;
            if (got == d.get("parts").getAsInt()) {
                entities = pending;
                pending = null;
                keyframes++;
                ready = true;
            }
        }

        void applyDelta(JsonObject d) {
            if (!ready) return;
            for (JsonElement el : d.getAsJsonArray("entities")) {
                JsonObject e = el.getAsJsonObject();
                int id = e.get("id").getAsInt();
                JsonObject cur = entities.get(id);
                if (cur != null) for (String k : e.keySet()) cur.add(k, e.get(k));
                else entities.put(id, e.deepCopy());
            }
            for (JsonElement id : d.getAsJsonArray("gone")) entities.remove(id.getAsInt());
            deltas++;
        }

        List<JsonObject> list() {
            return new ArrayList<>(entities.values());
        }
    }

    static List<JsonObject> serverWorld(BridgeHub hub) {
        List<JsonObject> out = new ArrayList<>();
        for (Entity e : hub.worldList()) out.add(JsonParser.parseString(e.toJson()).getAsJsonObject());
        return out;
    }

    static void absorb(FakeConn conn, WorldState state, List<Integer> chaos) {
        for (JsonObject m : conn.take()) {
            String t = m.get("t").getAsString();
            switch (t) {
                case "world.keyframe" -> state.applyKeyframe(m.getAsJsonObject("d"));
                case "world.delta" -> state.applyDelta(m.getAsJsonObject("d"));
                case "chaos.event" -> chaos.add(m.getAsJsonObject("d").get("n").getAsInt());
                case "welcome" -> state.welcome = m.getAsJsonObject("d");
                default -> { }
            }
        }
    }

    @Test
    void helloTokenRoleProtocolAndTimeouts() {
        Setup s = makeHub();
        BridgeHub hub = s.hub;
        Conn bad = connect(hub, "tok-bad", "");
        assertEquals(Protocol.CLOSE_UNAUTHORIZED, bad.conn.code());
        assertEquals(0, bad.conn.frames.size());
        assertEquals("role_mismatch", connect(hub, "tok-overlay", "\"role\":\"app\"").conn.closedReason);
        assertEquals(Protocol.CLOSE_PROTOCOL, connect(hub, "tok-app", "\"proto\":\"mc-bridge/2\"").conn.code());
        FakeConn notHello = new FakeConn();
        send(hub, hub.open(notHello), "ping", "{\"id\":1}");
        assertEquals(Protocol.CLOSE_PROTOCOL, notHello.code());
        FakeConn junk = new FakeConn();
        hub.message(hub.open(junk), "{oops");
        assertEquals(Protocol.CLOSE_PROTOCOL, junk.code());

        Conn ok = connect(hub, "tok-overlay", "\"role\":\"overlay\",\"want\":[\"world\",\"chaos\",\"telemetry\"]");
        JsonObject welcome = ok.conn.take().get(0);
        assertEquals("welcome", welcome.get("t").getAsString());
        JsonObject w = welcome.getAsJsonObject("d");
        assertEquals("[\"world\",\"chaos\"]", w.get("channels").toString(), "telemetry оверлею не положена");
        assertFalse(w.get("resumed").getAsBoolean());
        assertEquals(20, w.get("tickRate").getAsInt());
        assertEquals(100, w.get("keyframeEvery").getAsInt());
        assertTrue(w.get("sessionId").getAsString().matches("^e1-\\d+$"));
        assertEquals(5, hub.stats.rejected);

        FakeConn silent = new FakeConn();
        hub.open(silent);
        s.clock.t += Protocol.HELLO_TIMEOUT_MS + 1;
        hub.sweep();
        assertEquals(Protocol.CLOSE_TIMEOUT, silent.code());
        s.clock.t += Protocol.TIMEOUT_MS - Protocol.HELLO_TIMEOUT_MS - 100;
        send(hub, ok.client, "ping", "{\"id\":7,\"ts\":5}");
        JsonObject pong = ok.conn.take().get(0).getAsJsonObject("d");
        assertEquals(7, pong.get("id").getAsInt());
        assertEquals(5, pong.get("ts").getAsInt());
        s.clock.t += Protocol.TIMEOUT_MS - 1;
        hub.sweep();
        assertNull(ok.conn.code());
        s.clock.t += 2;
        hub.sweep();
        assertEquals(Protocol.CLOSE_TIMEOUT, ok.conn.code());
        assertEquals(0, hub.clientCount());
    }

    @Test
    void keyframeThenDeltasOneFramePerTickChannelsFiltered() {
        BridgeHub hub = makeHub().hub;
        Conn ov = connect(hub, "tok-overlay", "");
        Conn tool = connect(hub, "tok-tool", "\"want\":[\"telemetry\"]");
        ov.conn.take();
        tool.conn.take();
        WorldState state = new WorldState();
        long lastSeq = 0;
        for (int tick = 1; tick <= 250; tick++) {
            step(hub, tick, t -> {
                if (t % 7 == 0) hub.publish("chaos.event", obj("id", "c" + t, "status", "done"));
                if (t % 20 == 0) hub.publish("telemetry.server", obj("tps", 20));
            });
            assertEquals(1, ov.conn.frames.size(), "тик " + tick + ": один кадр");
            for (JsonObject m : ov.conn.take()) {
                long seq = m.get("seq").getAsLong();
                assertTrue(seq >= lastSeq, "seq не убывает");
                lastSeq = seq;
                String t = m.get("t").getAsString();
                assertTrue(List.of("world.keyframe", "world.delta", "chaos.event").contains(t), t);
                if (t.equals("world.keyframe")) state.applyKeyframe(m.getAsJsonObject("d"));
                if (t.equals("world.delta")) state.applyDelta(m.getAsJsonObject("d"));
            }
            assertEquals(serverWorld(hub), state.list(), "тик " + tick);
            for (JsonObject m : tool.conn.take()) assertEquals("telemetry.server", m.get("t").getAsString());
        }
        assertEquals(3, state.keyframes, "keyframe при входе и каждые 100 тиков");
        assertTrue(state.deltas >= 240);
    }

    @Test
    void batchIsSplitByFrameLimitInOrder() {
        BridgeHub hub = makeHub().hub;
        Conn app = connect(hub, "tok-app", "\"want\":[\"chaos\"]");
        app.conn.take();
        hub.tick = 1;
        for (int i = 0; i < 300; i++) hub.publish("chaos.event", obj("id", i, "text", "ж".repeat(500)));
        hub.flush();
        assertTrue(app.conn.frames.size() >= 4, "кадров " + app.conn.frames.size());
        for (String f : app.conn.frames) assertTrue(Protocol.utf8Length(f) <= Protocol.MAX_FRAME_BYTES);
        List<Integer> ids = new ArrayList<>();
        for (JsonObject m : app.conn.take()) ids.add(m.getAsJsonObject("d").get("id").getAsInt());
        List<Integer> want = new ArrayList<>();
        for (int i = 0; i < 300; i++) want.add(i);
        assertEquals(want, ids);
        assertEquals("too_big", assertThrows(ProtocolException.class, () -> hub.publish("chaos.event", obj("text", "x".repeat(70000)))).code());
        assertEquals("bad_type", assertThrows(ProtocolException.class, () -> hub.publish("control.ack", new JsonObject())).code());
        assertEquals("bad_type", assertThrows(ProtocolException.class, () -> hub.publish("welcome", new JsonObject())).code());
    }

    @Test
    void resumeReplaysMissedWithoutGapsOrDuplicates() {
        BridgeHub hub = makeHub().hub;
        WorldState state = new WorldState();
        List<Integer> chaos = new ArrayList<>();
        Conn a = connect(hub, "tok-app", "");
        absorb(a.conn, state, chaos);
        String sessionId = state.welcome.get("sessionId").getAsString();
        IntConsumer pub = t -> hub.publish("chaos.event", obj("n", t));
        for (int t = 1; t <= 10; t++) {
            step(hub, t, pub);
            absorb(a.conn, state, chaos);
        }
        long lastSeq = hub.flushedSeq();
        hub.closed(a.client);
        for (int t = 11; t <= 20; t++) step(hub, t, pub);
        // переподключение посреди тика 21: часть его сообщений уже опубликована, но ещё не отправлена
        hub.tick = 21;
        hub.world(worldAt(21));
        pub.accept(21);
        long kfBefore = hub.stats.keyframes;
        a = connect(hub, "tok-app", "\"resume\":{\"sessionId\":\"" + sessionId + "\",\"lastSeq\":" + lastSeq + "}");
        absorb(a.conn, state, chaos);
        assertTrue(state.welcome.get("resumed").getAsBoolean());
        assertEquals(sessionId, state.welcome.get("sessionId").getAsString());
        assertEquals(0, state.welcome.getAsJsonArray("missed").size());
        hub.flush();
        absorb(a.conn, state, chaos);
        assertEquals(kfBefore, hub.stats.keyframes, "keyframe не понадобился");
        List<Integer> want = new ArrayList<>();
        for (int i = 1; i <= 21; i++) want.add(i);
        assertEquals(want, chaos);
        assertEquals(serverWorld(hub), state.list());
        assertEquals(20, hub.stats.replayed, "10 событий хаоса и 10 delta за время разрыва");
    }

    @Test
    void resumeOutsideWindowNamesLostChannelsAndWorldComesAsKeyframe() {
        BridgeHub hub = makeHub(Map.of(), BridgeHub.Limits.defaults().withResumeWindow(16)).hub;
        WorldState state = new WorldState();
        List<Integer> chaos = new ArrayList<>();
        Conn a = connect(hub, "tok-app", "");
        absorb(a.conn, state, chaos);
        String sessionId = state.welcome.get("sessionId").getAsString();
        for (int t = 1; t <= 3; t++) {
            step(hub, t, x -> hub.publish("chaos.event", obj("n", x)));
            absorb(a.conn, state, chaos);
        }
        long lastSeq = hub.flushedSeq();
        hub.closed(a.client);
        for (int t = 4; t <= 40; t++) step(hub, t, x -> hub.publish("chaos.event", obj("n", x)));
        a = connect(hub, "tok-app", "\"resume\":{\"sessionId\":\"" + sessionId + "\",\"lastSeq\":" + lastSeq + "}");
        absorb(a.conn, state, chaos);
        assertTrue(state.welcome.get("resumed").getAsBoolean());
        assertEquals("[\"chaos\"]", state.welcome.get("missed").toString());
        step(hub, 41, null);
        absorb(a.conn, state, chaos);
        assertEquals(serverWorld(hub), state.list(), "мир сошёлся по keyframe");
        assertEquals(List.of(1, 2, 3), chaos, "вне окна события не досылаются");

        for (String resume : List.of("{\"sessionId\":\"e0-1\",\"lastSeq\":0}", "{\"sessionId\":\"" + sessionId + "\",\"lastSeq\":" + (hub.flushedSeq() + 5) + "}",
                "{\"sessionId\":42,\"lastSeq\":1}")) {
            Conn b = connect(hub, "tok-app", "\"resume\":" + resume);
            JsonObject w = b.conn.take().get(0).getAsJsonObject("d");
            assertFalse(w.get("resumed").getAsBoolean(), resume);
            assertNotEquals(sessionId, w.get("sessionId").getAsString());
        }
        // сессию нельзя продолжить токеном другой роли
        Conn c = connect(hub, "tok-overlay", "\"resume\":{\"sessionId\":\"" + sessionId + "\",\"lastSeq\":" + hub.flushedSeq() + "}");
        assertFalse(c.conn.take().get(0).getAsJsonObject("d").get("resumed").getAsBoolean());
    }

    @Test
    void backpressureSkipsDeltasThenKeyframeAndResumeAfterSkipAlsoKeyframe() {
        BridgeHub hub = makeHub().hub;
        WorldState state = new WorldState();
        List<Integer> chaos = new ArrayList<>();
        Conn a = connect(hub, "tok-overlay", "");
        absorb(a.conn, state, chaos);
        String sessionId = state.welcome.get("sessionId").getAsString();
        step(hub, 1, null);
        absorb(a.conn, state, chaos);
        a.conn.buffered = Protocol.BACKPRESSURE_BYTES + 1;
        for (int t = 2; t <= 5; t++) {
            step(hub, t, x -> hub.publish("chaos.event", obj("n", x)));
            List<JsonObject> got = a.conn.take();
            for (JsonObject m : got) {
                assertEquals("chaos.event", m.get("t").getAsString(), "события хаоса идут, delta нет");
                chaos.add(m.getAsJsonObject("d").get("n").getAsInt());
            }
        }
        assertEquals(4, hub.stats.skippedDeltas);
        a.conn.buffered = 0;
        step(hub, 6, null);
        List<JsonObject> msgs = a.conn.take();
        assertEquals(1, msgs.size());
        assertEquals("world.keyframe", msgs.get(0).get("t").getAsString());
        state.applyKeyframe(msgs.get(0).getAsJsonObject("d"));
        assertEquals(serverWorld(hub), state.list());
        assertEquals(List.of(2, 3, 4, 5), chaos);

        // снова затор, и соединение рвётся: resume досылает события, а мир приходит keyframe-ом
        a.conn.buffered = Protocol.BACKPRESSURE_BYTES + 1;
        step(hub, 7, null);
        long lastSeq = hub.flushedSeq();
        hub.closed(a.client);
        step(hub, 8, x -> hub.publish("chaos.event", obj("n", x)));
        a = connect(hub, "tok-overlay", "\"resume\":{\"sessionId\":\"" + sessionId + "\",\"lastSeq\":" + lastSeq + "}");
        List<JsonObject> replay = a.conn.take();
        assertTrue(replay.get(0).getAsJsonObject("d").get("resumed").getAsBoolean());
        assertEquals(2, replay.size());
        assertEquals("chaos.event", replay.get(1).get("t").getAsString(), "delta не досылаются: мир в затор отстал");
        step(hub, 9, null);
        absorb(a.conn, state, chaos);
        assertEquals(serverWorld(hub), state.list());
    }

    @Test
    void controlRolesRateIdempotencyAsyncTimeoutAndAckToNewConnection() {
        List<String> calls = new ArrayList<>();
        java.util.concurrent.atomic.AtomicReference<CompletableFuture<ControlResult>> pending = new java.util.concurrent.atomic.AtomicReference<>();
        Map<String, ControlHandler> controls = new HashMap<>();
        controls.put("control.chaos", (d, role, sid) -> {
            calls.add(d.get("requestId").getAsString());
            String effect = d.get("effect").getAsString();
            switch (effect) {
                case "slow" -> {
                    pending.set(new CompletableFuture<>());
                    return pending.get();
                }
                case "never" -> {
                    return new CompletableFuture<>();
                }
                case "boom" -> throw new IllegalStateException("хост упал");
                default -> {
                    boolean ok = effect.equals("nemesis");
                    return new ControlResult(ok, ok ? null : "unknown_effect", new com.google.gson.JsonPrimitive("zombie#7"), null, null).now();
                }
            }
        });
        Setup s = makeHub(controls, BridgeHub.Limits.defaults());
        BridgeHub hub = s.hub;
        hub.initMode("show", "test"); // команды, меняющие мир, исполняются только в show
        Conn ov = connect(hub, "tok-overlay", "");
        ov.conn.take();
        send(hub, ov.client, "control.chaos", "{\"requestId\":\"o1\",\"effect\":\"nemesis\"}");
        assertEquals(List.of("{\"requestId\":\"o1\",\"ok\":false,\"reason\":\"forbidden\"}"), acks(ov.conn));
        Conn tool = connect(hub, "tok-tool", "");
        tool.conn.take();
        send(hub, tool.client, "control.chaos", "{\"requestId\":\"t1\",\"effect\":\"nemesis\"}");
        assertTrue(acks(tool.conn).get(0).contains("\"reason\":\"forbidden\""));
        assertEquals(List.of(), calls);

        Conn app = connect(hub, "tok-app", "");
        String sessionId = app.conn.take().get(0).getAsJsonObject("d").get("sessionId").getAsString();
        send(hub, app.client, "control.chaos", "{\"requestId\":\"a1\",\"effect\":\"nemesis\"}");
        assertEquals(List.of("{\"requestId\":\"a1\",\"ok\":true,\"reason\":null,\"target\":\"zombie#7\"}"), acks(app.conn));
        send(hub, app.client, "control.chaos", "{\"requestId\":\"a1\",\"effect\":\"nemesis\"}");
        assertEquals(List.of("{\"requestId\":\"a1\",\"ok\":true,\"reason\":null,\"target\":\"zombie#7\"}"), acks(app.conn), "повтор — тот же ack");
        send(hub, app.client, "control.chaos", "{\"requestId\":\"a2\",\"effect\":\"cake\"}");
        assertEquals(List.of("{\"requestId\":\"a2\",\"ok\":false,\"reason\":\"unknown_effect\",\"target\":\"zombie#7\"}"), acks(app.conn));
        send(hub, app.client, "control.chaos", "{\"requestId\":\"a3\",\"effect\":\"nemesis\"}");
        assertTrue(acks(app.conn).get(0).contains("\"reason\":\"rate_limited\""), "третья команда в ту же секунду (повтор a1 не считается)");
        s.clock.t += 500;
        send(hub, app.client, "control.chaos", "{\"requestId\":\"a3\",\"effect\":\"nemesis\"}");
        assertTrue(acks(app.conn).get(0).contains("\"ok\":true"), "через 0.5 с жетон восстановился");
        assertEquals(List.of("a1", "a2", "a3"), calls, "повтор a1 не исполнялся, отказ по частоте не кешируется");

        send(hub, app.client, "control.console", "{\"requestId\":\"x\",\"cmd\":\"op me\"}");
        assertEquals("unknown_type", app.conn.take().get(0).getAsJsonObject("d").get("code").getAsString());
        send(hub, app.client, "control.chaos", "{\"requestId\":\"\",\"effect\":\"nemesis\"}");
        assertEquals("bad_request", app.conn.take().get(0).getAsJsonObject("d").get("code").getAsString());
        send(hub, app.client, "control.director", "{\"requestId\":\"d1\",\"paused\":true}");
        assertTrue(acks(app.conn).get(0).contains("\"reason\":\"unsupported\""));

        // асинхронный ответ приходит новому соединению той же сессии; повтор во время исполнения не исполняет снова
        s.clock.t += 1000;
        send(hub, app.client, "control.chaos", "{\"requestId\":\"s1\",\"effect\":\"slow\"}");
        assertEquals(List.of(), acks(app.conn));
        hub.closed(app.client);
        app = connect(hub, "tok-app", "\"resume\":{\"sessionId\":\"" + sessionId + "\",\"lastSeq\":" + hub.flushedSeq() + "}");
        assertTrue(app.conn.take().get(0).getAsJsonObject("d").get("resumed").getAsBoolean());
        send(hub, app.client, "control.chaos", "{\"requestId\":\"s1\",\"effect\":\"slow\"}");
        pending.get().complete(ControlResult.ok("warden"));
        assertEquals(List.of("{\"requestId\":\"s1\",\"ok\":true,\"reason\":null,\"target\":\"warden\"}"), acks(app.conn));
        assertEquals(1, calls.stream().filter("s1"::equals).count());

        // исключение хоста и таймаут
        s.clock.t += 1000;
        send(hub, app.client, "control.chaos", "{\"requestId\":\"b1\",\"effect\":\"boom\"}");
        assertEquals(List.of("{\"requestId\":\"b1\",\"ok\":false,\"reason\":\"host_error\",\"error\":\"хост упал\"}"), acks(app.conn));
        send(hub, app.client, "control.chaos", "{\"requestId\":\"n1\",\"effect\":\"never\"}");
        s.clock.t += Protocol.CONTROL_TIMEOUT_MS + 1;
        send(hub, app.client, "ping", "{\"id\":1}");
        hub.sweep();
        assertEquals(List.of("{\"requestId\":\"n1\",\"ok\":false,\"reason\":\"timeout\"}"), acks(app.conn));
        assertEquals(1, hub.stats.timeouts);
    }

    @Test
    void malformedMessagesThenDropAndNewConnectionTakesOverSession() {
        BridgeHub hub = makeHub().hub;
        Conn a = connect(hub, "tok-app", "");
        String sessionId = a.conn.take().get(0).getAsJsonObject("d").get("sessionId").getAsString();
        for (int i = 0; i < Protocol.MAX_ERRORS; i++) hub.message(a.client, i % 2 == 1 ? "{" : "{\"v\":1,\"t\":\"nope\",\"d\":{}}");
        List<JsonObject> errs = a.conn.take();
        assertEquals(Protocol.MAX_ERRORS, errs.size());
        for (JsonObject m : errs) assertEquals("error", m.get("t").getAsString());
        assertNull(a.conn.code());
        hub.message(a.client, "{");
        assertEquals(Protocol.CLOSE_PROTOCOL, a.conn.code());

        Conn b = connect(hub, "tok-app", "");
        String sid = b.conn.take().get(0).getAsJsonObject("d").get("sessionId").getAsString();
        assertNotEquals(sessionId, sid);
        Conn c = connect(hub, "tok-app", "\"resume\":{\"sessionId\":\"" + sid + "\",\"lastSeq\":0}");
        assertEquals(Protocol.CLOSE_NORMAL, b.conn.code(), "старое соединение закрыто");
        assertTrue(c.conn.take().get(0).getAsJsonObject("d").get("resumed").getAsBoolean());
        assertEquals(1, hub.clientCount());
    }

    @Test
    void welcomeTickOnResumeIsFirstReplayedTickSoTickNeverDecreases() {
        BridgeHub hub = makeHub().hub;
        Conn a = connect(hub, "tok-app", "\"want\":[\"chaos\"]");
        String sid = a.conn.take().get(0).getAsJsonObject("d").get("sessionId").getAsString();
        step(hub, 1, t -> hub.publish("chaos.event", obj("n", t)));
        long lastSeq = hub.flushedSeq();
        hub.closed(a.client);
        for (int t = 2; t <= 30; t++) step(hub, t, x -> hub.publish("chaos.event", obj("n", x)));
        Conn b = connect(hub, "tok-app", "\"want\":[\"chaos\"],\"resume\":{\"sessionId\":\"" + sid + "\",\"lastSeq\":" + lastSeq + "}");
        long tick = -1;
        long seq = -1;
        for (JsonObject m : b.conn.take()) {
            assertTrue(m.get("tick").getAsLong() >= tick, "tick не убывает: " + m);
            assertTrue(m.get("seq").getAsLong() >= seq, "seq не убывает: " + m);
            tick = m.get("tick").getAsLong();
            seq = m.get("seq").getAsLong();
        }
        assertEquals(30, tick);
    }

    @Test
    void modeCleanByDefaultGatesWorldControlsSwitchIsBroadcastAndRemembered() {
        List<String> calls = new ArrayList<>();
        Map<String, ControlHandler> controls = new HashMap<>();
        controls.put("control.chaos", (d, role, sid) -> {
            calls.add("chaos:" + d.get("requestId").getAsString());
            return ControlResult.ok("zombie#1").now();
        });
        controls.put("control.director", (d, role, sid) -> {
            calls.add("director:" + d.get("requestId").getAsString());
            return ControlResult.ok(null).now();
        });
        List<String> changes = new ArrayList<>();
        Setup s = makeHub(controls, BridgeHub.Limits.defaults());
        BridgeHub hub = s.hub;
        hub.onMode((m, src) -> changes.add(m + "/" + src));
        assertEquals("clean", hub.mode(), "по умолчанию clean");

        Conn ov = connect(hub, "tok-overlay", "");
        JsonObject w = ov.conn.take().get(0);
        assertEquals("welcome", w.get("t").getAsString());
        assertEquals("clean", w.getAsJsonObject("d").get("mode").getAsString());
        assertTrue(w.getAsJsonObject("d").getAsJsonArray("channels").contains(new com.google.gson.JsonPrimitive("mode")), "оверлей читает канал mode");
        // консоль владельца: operator — то же, что app, и ещё смена режима
        Conn app = connect(hub, "tok-operator", "");
        assertEquals("clean", app.conn.take().get(0).getAsJsonObject("d").get("mode").getAsString());
        // токен сайта (app) управляет шоу, но режим не трогает
        Conn site = connect(hub, "tok-app", "");
        site.conn.take();
        send(hub, site.client, "control.mode", "{\"requestId\":\"s1\",\"mode\":\"show\"}");
        assertEquals(List.of("{\"requestId\":\"s1\",\"ok\":false,\"reason\":\"forbidden\"}"), acks(site.conn));
        assertEquals("clean", hub.mode());

        // clean: до обработчиков не доходит ничего, повтор requestId — тот же ack
        send(hub, app.client, "control.chaos", "{\"requestId\":\"c1\",\"effect\":\"nemesis\"}");
        send(hub, app.client, "control.director", "{\"requestId\":\"d1\",\"intents\":[]}");
        send(hub, app.client, "control.chaos", "{\"requestId\":\"c1\",\"effect\":\"nemesis\"}");
        assertEquals(List.of(
                "{\"requestId\":\"c1\",\"ok\":false,\"reason\":\"clean_mode\"}",
                "{\"requestId\":\"d1\",\"ok\":false,\"reason\":\"clean_mode\"}",
                "{\"requestId\":\"c1\",\"ok\":false,\"reason\":\"clean_mode\"}"), acks(app.conn));
        assertEquals(List.of(), calls);
        assertEquals(2, hub.stats.cleanRefused);
        assertEquals(1, hub.stats.duplicates);

        // переключать может только operator; неизвестный режим — bad_mode
        send(hub, ov.client, "control.mode", "{\"requestId\":\"o1\",\"mode\":\"show\"}");
        assertEquals(List.of("{\"requestId\":\"o1\",\"ok\":false,\"reason\":\"forbidden\"}"), acks(ov.conn));
        send(hub, app.client, "control.mode", "{\"requestId\":\"m0\",\"mode\":\"party\"}");
        assertEquals(List.of("{\"requestId\":\"m0\",\"ok\":false,\"reason\":\"bad_mode\"}"), acks(app.conn));
        assertEquals("clean", hub.mode());
        assertEquals(List.of(), changes);

        // в show: ack с состоянием, слушатель, mode.state всем с каналом mode
        s.clock.t += 1500;
        send(hub, app.client, "control.mode", "{\"requestId\":\"m1\",\"mode\":\"show\"}");
        JsonObject ack = JsonParser.parseString(acks(app.conn).get(0)).getAsJsonObject();
        assertTrue(ack.get("ok").getAsBoolean());
        JsonObject data = ack.getAsJsonObject("data");
        assertEquals("show", data.get("mode").getAsString());
        assertEquals("SHOW MODE", data.get("label").getAsString());
        assertEquals("control", data.get("source").getAsString());
        assertEquals(s.clock.t, data.get("since").getAsLong());
        assertTrue(data.get("changed").getAsBoolean());
        assertEquals(List.of("show/control"), changes);
        hub.flush();
        List<JsonObject> seen = ov.conn.take().stream().filter(m -> !m.get("t").getAsString().startsWith("world.")).toList();
        assertEquals(1, seen.size(), seen.toString());
        assertEquals("mode.state", seen.get(0).get("t").getAsString());
        assertEquals("show", seen.get(0).getAsJsonObject("d").get("mode").getAsString());
        assertEquals("SHOW MODE", seen.get(0).getAsJsonObject("d").get("label").getAsString());
        app.conn.take();

        // тот же режим — ok, changed: false, без публикации и слушателя
        send(hub, app.client, "control.mode", "{\"requestId\":\"m2\",\"mode\":\"show\"}");
        assertFalse(JsonParser.parseString(acks(app.conn).get(0)).getAsJsonObject().getAsJsonObject("data").get("changed").getAsBoolean());
        hub.flush();
        assertEquals(List.of(), ov.conn.take().stream().filter(m -> !m.get("t").getAsString().startsWith("world.")).toList());
        assertEquals(List.of("show/control"), changes);

        // show: команды доходят до обработчиков; запомненный отказ c1 не исполняется повторно
        send(hub, app.client, "control.chaos", "{\"requestId\":\"c2\",\"effect\":\"nemesis\"}");
        send(hub, app.client, "control.chaos", "{\"requestId\":\"c1\",\"effect\":\"nemesis\"}");
        assertEquals(List.of(
                "{\"requestId\":\"c2\",\"ok\":true,\"reason\":null,\"target\":\"zombie#1\"}",
                "{\"requestId\":\"c1\",\"ok\":false,\"reason\":\"clean_mode\"}"), acks(app.conn));
        assertEquals(List.of("chaos:c2"), calls);

        // обратно в clean командой сервера: слушатель зовётся (плагин убирает воздействия), команды снова отклоняются
        ControlResult r = hub.setMode("clean", "command");
        assertTrue(r.ok());
        assertEquals(List.of("show/control", "clean/command"), changes);
        send(hub, app.client, "control.director", "{\"requestId\":\"d2\",\"intents\":[]}");
        assertEquals(List.of("{\"requestId\":\"d2\",\"ok\":false,\"reason\":\"clean_mode\"}"), acks(app.conn));
        assertEquals(List.of("chaos:c2"), calls);
        JsonObject sum = hub.summary();
        assertEquals("clean", sum.get("mode").getAsString());
        assertEquals(3, sum.get("cleanRefused").getAsLong());
        assertEquals(2, sum.get("modeChanges").getAsLong());

        // ошибка уборки не отменяет смену режима и видна в ack
        hub.onMode((m, src) -> {
            throw new IllegalStateException("мир занят");
        });
        send(hub, app.client, "control.mode", "{\"requestId\":\"m3\",\"mode\":\"show\"}");
        JsonObject a3 = JsonParser.parseString(acks(app.conn).get(0)).getAsJsonObject();
        assertTrue(a3.get("ok").getAsBoolean());
        assertEquals("мир занят", a3.get("error").getAsString());
        assertEquals("show", hub.mode());
        assertThrows(IllegalArgumentException.class, () -> hub.initMode("party", "config"));
    }

    static List<String> acks(FakeConn conn) {
        List<String> out = new ArrayList<>();
        for (JsonObject m : conn.take()) if (m.get("t").getAsString().equals("control.ack")) out.add(m.getAsJsonObject("d").toString());
        return out;
    }

    static JsonObject obj(Object... kv) {
        JsonObject o = new JsonObject();
        for (int i = 0; i < kv.length; i += 2) {
            Object v = kv[i + 1];
            if (v instanceof Number n) o.add((String) kv[i], Json.num(n.doubleValue()));
            else if (v instanceof JsonArray arr) o.add((String) kv[i], arr);
            else o.addProperty((String) kv[i], String.valueOf(v));
        }
        return o;
    }
}
