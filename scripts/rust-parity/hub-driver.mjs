/**
 * Сценарии хаба моста для проверки паритета JS ↔ Rust (M17): один и тот же список операций проигрывается на
 * BridgeHub из modules/bridge (эталон) и на хабе из rust/crates/bridge (maincraft-parity hub), журналы событий
 * соединений сравниваются побайтно.
 *
 * Операции: config (первая), open, msg {c, text}, closed {c}, buffered {c, n}, tick {n}, world {list},
 * publish {t, d}, flush, sweep, advance {ms}, setMode {mode, source}, initMode {mode, source}, revoke {jtis},
 * resolve {n, result}, summary. События: ["open", c], ["send", c, text], ["close", c, code, reason],
 * ["result", v], ["error", code].
 *
 * genHubTrace(seed) строит случайный сценарий, подглядывая в состояние эталона (живые сессии, seq), чтобы resume,
 * повторы requestId и ответы обработчиков встречались часто, а не только случайно.
 */
import { BridgeHub } from "../../modules/bridge/src/hub.js";
import { PROTO, CHANNELS, LIMITS } from "../../modules/bridge/src/protocol.js";
import { Rng } from "../../modules/core/src/rng.js";

/** Токены сценария → роль и jti (то же в rust/crates/parity/src/hub_trace.rs). */
export const TRACE_TOKENS = Object.freeze({
  "tok-app": { role: "app" },
  "tok-operator": { role: "operator" },
  "tok-overlay": { role: "overlay" },
  "tok-tool": { role: "tool" },
  "tok-mod": { role: "moderator" },
  "tok-obs-a": { role: "overlay", jti: "obs-a-000001" },
  "tok-obs-b": { role: "overlay", jti: "obs-b-000002" },
});

/** Хаб с поддельными соединениями, часами и обработчиками; apply(op) — одна операция, события — в log. */
export class HubHarness {
  constructor(cfg = {}) {
    this.t = 1_000_000;
    this.revoked = new Set();
    this.pending = [];
    this.log = [];
    this.conns = new Map();
    this.next = 1;
    const verify = (tok) => {
      if (typeof tok !== "string") return { ok: false, reason: "malformed" };
      if (!Object.hasOwn(TRACE_TOKENS, tok)) return { ok: false, reason: "bad_signature" };
      const r = TRACE_TOKENS[tok];
      if (r.jti && this.revoked.has(r.jti)) return { ok: false, reason: "revoked" };
      return { ok: true, role: r.role, jti: r.jti ?? null };
    };
    const later = () => new Promise((resolve) => this.pending.push(resolve));
    const controls = {
      "control.chaos": (d) => {
        switch (d.effect) {
          case "ok":
            return { ok: true, reason: null, target: "zombie#7", secret: "не уходит клиенту" };
          case "fail":
            return { ok: false, reason: "unknown_effect" };
          case "boom":
            throw new Error("хост упал");
          case "slow":
            return later();
          case "num":
            return 5;
          case "zero":
            return 0;
          case "arr":
            return [];
          case "rnum":
            return { ok: false, reason: 42 };
          case "rarr":
            return { ok: 0, reason: ["a", null, 1] };
          case "data":
            return { ok: "yes", data: { x: 1.5 }, error: null };
          default:
            return { ok: false };
        }
      },
      "control.director": (d) => (d.slow ? later() : { ok: true, data: d.data ?? null }),
    };
    if (cfg.modeProxy) controls["control.mode"] = () => later();
    this.hub = new BridgeHub({
      verify,
      now: () => this.t,
      epoch: cfg.epoch ?? "e1",
      tickRate: cfg.tickRate ?? 20,
      limits: cfg.limits ?? {},
      welcomeExtra: cfg.welcomeExtra ? () => ({ ...cfg.welcomeExtra }) : null,
      controls,
    });
  }

  async apply(op) {
    const hub = this.hub;
    const log = this.log;
    const conn = (c) => this.conns.get(c);
    switch (op.op) {
      case "open": {
        const id = this.next++;
        const c = {
          id,
          closed: false,
          bufferedAmount: 0,
          send(text) {
            if (this.closed) return false;
            log.push(["send", id, text]);
            return true;
          },
          close(code, reason) {
            if (this.closed) return;
            this.closed = true;
            log.push(["close", id, code, reason]);
          },
        };
        c.client = hub.open(c);
        this.conns.set(id, c);
        log.push(["open", id]);
        break;
      }
      case "msg":
        if (conn(op.c)) hub.message(conn(op.c).client, op.text);
        break;
      case "closed":
        if (conn(op.c)) hub.closed(conn(op.c).client);
        break;
      case "buffered":
        if (conn(op.c)) conn(op.c).bufferedAmount = op.n;
        break;
      case "tick":
        hub.tick = op.n;
        break;
      case "world":
        log.push(["result", hub.world(op.list)]);
        break;
      case "publish":
        try {
          log.push(["result", hub.publish(op.t, op.d)]);
        } catch (e) {
          log.push(["error", e.code]);
        }
        break;
      case "flush":
        hub.flush();
        break;
      case "sweep":
        hub.sweep();
        break;
      case "advance":
        this.t += op.ms;
        break;
      case "setMode":
        log.push(["result", hub.setMode(op.mode, op.source ?? "test")]);
        break;
      case "initMode":
        try {
          hub.initMode(op.mode, op.source ?? "test");
          log.push(["result", true]);
        } catch {
          log.push(["result", false]);
        }
        break;
      case "revoke":
        for (const j of op.jtis) this.revoked.add(j);
        log.push(["result", hub.revoke(op.jtis)]);
        break;
      case "resolve": {
        const r = this.pending[op.n];
        if (r) {
          r(op.result);
          await new Promise((res) => setImmediate(res));
        }
        break;
      }
      case "summary":
        log.push(["result", hub.summary()]);
        break;
      default:
        log.push(["error", `unknown op ${op.op}`]);
    }
    return log.splice(0);
  }
}

/** Проиграть сценарий на хабе JS: события по операциям (первая операция — config, событий у неё нет). */
export async function runHubJs(ops) {
  const cfg = ops[0]?.op === "config" ? ops[0] : {};
  const h = new HubHarness(cfg);
  const out = [];
  for (const op of ops.slice(ops[0]?.op === "config" ? 1 : 0)) out.push(JSON.parse(JSON.stringify(await h.apply(op))));
  return out;
}

const STREAM_TYPES = ["chaos.event", "bot.status", "warden.state", "director.state", "persona.update", "telemetry.server", "mode.state", "donation.event", "donation.text"];
const EFFECTS = ["ok", "fail", "boom", "slow", "num", "zero", "arr", "rnum", "rarr", "data", "cake"];
const KINDS = ["zombie", "husk", "spider", "warden", "player"];

/** Случайное значение JSON для полей, которые хаб отдаёт как есть (id в ping, d публикаций). */
function junk(rng, depth = 0) {
  const k = rng.int(0, depth > 1 ? 4 : 6);
  switch (k) {
    case 0:
      return null;
    case 1:
      return rng.chance(0.5);
    case 2:
      return rng.pick([0, -0, 1, -7, 3.25, 1e21, 1.5e-7, 123456.789, 2 ** 53, -1e-7, 0.1 + 0.2]);
    case 3:
      return rng.pick(["", "x", "ж", "кириллица и \"кавычки\"\n", "😀", "\u0001\u001f", "</script>"]);
    case 4:
      return rng.int(0, 1000);
    case 5:
      return Array.from({ length: rng.int(0, 3) }, () => junk(rng, depth + 1));
    default: {
      const o = {};
      for (let i = rng.int(0, 3); i > 0; i--) o[rng.pick(["a", "b", "id", "n", "ж", "ok", "z"])] = junk(rng, depth + 1);
      return o;
    }
  }
}

/**
 * Случайный сценарий хаба.
 * @param {number|string} seed
 * @param {{steps?: number, small?: boolean, modeProxy?: boolean}} [o] small — тесные пределы (окно resume, кадр, ошибки)
 */
export async function genHubTrace(seed, { steps = 250, small = false, modeProxy = false } = {}) {
  const rng = new Rng(`hub-trace:${seed}`);
  const cfg = {
    op: "config",
    epoch: "e1",
    modeProxy,
    limits: small ? { resumeWindow: 4, maxFrameBytes: 2048, recentRequests: 3, maxErrors: 3, controlTimeoutMs: 800, timeoutMs: 3000, helloTimeoutMs: 1000 } : {},
    welcomeExtra: rng.chance(0.3) ? { labels: { ai: "ИИ" } } : null,
  };
  const ref = new HubHarness(cfg);
  const ops = [cfg];
  const L = { ...LIMITS, ...cfg.limits };
  const ents = new Map();
  const reqIds = ["r1", "r2", "r3", "r4"];
  let tick = 0;
  const live = () => [...ref.conns.values()].filter((c) => !c.closed);
  const ready = () => live().filter((c) => c.client.state === "ready");
  const hello = () => live().filter((c) => c.client.state === "hello");
  const push = async (op) => {
    ops.push(op);
    await ref.apply(op);
  };
  const env = (t, d) => JSON.stringify({ v: 1, t, d });
  for (let i = 0; i < steps; i++) {
    const r = rng.float();
    if (r < 0.08 && live().length < 12) {
      await push({ op: "open" });
    } else if (r < 0.24 && hello().length) {
      const c = rng.pick(hello());
      const x = rng.float();
      let text;
      if (x < 0.05) text = rng.pick(["{oops", "[]", '{"v":2,"t":"hello","d":{}}', env("ping", { id: 1 }), env("batch", [])]);
      else {
        const tok = rng.chance(0.9) ? rng.pick(Object.keys(TRACE_TOKENS)) : rng.pick(["tok-bad", 123, undefined]);
        const d = { proto: rng.chance(0.95) ? PROTO : "mc-bridge/2", token: tok };
        const role = TRACE_TOKENS[tok]?.role;
        const y = rng.float();
        if (y < 0.2) d.role = role;
        else if (y < 0.27) d.role = rng.pick(["app", null, "tool"]);
        const w = rng.float();
        if (w < 0.3) d.want = CHANNELS.filter(() => rng.chance(0.5)).concat(rng.chance(0.2) ? ["junk", 5] : []);
        else if (w < 0.4) d.want = [];
        else if (w < 0.45) d.want = "world";
        const s = rng.float();
        const sessions = [...ref.hub.sessions.keys()];
        if (s < 0.45 && sessions.length) {
          const sessionId = rng.pick(sessions);
          const top = ref.hub.flushedSeq;
          d.resume = { sessionId, lastSeq: rng.chance(0.85) ? rng.int(Math.max(0, top - 20), top) : rng.pick([top + 1, -1, 1.5, "3"]) };
        } else if (s < 0.5) d.resume = rng.pick([{ sessionId: 42, lastSeq: 1 }, { sessionId: "e0-1", lastSeq: 0 }, "x", null]);
        text = env("hello", d);
      }
      await push({ op: "msg", c: c.id, text });
    } else if (r < 0.44 && ready().length) {
      const c = rng.pick(ready());
      const x = rng.float();
      let text;
      if (x < 0.15) text = env("ping", { id: junk(rng), ts: rng.chance(0.7) ? rng.int(0, 2e6) : junk(rng) });
      else if (x < 0.55) {
        const requestId = rng.chance(0.9) ? rng.pick(reqIds) + (rng.chance(0.5) ? `-${rng.int(0, 30)}` : "") : rng.pick(["", "x".repeat(65), 7, "ж".repeat(40)]);
        text = env("control.chaos", { requestId, effect: rng.pick(EFFECTS), ...(rng.chance(0.2) ? { extra: junk(rng) } : {}) });
      } else if (x < 0.65) text = env("control.director", { requestId: `d-${rng.int(0, 12)}`, slow: rng.chance(0.4), ...(rng.chance(0.5) ? { data: junk(rng) } : {}) });
      else if (x < 0.75) text = env("control.mode", { requestId: `m-${rng.int(0, 12)}`, mode: rng.pick(["show", "clean", "party", null]) });
      else if (x < 0.8) text = env("control.bot", { requestId: `b-${rng.int(0, 5)}` });
      else text = rng.pick(["{", env("nope", {}), env("hello", { proto: PROTO }), env("control.console", { requestId: "x" }), env("batch", [1]), '{"v":1,"t":"ping","d":null}']);
      await push({ op: "msg", c: c.id, text });
    } else if (r < 0.56) {
      tick += rng.chance(0.9) ? 1 : rng.int(2, 150);
      await push({ op: "tick", n: tick });
      for (let id = 1; id <= 8; id++) {
        if (rng.chance(0.15)) ents.delete(id);
        else if (ents.has(id) || rng.chance(0.3)) {
          const e = ents.get(id) ?? { id, type: rng.pick(KINDS), x: rng.range(-50, 50), y: 64, z: rng.range(-50, 50), yaw: 0, hp: 20, maxHp: 20, flags: 0 };
          if (rng.chance(0.7)) e.x += rng.range(-0.5, 0.5);
          if (rng.chance(0.3)) e.yaw = (e.yaw + rng.range(-40, 40)) % 360;
          if (rng.chance(0.1)) e.hp = Math.max(0, e.hp - rng.range(0, 5));
          if (rng.chance(0.05)) e.flags = rng.pick([0, 1, 16, 17.9, -1, 2 ** 32 + 3]);
          if (rng.chance(0.03)) e.maxHp = null;
          if (rng.chance(0.02)) e.type = rng.pick([7, null, "warden"]);
          ents.set(id, e);
        }
      }
      const list = [...ents.values()].map((e) => ({ ...e }));
      if (rng.chance(0.05)) list.push({ id: "s1", type: "pig", x: "3.5", y: null, z: 1 });
      await push({ op: "world", list });
    } else if (r < 0.66) {
      const t = rng.chance(0.93) ? rng.pick(STREAM_TYPES) : rng.pick(["welcome", "control.ack", "nope", "world.delta"]);
      const d = rng.chance(0.02) ? { text: "ж".repeat(small ? 1200 : 40000) } : { n: i, v: junk(rng) };
      await push({ op: "publish", t, d });
    } else if (r < 0.78) {
      await push({ op: "flush" });
    } else if (r < 0.83) {
      await push({ op: "sweep" });
    } else if (r < 0.9) {
      await push({ op: "advance", ms: rng.pick([1, 100, 250, 500, 1000, 5000, L.controlTimeoutMs + 1, L.timeoutMs + 1, L.helloTimeoutMs + 1]) });
    } else if (r < 0.92) {
      await push({ op: "setMode", mode: rng.pick(["show", "clean", "party"]), source: rng.pick(["upstream", "welcome", "test"]) });
    } else if (r < 0.925) {
      await push({ op: "initMode", mode: rng.pick(["show", "clean", "party"]), source: "test" });
    } else if (r < 0.935) {
      await push({ op: "revoke", jtis: rng.pick([["obs-a-000001"], ["obs-b-000002", "never-used-0003"], []]) });
    } else if (r < 0.955 && live().length) {
      const c = rng.pick(live());
      await push({ op: "buffered", c: c.id, n: rng.chance(0.5) ? L.backpressureBytes + 1 : 0 });
    } else if (r < 0.975 && live().length) {
      await push({ op: "closed", c: rng.pick(live()).id });
    } else if (r < 0.99 && ref.pending.length) {
      const result = rng.pick([{ ok: true, target: "warden" }, { ok: false, reason: "busy" }, { ok: true, data: { mode: "show", label: "SHOW MODE", changed: true } }, 1, null]);
      await push({ op: "resolve", n: rng.int(0, ref.pending.length - 1), result });
    } else {
      await push({ op: "summary" });
    }
  }
  await push({ op: "summary" });
  return ops;
}
