import { test } from "node:test";
import assert from "node:assert/strict";
import { startBridgeServer, issueToken } from "../src/server.js";
import { BridgeClient } from "../src/client.js";
import { LIMITS, CLOSE } from "../src/protocol.js";

const SECRET = "client-test-secret-0123456789-abcdefgh";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 5000, what = "условие") => {
  const t0 = Date.now();
  while (!fn()) {
    if (Date.now() - t0 > ms) throw new Error(`не дождались: ${what}`);
    await sleep(5);
  }
};
const token = (role) => issueToken(SECRET, { role, exp: Math.floor(Date.now() / 1000) + 3600 });
const worldAt = (tick) => Array.from({ length: 8 }, (_, i) => ({ id: i + 1, type: i === 0 ? "player" : "zombie", x: i + Math.sin(tick / 10), y: 64, z: i - Math.cos(tick / 10), yaw: (tick * 3) % 360, hp: 20 - (tick % 5), maxHp: 20, flags: tick % 3 }));

/** Тик сервера: мир, событие хаоса с номером, отправка, таймауты. */
function serverTick(srv, n) {
  srv.hub.tick = n;
  srv.hub.world(worldAt(n));
  srv.hub.publish("chaos.event", { n });
  srv.hub.flush();
  srv.hub.sweep();
}

test("клиент через настоящий сокет: мир сходится, разрыв → переподключение с resume без пропусков, ack после разрыва", async () => {
  let release = null;
  const executed = [];
  const srv = await startBridgeServer({
    secret: SECRET,
    mode: "show",
    controls: {
      "control.chaos": (d) => {
        executed.push(d.requestId);
        if (d.effect === "slow") return new Promise((r) => (release = r));
        return { ok: true, target: `${d.effect}#1` };
      },
    },
  });
  const chaos = [];
  const states = [];
  const client = new BridgeClient({
    url: srv.url,
    token: token("app"),
    role: "app",
    onMessage: (m) => m.t === "chaos.event" && chaos.push(m.d.n),
    onState: (s) => states.push(s),
  });
  let n = 0;
  try {
    client.start();
    await until(() => client.state === "open", 3000, "welcome");
    for (let i = 0; i < 30; i++) {
      serverTick(srv, ++n);
      await sleep(2);
    }
    await until(() => chaos.length === 30, 3000, "30 событий");
    assert.deepEqual(client.world.list(), srv.hub.world_.list());
    const ack = await client.control("control.chaos", { effect: "nemesis" });
    assert.deepEqual({ ok: ack.ok, target: ack.target }, { ok: true, target: "nemesis#1" });

    // медленная команда, и посреди исполнения сервер рвёт соединение (как при сбое сети)
    const slow = client.control("control.chaos", { effect: "slow" });
    await until(() => executed.length === 2, 2000, "исполнение slow");
    for (const c of srv.ws.connections) c.socket.destroy();
    await until(() => client.state === "reconnecting", 2000, "разрыв замечен");
    for (let i = 0; i < 10; i++) serverTick(srv, ++n); // мир живёт, пока клиента нет
    await until(() => client.state === "open", 3000, "переподключение");
    assert.equal(client.welcome.resumed, true);
    release({ ok: true, target: "warden" });
    const slowAck = await slow;
    assert.equal(slowAck.ok, true);
    assert.equal(slowAck.target, "warden");
    assert.equal(executed.filter((x) => x === slowAck.requestId).length, 1, "повторная отправка после переподключения не исполнила команду снова");
    assert.equal(client.stats.resent, 1);
    for (let i = 0; i < 5; i++) {
      serverTick(srv, ++n);
      await sleep(2);
    }
    await until(() => chaos.length === n, 3000, `все ${n} событий`);
    assert.deepEqual(chaos, Array.from({ length: n }, (_, i) => i + 1), "ни пропусков, ни повторов");
    assert.deepEqual(client.world.list(), srv.hub.world_.list());
    assert.equal(client.stats.seqBackwards, 0);
    assert.equal(client.stats.keyframes, 1, "после resume keyframe не понадобился");
    assert.deepEqual(states.slice(0, 4), ["connecting", "open", "reconnecting", "connecting"]);
  } finally {
    client.stop();
    await srv.close();
  }
});

test("неверный токен: клиент останавливается и не долбит сервер; overlay не может управлять", async () => {
  const srv = await startBridgeServer({ secret: SECRET, mode: "show", controls: { "control.chaos": () => ({ ok: true }) } });
  try {
    const bad = new BridgeClient({ url: srv.url, token: issueToken("another-secret-0123456789-abcdefghijkl", { role: "app", exp: Math.floor(Date.now() / 1000) + 60 }) });
    bad.start();
    await until(() => bad.state === "unauthorized", 3000, "отказ");
    await sleep(LIMITS.backoffMinMs * 3);
    assert.equal(bad.stats.connects, 1);
    assert.equal(srv.hub.stats.rejected, 1);

    const ov = new BridgeClient({ url: srv.url, token: token("overlay"), role: "overlay" });
    ov.start();
    await until(() => ov.state === "open", 3000, "overlay");
    assert.deepEqual(ov.welcome.channels, ["world", "bot", "warden", "director", "persona", "chaos", "mode", "donation"]);
    const ack = await ov.control("control.chaos", { effect: "nemesis" });
    assert.deepEqual({ ok: ack.ok, reason: ack.reason }, { ok: false, reason: "forbidden" });
    ov.stop();
    const health = await fetch(`http://127.0.0.1:${srv.port}/health`).then((r) => r.json());
    assert.equal(health.ok, true);
    assert.equal(health.proto, "mc-bridge/1");
  } finally {
    await srv.close();
  }
});

/** Поддельные таймеры: время идёт только по run(). */
function fakeTimers() {
  let now = 0;
  let seq = 0;
  const q = new Map();
  return {
    now: () => now,
    setTimeout: (fn, ms) => {
      const id = ++seq;
      q.set(id, { fn, at: now + ms });
      return id;
    },
    clearTimeout: (id) => q.delete(id),
    /** Выполнить всё, что наступает до now + ms, по порядку. */
    run(ms) {
      const end = now + ms;
      for (;;) {
        let best = null;
        for (const [id, t] of q) if (t.at <= end && (!best || t.at < best[1].at)) best = [id, t];
        if (!best) break;
        q.delete(best[0]);
        now = best[1].at;
        best[1].fn();
      }
      now = end;
    },
  };
}

test("пауза переподключения 0.5 → 1 → 2 → 4 → 8 → 8 с, после welcome снова 0.5", () => {
  const timers = fakeTimers();
  const made = [];
  class DeadWS {
    constructor() {
      this.readyState = 0;
      made.push({ at: timers.now(), ws: this });
      timers.setTimeout(() => this.onclose?.({ code: 1006, reason: "" }), 0);
    }
    close() {}
    send() {}
  }
  const c = new BridgeClient({ url: "ws://x", token: "t", WebSocketImpl: DeadWS, now: timers.now, timers });
  c.start();
  timers.run(40000);
  const gaps = made.slice(1).map((m, i) => m.at - made[i].at);
  assert.deepEqual(gaps.slice(0, 6), [500, 1000, 2000, 4000, 8000, 8000]);
  c.stop();
  const before = made.length;
  timers.run(20000);
  assert.equal(made.length, before, "после stop() не переподключается");
});

test("тишина 15 с: ping каждые 5 с, затем клиент сам закрывает соединение и переподключается с resume", () => {
  const timers = fakeTimers();
  const sockets = [];
  class SilentWS {
    constructor(url) {
      this.url = url;
      this.readyState = 0;
      this.sent = [];
      this.closedWith = null;
      sockets.push(this);
      timers.setTimeout(() => {
        this.readyState = 1;
        this.onopen?.();
        if (sockets.length === 1) {
          // первый сервер успевает поздороваться и прислать одно событие, потом замолкает
          this.onmessage?.({ data: JSON.stringify({ v: 1, t: "welcome", seq: 0, tick: 0, ts: 0, d: { sessionId: "e-1", resumed: false, channels: ["chaos"] } }) });
          this.onmessage?.({ data: JSON.stringify({ v: 1, t: "chaos.event", seq: 17, tick: 3, ts: 0, d: { n: 1 } }) });
        }
      }, 1);
    }
    send(text) {
      this.sent.push(JSON.parse(text));
    }
    close(code) {
      this.closedWith = code;
      this.readyState = 3;
    }
  }
  const c = new BridgeClient({ url: "ws://x", token: "t", WebSocketImpl: SilentWS, now: timers.now, timers });
  c.start();
  timers.run(1);
  assert.equal(c.state, "open");
  timers.run(15000);
  assert.deepEqual(sockets[0].sent.filter((m) => m.t === "ping").map((m) => m.d.id), [1, 2, 3], "ping на 5, 10 и 15 с");
  assert.equal(sockets[0].closedWith, null, "ровно 15 с тишины — ещё не мёртв");
  timers.run(5000);
  assert.equal(sockets[0].closedWith, CLOSE.timeout);
  assert.equal(c.state, "reconnecting");
  timers.run(LIMITS.backoffMinMs + 1);
  assert.equal(sockets.length, 2);
  const hello = sockets[1].sent.find((m) => m.t === "hello");
  assert.deepEqual(hello.d.resume, { sessionId: "e-1", lastSeq: 17 });
  c.stop();
});

/** Сокет, который падает как WebSocket в Node 22 при отказе соединения: только error, без close, CONNECTING. */
class ErrorOnlyWS {
  static made = [];
  constructor(url) {
    this.url = url;
    this.readyState = 0;
    this.closes = 0;
    ErrorOnlyWS.made.push(this);
    setTimeout(() => this.onerror?.({ type: "error" }), 1);
  }
  close() {
    this.closes++;
  }
  send() {
    throw new Error("не открыт");
  }
}

/** Сокет, который не открывается никогда (SYN в пустоту). */
class SilentWS {
  static made = [];
  constructor(url) {
    this.url = url;
    this.readyState = 0;
    this.closes = 0;
    SilentWS.made.push(this);
  }
  close() {
    this.closes++;
  }
  send() {}
}

test("отказ соединения только с error (Node 22 undici): клиент не зависает в connecting, а переподключается", async () => {
  ErrorOnlyWS.made = [];
  const states = [];
  const c = new BridgeClient({ url: "ws://127.0.0.1:1/bridge", token: "x.y", WebSocketImpl: ErrorOnlyWS, limits: { backoffMinMs: 10, backoffMaxMs: 20 }, onState: (s, info) => states.push([s, info?.code ?? null]) });
  c.start();
  try {
    await until(() => ErrorOnlyWS.made.length >= 3, 2000, "три попытки");
    assert.ok(states.some(([s, code]) => s === "reconnecting" && code === 1006), JSON.stringify(states));
    assert.ok(ErrorOnlyWS.made[0].closes >= 1, "брошенный сокет закрыт клиентом");
    assert.equal(c.stats.reconnects >= 2, true);
  } finally {
    c.stop();
  }
});

test("сокет не открылся за connectTimeoutMs — разрыв и новая попытка; позднее open у брошенного сокета его закрывает", async () => {
  SilentWS.made = [];
  const c = new BridgeClient({ url: "ws://10.255.255.1/bridge", token: "x.y", WebSocketImpl: SilentWS, limits: { connectTimeoutMs: 30, backoffMinMs: 10, backoffMaxMs: 10 } });
  c.start();
  try {
    await until(() => SilentWS.made.length >= 2, 2000, "вторая попытка");
    const first = SilentWS.made[0];
    assert.ok(first.closes >= 1);
    const before = first.closes;
    first.readyState = 1;
    first.onopen?.(); // соединение всё же открылось после таймаута: клиенту оно уже не нужно
    assert.equal(first.closes, before + 1, "поздний сокет закрыт");
    assert.notEqual(c.ws, first);
  } finally {
    c.stop();
  }
});

test("клиент на глобальном WebSocket, запущенный раньше сервера, подключается, когда сервер поднялся", async () => {
  const probe = await startBridgeServer({ secret: SECRET });
  const port = probe.port;
  await probe.close();
  const c = new BridgeClient({ url: `ws://127.0.0.1:${port}/bridge`, token: token("overlay"), role: "overlay", limits: { backoffMinMs: 50, backoffMaxMs: 200 } });
  c.start();
  let srv = null;
  try {
    await until(() => c.stats.reconnects >= 1, 3000, "первый отказ");
    assert.notEqual(c.state, "open");
    srv = await startBridgeServer({ secret: SECRET, port });
    await until(() => c.state === "open", 5000, "подключение после старта сервера");
  } finally {
    c.stop();
    await srv?.close();
  }
});
