import { test } from "node:test";
import assert from "node:assert/strict";
import { BridgeHub } from "../src/hub.js";
import { PROTO, CLOSE, decode, unpack, utf8Length, WorldState, LIMITS } from "../src/protocol.js";

const TOKENS = { "tok-app": "app", "tok-operator": "operator", "tok-overlay": "overlay", "tok-tool": "tool" };
const verify = (tok) => (TOKENS[tok] ? { ok: true, role: TOKENS[tok] } : { ok: false, reason: "bad_signature" });

function makeHub(opts = {}) {
  let t = 1_000_000;
  const clock = { now: () => t, advance: (ms) => (t += ms) };
  const hub = new BridgeHub({ verify, now: clock.now, epoch: "e1", ...opts });
  return { hub, clock };
}

class FakeConn {
  constructor() {
    this.frames = [];
    this.closedWith = null;
    this.bufferedAmount = 0;
  }
  send(text) {
    if (this.closedWith) return false;
    this.frames.push(text);
    return true;
  }
  close(code, reason) {
    this.closedWith ??= { code, reason };
  }
  /** Все сообщения из пришедших кадров (батчи развёрнуты), кадры очищаются. */
  take() {
    const out = this.frames.flatMap((f) => unpack(decode(f)));
    this.frames = [];
    return out;
  }
}

function connect(hub, token, d = {}) {
  const conn = new FakeConn();
  const client = hub.open(conn);
  hub.message(client, JSON.stringify({ v: 1, t: "hello", d: { proto: PROTO, token, ...d } }));
  return { conn, client };
}

const send = (hub, client, t, d) => hub.message(client, JSON.stringify({ v: 1, t, d }));

/** Мир на тик: n мобов, двигаются по тику. */
const worldAt = (tick, n = 5) => Array.from({ length: n }, (_, i) => ({ id: i + 1, type: "zombie", x: i + tick * 0.1, y: 64, z: -i, yaw: tick % 360, hp: 20, maxHp: 20, flags: 0 }));

function step(hub, tick, extra) {
  hub.tick = tick;
  hub.world(worldAt(tick));
  extra?.(tick);
  hub.flush();
}

test("hello: токен, роль, протокол; отказы закрывают соединение кодом и ничего не отправляют", () => {
  const { hub, clock } = makeHub();
  const bad = connect(hub, "tok-bad");
  assert.equal(bad.conn.closedWith.code, CLOSE.unauthorized);
  assert.equal(bad.conn.frames.length, 0);
  assert.equal(connect(hub, "tok-overlay", { role: "app" }).conn.closedWith.reason, "role_mismatch");
  assert.equal(connect(hub, "tok-app", { proto: "mc-bridge/2" }).conn.closedWith.code, CLOSE.protocol);
  const notHello = new FakeConn();
  const c1 = hub.open(notHello);
  send(hub, c1, "ping", { id: 1 });
  assert.equal(notHello.closedWith.code, CLOSE.protocol);
  const junk = new FakeConn();
  hub.message(hub.open(junk), "{oops");
  assert.equal(junk.closedWith.code, CLOSE.protocol);

  const ok = connect(hub, "tok-overlay", { role: "overlay", want: ["world", "chaos", "telemetry"] });
  const [welcome] = ok.conn.take();
  assert.equal(welcome.t, "welcome");
  assert.deepEqual(welcome.d.channels, ["world", "chaos"], "telemetry оверлею не положена");
  assert.equal(welcome.d.resumed, false);
  assert.equal(welcome.d.tickRate, 20);
  assert.equal(welcome.d.keyframeEvery, 100);
  assert.match(welcome.d.sessionId, /^e1-\d+$/);
  assert.equal(hub.stats.rejected, 5);

  // таймауты: hello не пришёл за 5 с; клиент молчит 15 с (ping продлевает)
  const silent = new FakeConn();
  hub.open(silent);
  clock.advance(LIMITS.helloTimeoutMs + 1);
  hub.sweep();
  assert.equal(silent.closedWith.code, CLOSE.timeout);
  clock.advance(LIMITS.timeoutMs - LIMITS.helloTimeoutMs - 100);
  send(hub, ok.client, "ping", { id: 7, ts: 5 });
  assert.deepEqual(ok.conn.take()[0].d.id, 7);
  clock.advance(LIMITS.timeoutMs - 1);
  hub.sweep();
  assert.equal(ok.conn.closedWith, null);
  clock.advance(2);
  hub.sweep();
  assert.equal(ok.conn.closedWith.code, CLOSE.timeout);
  assert.equal(hub.clients.size, 0);
});

test("тик: keyframe при входе, затем delta; один кадр на клиента за тик; каналы фильтруются; seq не убывает", () => {
  const { hub } = makeHub();
  const ov = connect(hub, "tok-overlay");
  const tool = connect(hub, "tok-tool", { want: ["telemetry"] });
  ov.conn.take();
  tool.conn.take();
  const state = new WorldState();
  let lastSeq = 0;
  for (let tick = 1; tick <= 250; tick++) {
    step(hub, tick, (t) => {
      if (t % 7 === 0) hub.publish("chaos.event", { id: `c${t}`, status: "done" });
      if (t % 20 === 0) hub.publish("telemetry.server", { tps: 20 });
    });
    assert.equal(ov.conn.frames.length, 1, `тик ${tick}: один кадр`);
    for (const m of ov.conn.take()) {
      assert.ok(m.seq >= lastSeq, "seq не убывает");
      lastSeq = m.seq;
      assert.ok(["world.keyframe", "world.delta", "chaos.event"].includes(m.t), m.t);
      if (m.t === "world.keyframe") state.applyKeyframe(m.d, m.tick);
      if (m.t === "world.delta") state.applyDelta(m.d, m.tick);
    }
    assert.deepEqual(state.list(), hub.world_.list(), `тик ${tick}`);
    const tm = tool.conn.take();
    assert.ok(tm.every((m) => m.t === "telemetry.server"));
  }
  // keyframe: при входе и каждые 100 тиков
  assert.equal(state.keyframes, 3);
  assert.ok(state.deltas >= 240);
});

test("batch режется по пределу кадра, порядок и полнота сохраняются", () => {
  const { hub } = makeHub();
  const app = connect(hub, "tok-app", { want: ["chaos"] });
  app.conn.take();
  hub.tick = 1;
  for (let i = 0; i < 300; i++) hub.publish("chaos.event", { id: i, text: "ж".repeat(500) });
  hub.flush();
  assert.ok(app.conn.frames.length >= 4, `кадров ${app.conn.frames.length}`);
  for (const f of app.conn.frames) assert.ok(utf8Length(f) <= LIMITS.maxFrameBytes);
  const ids = app.conn.take().map((m) => m.d.id);
  assert.deepEqual(ids, Array.from({ length: 300 }, (_, i) => i));
  assert.throws(() => hub.publish("chaos.event", { text: "x".repeat(70000) }), (e) => e.code === "too_big");
  assert.throws(() => hub.publish("control.ack", {}), (e) => e.code === "bad_type");
  assert.throws(() => hub.publish("welcome", {}), (e) => e.code === "bad_type");
});

/** Принять сообщения клиентом: мир и номера событий хаоса. */
function absorb(conn, state, chaos) {
  for (const m of conn.take()) {
    if (m.t === "world.keyframe") state.applyKeyframe(m.d, m.tick);
    else if (m.t === "world.delta") state.applyDelta(m.d, m.tick);
    else if (m.t === "chaos.event") chaos.push(m.d.n);
    else if (m.t === "welcome") state.welcome = m.d;
  }
}

test("resume: пропущенное за разрыв досылается без пропусков и повторов, keyframe не нужен", () => {
  const { hub } = makeHub();
  const state = new WorldState();
  const chaos = [];
  let a = connect(hub, "tok-app");
  absorb(a.conn, state, chaos);
  const sessionId = state.welcome.sessionId;
  const pub = (t) => hub.publish("chaos.event", { n: t });
  for (let t = 1; t <= 10; t++) {
    step(hub, t, pub);
    absorb(a.conn, state, chaos);
  }
  const lastSeq = hub.flushedSeq;
  hub.closed(a.client);
  for (let t = 11; t <= 20; t++) step(hub, t, pub);
  // переподключение посреди тика 21: часть его сообщений уже опубликована, но ещё не отправлена
  hub.tick = 21;
  hub.world(worldAt(21));
  pub(21);
  const kfBefore = hub.stats.keyframes;
  a = connect(hub, "tok-app", { resume: { sessionId, lastSeq } });
  absorb(a.conn, state, chaos);
  assert.equal(state.welcome.resumed, true);
  assert.equal(state.welcome.sessionId, sessionId);
  assert.deepEqual(state.welcome.missed, []);
  hub.flush();
  absorb(a.conn, state, chaos);
  assert.equal(hub.stats.keyframes, kfBefore, "keyframe не понадобился");
  assert.deepEqual(chaos, Array.from({ length: 21 }, (_, i) => i + 1));
  assert.deepEqual(state.list(), hub.world_.list());
  assert.equal(hub.stats.replayed, 20, "10 событий хаоса и 10 delta за время разрыва");
});

test("resume за пределами окна: потерянные каналы названы, мир — через keyframe; чужая сессия — новая", () => {
  const { hub } = makeHub({ limits: { resumeWindow: 16 } });
  const state = new WorldState();
  const chaos = [];
  let a = connect(hub, "tok-app");
  absorb(a.conn, state, chaos);
  const sessionId = state.welcome.sessionId;
  for (let t = 1; t <= 3; t++) {
    step(hub, t, (x) => hub.publish("chaos.event", { n: x }));
    absorb(a.conn, state, chaos);
  }
  const lastSeq = hub.flushedSeq;
  hub.closed(a.client);
  for (let t = 4; t <= 40; t++) step(hub, t, (x) => hub.publish("chaos.event", { n: x }));
  a = connect(hub, "tok-app", { resume: { sessionId, lastSeq } });
  absorb(a.conn, state, chaos);
  assert.equal(state.welcome.resumed, true);
  assert.deepEqual(state.welcome.missed, ["chaos"]);
  step(hub, 41);
  absorb(a.conn, state, chaos);
  assert.deepEqual(state.list(), hub.world_.list(), "мир сошёлся по keyframe");
  assert.deepEqual(chaos, [1, 2, 3], "вне окна события не досылаются");

  for (const resume of [{ sessionId: "e0-1", lastSeq: 0 }, { sessionId, lastSeq: hub.flushedSeq + 5 }, { sessionId: 42, lastSeq: 1 }]) {
    const b = connect(hub, "tok-app", { resume });
    const [w] = b.conn.take();
    assert.equal(w.d.resumed, false, JSON.stringify(resume));
    assert.notEqual(w.d.sessionId, sessionId);
  }
  // сессию нельзя продолжить токеном другой роли
  const c = connect(hub, "tok-overlay", { resume: { sessionId, lastSeq: hub.flushedSeq } });
  assert.equal(c.conn.take()[0].d.resumed, false);
});

test("backpressure: при переполненном буфере delta пропускаются, затем keyframe; resume после пропуска — тоже keyframe", () => {
  const { hub } = makeHub();
  const state = new WorldState();
  const chaos = [];
  let a = connect(hub, "tok-overlay");
  absorb(a.conn, state, chaos);
  const sessionId = state.welcome.sessionId;
  step(hub, 1);
  absorb(a.conn, state, chaos);
  a.conn.bufferedAmount = LIMITS.backpressureBytes + 1;
  for (let t = 2; t <= 5; t++) {
    step(hub, t, (x) => hub.publish("chaos.event", { n: x }));
    const got = a.conn.take();
    assert.ok(got.every((m) => m.t === "chaos.event"), "события хаоса идут, delta нет");
    for (const m of got) chaos.push(m.d.n);
  }
  assert.equal(hub.stats.skippedDeltas, 4);
  a.conn.bufferedAmount = 0;
  step(hub, 6);
  const msgs = a.conn.take();
  assert.deepEqual(msgs.map((m) => m.t), ["world.keyframe"]);
  state.applyKeyframe(msgs[0].d);
  assert.deepEqual(state.list(), hub.world_.list());
  assert.deepEqual(chaos, [2, 3, 4, 5]);

  // снова затор, и соединение рвётся: resume досылает события, а мир приходит keyframe-ом
  a.conn.bufferedAmount = LIMITS.backpressureBytes + 1;
  step(hub, 7);
  const lastSeq = hub.flushedSeq;
  hub.closed(a.client);
  step(hub, 8, (x) => hub.publish("chaos.event", { n: x }));
  a = connect(hub, "tok-overlay", { resume: { sessionId, lastSeq } });
  const replay = a.conn.take();
  assert.equal(replay[0].d.resumed, true);
  assert.deepEqual(replay.slice(1).map((m) => m.t), ["chaos.event"], "delta не досылаются: мир в затор отстал");
  step(hub, 9);
  absorb(a.conn, state, chaos);
  assert.deepEqual(state.list(), hub.world_.list());
});

test("control: права ролей, частота, повтор requestId, асинхронный ответ, таймаут, ack новому соединению", async () => {
  const calls = [];
  let pendingResolve = null;
  const { hub, clock } = makeHub({
    controls: {
      "control.chaos": (d) => {
        calls.push(d.requestId);
        if (d.effect === "slow") return new Promise((r) => (pendingResolve = r));
        if (d.effect === "never") return new Promise(() => {});
        if (d.effect === "boom") throw new Error("хост упал");
        return { ok: d.effect === "nemesis", reason: d.effect === "nemesis" ? null : "unknown_effect", target: "zombie#7", secret: "не уходит клиенту" };
      },
    },
  });
  hub.initMode("show", "test"); // команды, меняющие мир, исполняются только в show
  const acks = (conn) => conn.take().filter((m) => m.t === "control.ack").map((m) => m.d);
  const ov = connect(hub, "tok-overlay");
  ov.conn.take();
  send(hub, ov.client, "control.chaos", { requestId: "o1", effect: "nemesis" });
  assert.deepEqual(acks(ov.conn), [{ requestId: "o1", ok: false, reason: "forbidden" }]);
  const tool = connect(hub, "tok-tool");
  tool.conn.take();
  send(hub, tool.client, "control.chaos", { requestId: "t1", effect: "nemesis" });
  assert.equal(acks(tool.conn)[0].reason, "forbidden");
  assert.deepEqual(calls, []);

  let app = connect(hub, "tok-app");
  const sessionId = app.conn.take()[0].d.sessionId;
  send(hub, app.client, "control.chaos", { requestId: "a1", effect: "nemesis" });
  assert.deepEqual(acks(app.conn), [{ requestId: "a1", ok: true, reason: null, target: "zombie#7" }]);
  send(hub, app.client, "control.chaos", { requestId: "a1", effect: "nemesis" });
  assert.deepEqual(acks(app.conn), [{ requestId: "a1", ok: true, reason: null, target: "zombie#7" }], "повтор — тот же ack");
  send(hub, app.client, "control.chaos", { requestId: "a2", effect: "cake" });
  assert.deepEqual(acks(app.conn), [{ requestId: "a2", ok: false, reason: "unknown_effect", target: "zombie#7" }]);
  send(hub, app.client, "control.chaos", { requestId: "a3", effect: "nemesis" });
  assert.equal(acks(app.conn)[0].reason, "rate_limited", "третья команда в ту же секунду (повтор a1 не считается)");
  clock.advance(500);
  send(hub, app.client, "control.chaos", { requestId: "a3", effect: "nemesis" });
  assert.equal(acks(app.conn)[0].ok, true, "через 0.5 с жетон восстановился");
  assert.deepEqual(calls, ["a1", "a2", "a3"], "повтор a1 не исполнялся, отказ по частоте не кешируется");

  send(hub, app.client, "control.console", { requestId: "x", cmd: "op me" });
  assert.equal(app.conn.take()[0].d.code, "unknown_type");
  send(hub, app.client, "control.chaos", { requestId: "", effect: "nemesis" });
  assert.equal(app.conn.take()[0].d.code, "bad_request");
  send(hub, app.client, "control.director", { requestId: "d1", paused: true });
  assert.equal(acks(app.conn)[0].reason, "unsupported");

  // асинхронный ответ приходит новому соединению той же сессии; повтор во время исполнения не исполняет снова
  clock.advance(1000);
  send(hub, app.client, "control.chaos", { requestId: "s1", effect: "slow" });
  assert.deepEqual(acks(app.conn), []);
  hub.closed(app.client);
  app = connect(hub, "tok-app", { resume: { sessionId, lastSeq: hub.flushedSeq } });
  assert.equal(app.conn.take()[0].d.resumed, true);
  send(hub, app.client, "control.chaos", { requestId: "s1", effect: "slow" });
  pendingResolve({ ok: true, target: "warden" });
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(acks(app.conn), [{ requestId: "s1", ok: true, reason: null, target: "warden" }]);
  assert.equal(calls.filter((c) => c === "s1").length, 1);

  // исключение хоста и таймаут
  clock.advance(1000);
  send(hub, app.client, "control.chaos", { requestId: "b1", effect: "boom" });
  assert.deepEqual(acks(app.conn), [{ requestId: "b1", ok: false, reason: "host_error", error: "хост упал" }]);
  send(hub, app.client, "control.chaos", { requestId: "n1", effect: "never" });
  clock.advance(LIMITS.controlTimeoutMs + 1);
  send(hub, app.client, "ping", { id: 1 });
  hub.sweep();
  assert.deepEqual(acks(app.conn), [{ requestId: "n1", ok: false, reason: "timeout" }]);
  assert.equal(hub.stats.timeouts, 1);
});

test("испорченные сообщения: ответ error, после 10 — разрыв; новое соединение забирает сессию у старого", () => {
  const { hub } = makeHub();
  const a = connect(hub, "tok-app");
  const sessionId = a.conn.take()[0].d.sessionId;
  for (let i = 0; i < LIMITS.maxErrors; i++) hub.message(a.client, i % 2 ? "{" : JSON.stringify({ v: 1, t: "nope", d: {} }));
  const errs = a.conn.take();
  assert.equal(errs.length, LIMITS.maxErrors);
  assert.ok(errs.every((m) => m.t === "error"));
  assert.equal(a.conn.closedWith, null);
  hub.message(a.client, "{");
  assert.equal(a.conn.closedWith.code, CLOSE.protocol);

  const b = connect(hub, "tok-app");
  const sid = b.conn.take()[0].d.sessionId;
  assert.notEqual(sid, sessionId);
  const c = connect(hub, "tok-app", { resume: { sessionId: sid, lastSeq: 0 } });
  assert.equal(b.conn.closedWith.code, CLOSE.normal, "старое соединение закрыто");
  assert.equal(c.conn.take()[0].d.resumed, true);
  assert.equal(hub.clients.size, 1);
});

test("режим: clean по умолчанию отсекает команды мира до обработчиков; смена — только operator, рассылка mode.state", () => {
  const calls = [];
  const { hub, clock } = makeHub({
    controls: {
      "control.chaos": (d) => (calls.push(`chaos:${d.requestId}`), { ok: true, target: "zombie#1" }),
      "control.director": (d) => (calls.push(`director:${d.requestId}`), { ok: true }),
    },
  });
  const changes = [];
  hub.onMode((m, src) => changes.push(`${m}/${src}`));
  const acks = (conn) => conn.take().filter((m) => m.t === "control.ack").map((m) => m.d);
  const notWorld = (conn) => conn.take().filter((m) => !m.t.startsWith("world."));
  assert.equal(hub.mode, "clean");
  const ov = connect(hub, "tok-overlay");
  const w = ov.conn.take()[0];
  assert.equal(w.t, "welcome");
  assert.equal(w.d.mode, "clean");
  assert.ok(w.d.channels.includes("mode"), "оверлей читает канал mode");
  // консоль владельца: operator — app и ещё смена режима
  const app = connect(hub, "tok-operator");
  assert.equal(app.conn.take()[0].d.mode, "clean");
  // токен сайта (app) управляет шоу, но режим не трогает
  const site = connect(hub, "tok-app");
  assert.ok(site.conn.take()[0].d.channels.includes("control"));
  send(hub, site.client, "control.mode", { requestId: "s1", mode: "show" });
  assert.deepEqual(acks(site.conn), [{ requestId: "s1", ok: false, reason: "forbidden" }]);
  assert.equal(hub.mode, "clean");

  send(hub, app.client, "control.chaos", { requestId: "c1", effect: "nemesis" });
  send(hub, app.client, "control.director", { requestId: "d1", intents: [] });
  send(hub, app.client, "control.chaos", { requestId: "c1", effect: "nemesis" });
  assert.deepEqual(acks(app.conn), [
    { requestId: "c1", ok: false, reason: "clean_mode" },
    { requestId: "d1", ok: false, reason: "clean_mode" },
    { requestId: "c1", ok: false, reason: "clean_mode" },
  ]);
  assert.deepEqual(calls, []);
  assert.equal(hub.stats.cleanRefused, 2);
  assert.equal(hub.stats.duplicates, 1);

  send(hub, ov.client, "control.mode", { requestId: "o1", mode: "show" });
  assert.deepEqual(acks(ov.conn), [{ requestId: "o1", ok: false, reason: "forbidden" }]);
  send(hub, app.client, "control.mode", { requestId: "m0", mode: "party" });
  assert.deepEqual(acks(app.conn), [{ requestId: "m0", ok: false, reason: "bad_mode" }]);
  assert.equal(hub.mode, "clean");
  assert.deepEqual(changes, []);

  clock.advance(1500);
  send(hub, app.client, "control.mode", { requestId: "m1", mode: "show" });
  const [a1] = acks(app.conn);
  assert.equal(a1.ok, true);
  assert.deepEqual(a1.data, { mode: "show", label: "SHOW MODE", since: clock.now(), source: "control", changed: true });
  assert.deepEqual(changes, ["show/control"]);
  hub.flush();
  const seen = notWorld(ov.conn);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].t, "mode.state");
  assert.deepEqual(seen[0].d, { mode: "show", label: "SHOW MODE", since: clock.now(), source: "control" });
  app.conn.take();

  send(hub, app.client, "control.mode", { requestId: "m2", mode: "show" });
  assert.equal(acks(app.conn)[0].data.changed, false);
  hub.flush();
  assert.deepEqual(notWorld(ov.conn), []);
  assert.deepEqual(changes, ["show/control"]);

  send(hub, app.client, "control.chaos", { requestId: "c2", effect: "nemesis" });
  send(hub, app.client, "control.chaos", { requestId: "c1", effect: "nemesis" });
  assert.deepEqual(acks(app.conn), [
    { requestId: "c2", ok: true, reason: null, target: "zombie#1" },
    { requestId: "c1", ok: false, reason: "clean_mode" },
  ]);
  assert.deepEqual(calls, ["chaos:c2"]);

  assert.equal(hub.setMode("clean", "command").ok, true);
  assert.deepEqual(changes, ["show/control", "clean/command"]);
  send(hub, app.client, "control.director", { requestId: "d2", intents: [] });
  assert.deepEqual(acks(app.conn), [{ requestId: "d2", ok: false, reason: "clean_mode" }]);
  const sum = hub.summary();
  assert.equal(sum.mode, "clean");
  assert.equal(sum.cleanRefused, 3);
  assert.equal(sum.modeChanges, 2);

  hub.onMode(() => {
    throw new Error("мир занят");
  });
  send(hub, app.client, "control.mode", { requestId: "m3", mode: "show" });
  const [a3] = acks(app.conn);
  assert.equal(a3.ok, true);
  assert.equal(a3.error, "мир занят");
  assert.equal(hub.mode, "show");
  assert.throws(() => hub.initMode("party"), /clean или show/);
});

test("прокси режима: control.mode с обработчиком уходит наверх, свой режим хаб берёт из mode.state сверху", async () => {
  const sent = [];
  let release;
  const { hub } = makeHub({
    controls: {
      "control.mode": (d) => {
        sent.push(d.mode);
        return new Promise((r) => (release = r));
      },
      "control.chaos": () => ({ ok: true }),
    },
  });
  const acks = (conn) => conn.take().filter((m) => m.t === "control.ack").map((m) => m.d);
  const app = connect(hub, "tok-operator");
  app.conn.take();
  send(hub, app.client, "control.mode", { requestId: "p1", mode: "show" });
  assert.deepEqual(sent, ["show"], "команда ушла обработчику, а не в setMode");
  assert.equal(hub.mode, "clean", "до ответа сверху режим не меняется");
  assert.deepEqual(acks(app.conn), []);
  send(hub, app.client, "control.mode", { requestId: "p1", mode: "show" });
  assert.deepEqual(sent, ["show"], "повтор requestId не уходит наверх второй раз");
  // сверху пришёл mode.state — сервис зеркалит его в свой хаб
  hub.setMode("show", "upstream");
  release({ ok: true, data: { mode: "show", label: "SHOW MODE", changed: true } });
  await new Promise((r) => setImmediate(r));
  const [a] = acks(app.conn);
  assert.equal(a.requestId, "p1");
  assert.equal(a.ok, true);
  assert.equal(a.data.mode, "show");
  assert.equal(hub.mode, "show");
  assert.equal(hub.modeState().source, "upstream");
  // в show команды мира проходят к обработчикам; режим по-прежнему гейтит их локально
  send(hub, app.client, "control.chaos", { requestId: "c1", effect: "taunt" });
  assert.equal(acks(app.conn)[0].ok, true);
  hub.setMode("clean", "upstream");
  send(hub, app.client, "control.chaos", { requestId: "c2", effect: "taunt" });
  assert.deepEqual(acks(app.conn), [{ requestId: "c2", ok: false, reason: "clean_mode" }]);
});

test("отзыв токена: соединения с этим jti закрываются (unauthorized, revoked), остальные живут; resume — заново через hello", () => {
  const revokedIds = new Set();
  const byToken = {
    "tok-obs-a": { ok: true, role: "overlay", jti: "obs-a-000001" },
    "tok-obs-b": { ok: true, role: "overlay", jti: "obs-b-000002" },
    "tok-app": { ok: true, role: "app", jti: null },
  };
  const v = (tok) => {
    const r = byToken[tok];
    if (!r) return { ok: false, reason: "bad_signature" };
    return r.jti && revokedIds.has(r.jti) ? { ok: false, reason: "revoked" } : r;
  };
  const { hub } = makeHub({ verify: v });
  const a1 = connect(hub, "tok-obs-a");
  const a2 = connect(hub, "tok-obs-a");
  const b = connect(hub, "tok-obs-b");
  const app = connect(hub, "tok-app");
  const [welcomeA] = a1.conn.take();
  assert.equal(a1.client.jti, "obs-a-000001");
  assert.equal(app.client.jti, null);

  revokedIds.add("obs-a-000001");
  assert.equal(hub.revoke(["obs-a-000001", "never-used-0003"]), 2);
  assert.deepEqual(a1.conn.closedWith, { code: CLOSE.unauthorized, reason: "revoked" });
  assert.deepEqual(a2.conn.closedWith, { code: CLOSE.unauthorized, reason: "revoked" });
  assert.equal(b.conn.closedWith, null);
  assert.equal(app.conn.closedWith, null);
  assert.equal(hub.clients.size, 2);
  assert.equal(hub.stats.revoked, 2);

  // переподключиться и продолжить сессию с отозванным токеном нельзя: hello проверяет его заново
  const again = connect(hub, "tok-obs-a", { resume: { sessionId: welcomeA.d.sessionId, lastSeq: 0 } });
  assert.deepEqual(again.conn.closedWith, { code: CLOSE.unauthorized, reason: "revoked" });
  assert.equal(again.conn.frames.length, 0);
  // повторный отзыв того же jti — уже нечего закрывать
  assert.equal(hub.revoke(["obs-a-000001"]), 0);
});
