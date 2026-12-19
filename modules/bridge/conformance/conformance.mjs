/**
 * Проверка сервера моста на соответствие Bridge Protocol v1 снаружи, через сокет: одна и та же для сервера на Node
 * (modules/bridge/src/server.js) и для Paper-плагина (server-pack/paper-plugin). Сервер должен тикать сам.
 *
 *   node modules/bridge/conformance/conformance.mjs --url ws://127.0.0.1:8765/bridge
 *   (токены — из MAINCRAFT_BRIDGE_SECRET, секрет нигде не печатается)
 *
 * Проверки: отказ по токену и протоколу кодами 4401/4400; welcome и каналы по ролям; keyframe при входе;
 * конверт каждого сообщения, seq и tick не убывают, кадр ≤ 64 KiB; ping → pong; overlay не управляет;
 * app (токен сайта) не меняет режим, operator (консоль владельца) меняет; неизвестное воздействие и повтор requestId;
 * ограничение частоты; resume после разрыва; телеметрия.
 */
import { PROTO, LIMITS, CLOSE, ROLES, MODES, decode, unpack, utf8Length, WorldState } from "../src/protocol.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Сырое соединение: копит кадры и сообщения, проверяет конверт каждого. */
export class Probe {
  constructor(url) {
    this.url = url;
    this.frames = 0;
    this.messages = [];
    this.violations = [];
    this.closed = null;
    this.lastSeq = -1;
    this.lastTick = -1;
    this.maxFrame = 0;
    this.world = new WorldState();
  }

  open() {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.url);
      this.ws = ws;
      const t = setTimeout(() => reject(new Error("нет соединения за 5 с")), 5000);
      ws.onopen = () => {
        clearTimeout(t);
        resolve(this);
      };
      ws.onerror = () => {};
      ws.onclose = (ev) => {
        clearTimeout(t);
        this.closed = { code: ev.code, reason: ev.reason };
        reject(new Error(`закрыто до открытия: ${ev.code}`));
      };
      ws.onmessage = (ev) => this.receive(ev.data);
    }).then((p) => {
      this.ws.onclose = (ev) => (this.closed = { code: ev.code, reason: ev.reason });
      return p;
    });
  }

  receive(text) {
    this.frames++;
    const n = utf8Length(text);
    if (n > this.maxFrame) this.maxFrame = n;
    if (n > LIMITS.maxFrameBytes) this.violations.push(`кадр ${n} байт > ${LIMITS.maxFrameBytes}`);
    let m;
    try {
      m = decode(text);
    } catch (e) {
      this.violations.push(`не разобрать: ${e.code}`);
      return;
    }
    for (const msg of unpack(m)) {
      if (msg.v !== 1 || typeof msg.t !== "string" || !Number.isInteger(msg.seq) || !Number.isInteger(msg.tick) || typeof msg.ts !== "number") {
        this.violations.push(`конверт ${JSON.stringify(msg).slice(0, 120)}`);
      }
      if (msg.seq < this.lastSeq) this.violations.push(`seq убыл: ${this.lastSeq} → ${msg.seq} (${msg.t})`);
      if (msg.tick < this.lastTick) this.violations.push(`tick убыл: ${this.lastTick} → ${msg.tick} (${msg.t})`);
      this.lastSeq = Math.max(this.lastSeq, msg.seq);
      this.lastTick = Math.max(this.lastTick, msg.tick);
      if (msg.t === "world.keyframe") this.world.applyKeyframe(msg.d, msg.tick);
      if (msg.t === "world.delta") this.world.applyDelta(msg.d, msg.tick);
      this.messages.push(msg);
    }
  }

  send(t, d) {
    this.ws.send(JSON.stringify({ v: 1, t, d }));
  }

  hello(token, extra = {}) {
    this.send("hello", { proto: PROTO, token, ...extra });
  }

  async waitFor(pred, ms = 3000) {
    const t0 = Date.now();
    for (;;) {
      const m = this.messages.find(pred);
      if (m) return m;
      if (this.closed || Date.now() - t0 > ms) return null;
      await sleep(5);
    }
  }

  async waitClosed(ms = 3000) {
    const t0 = Date.now();
    while (!this.closed && Date.now() - t0 < ms) await sleep(5);
    return this.closed;
  }

  close() {
    try {
      this.ws.close(1000);
    } catch {
      /* уже */
    }
  }
}

/**
 * @param {object} o
 * @param {string} o.url
 * @param {{app: string, overlay: string, tool: string, foreign: string}} o.tokens foreign — подписан чужим секретом
 * @param {string} [o.probeEffect] воздействие, которого точно нет в каталоге сервера
 * @returns {Promise<{pass: boolean, checks: {name: string, ok: boolean, detail?: string}[]}>}
 */
export async function runConformance({ url, tokens, probeEffect = "conformance_probe_effect" }) {
  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok: Boolean(ok), ...(detail !== undefined ? { detail: String(detail) } : {}) });
  const probes = [];
  const probe = async () => {
    const p = await new Probe(url).open();
    probes.push(p);
    return p;
  };
  try {
    // 1. отказы
    const bad = await probe();
    bad.hello(tokens.foreign);
    const badClose = await bad.waitClosed();
    check("чужой токен → закрытие 4401 без welcome", badClose?.code === CLOSE.unauthorized && !bad.messages.length, JSON.stringify(badClose));
    const proto = await probe();
    proto.send("hello", { proto: "mc-bridge/0", token: tokens.overlay });
    const protoClose = await proto.waitClosed();
    check("чужая версия протокола → 4400", protoClose?.code === CLOSE.protocol, JSON.stringify(protoClose));
    const mismatch = await probe();
    mismatch.hello(tokens.overlay, { role: "app" });
    const mmClose = await mismatch.waitClosed();
    check("роль в hello не совпадает с токеном → 4401", mmClose?.code === CLOSE.unauthorized, JSON.stringify(mmClose));

    // 2. overlay: welcome, каналы, keyframe, ping, запрет управления
    const ov = await probe();
    ov.hello(tokens.overlay, { role: "overlay" });
    const w = await ov.waitFor((m) => m.t === "welcome");
    check("overlay: welcome", w && typeof w.d.sessionId === "string" && w.d.tickRate === 20 && w.d.resumed === false && w.d.role === "overlay", JSON.stringify(w?.d));
    check("overlay: каналы только из разрешённых роли", w && w.d.channels.every((c) => ROLES.overlay.read.includes(c)) && !w.d.channels.includes("telemetry"), w?.d.channels);
    const initialMode = w?.d.mode;
    check("welcome: режим clean или show, оверлей читает канал mode", MODES.includes(initialMode) && w.d.channels.includes("mode"), JSON.stringify({ mode: initialMode, channels: w?.d.channels }));
    const kf = await ov.waitFor((m) => m.t === "world.keyframe", 3000);
    check("keyframe мира при входе", kf && Number.isInteger(kf.d.parts) && kf.d.part === 0 && Array.isArray(kf.d.entities), JSON.stringify(kf?.d)?.slice(0, 160));
    ov.send("ping", { id: 4242, ts: Date.now() });
    const pong = await ov.waitFor((m) => m.t === "pong" && m.d.id === 4242, 2000);
    check("ping → pong с тем же id", pong);
    ov.send("control.chaos", { requestId: "conf-ov-1", effect: "taunt" });
    const ovAck = await ov.waitFor((m) => m.t === "control.ack" && m.d.requestId === "conf-ov-1", 2000);
    check("overlay не управляет: ack forbidden", ovAck && ovAck.d.ok === false && ovAck.d.reason === "forbidden", JSON.stringify(ovAck?.d));
    ov.send("control.console", { requestId: "conf-ov-2", cmd: "op everyone" });
    const err = await ov.waitFor((m) => m.t === "error", 2000);
    check("неизвестный тип → error, соединение живо", err && !ov.closed, JSON.stringify(err?.d));

    // 3. operator (консоль владельца): режимы clean | show, неизвестное воздействие, повтор requestId, частота
    const app = await probe();
    app.hello(tokens.operator, { role: "operator" });
    const aw = await app.waitFor((m) => m.t === "welcome");
    check("operator: welcome с каналом control", aw && aw.d.channels.includes("control"), aw?.d.channels);
    const ackOf = (p, requestId, ms = 3000) => p.waitFor((m) => m.t === "control.ack" && m.d.requestId === requestId, ms);
    app.send("control.mode", { requestId: "conf-m-0", mode: "clean" });
    const m0 = await ackOf(app, "conf-m-0");
    check("control.mode clean → ack ok", m0 && m0.d.ok === true && m0.d.data?.mode === "clean" && m0.d.data?.label === "CLEAN RUN", JSON.stringify(m0?.d));
    app.send("control.chaos", { requestId: "conf-c-1", effect: "taunt", params: { text: "conformance" }, source: "app" });
    app.send("control.director", { requestId: "conf-c-2", intents: [] });
    const c1 = await ackOf(app, "conf-c-1");
    const c2 = await ackOf(app, "conf-c-2");
    check("clean: control.chaos и control.director → clean_mode", c1?.d.reason === "clean_mode" && c2?.d.reason === "clean_mode" && !c1.d.ok && !c2.d.ok, JSON.stringify([c1?.d, c2?.d]));
    ov.send("control.mode", { requestId: "conf-ov-3", mode: "show" });
    const ovMode = await ackOf(ov, "conf-ov-3", 2000);
    check("overlay не переключает режим: forbidden", ovMode && ovMode.d.ok === false && ovMode.d.reason === "forbidden", JSON.stringify(ovMode?.d));
    // токен сайта (app): шоу — да, режим — нет
    const site = await probe();
    site.hello(tokens.app, { role: "app" });
    const sw = await site.waitFor((m) => m.t === "welcome");
    site.send("control.mode", { requestId: "conf-s-1", mode: "show" });
    site.send("control.chaos", { requestId: "conf-s-2", effect: "taunt", params: { text: "conformance" }, source: "site" });
    const s1 = await ackOf(site, "conf-s-1", 2000);
    const s2 = await ackOf(site, "conf-s-2", 2000);
    check(
      "app (токен сайта): control.mode → forbidden, control.chaos доступен (в clean → clean_mode)",
      sw?.d.channels.includes("control") && s1?.d.ok === false && s1.d.reason === "forbidden" && s2?.d.reason === "clean_mode",
      JSON.stringify([s1?.d, s2?.d]),
    );
    site.close();
    app.send("control.mode", { requestId: "conf-m-1", mode: "party" });
    const mBad = await ackOf(app, "conf-m-1");
    check("неизвестный режим → bad_mode", mBad && mBad.d.ok === false && mBad.d.reason === "bad_mode", JSON.stringify(mBad?.d));
    app.send("control.mode", { requestId: "conf-m-2", mode: "show" });
    const m2 = await ackOf(app, "conf-m-2");
    const shown = await ov.waitFor((m) => m.t === "mode.state" && m.d.mode === "show", 3000);
    check("control.mode show → ack и mode.state оверлею", m2?.d.ok === true && m2.d.data?.mode === "show" && m2.d.data?.label === "SHOW MODE" && shown?.d.label === "SHOW MODE", JSON.stringify([m2?.d, shown?.d]));
    app.send("control.chaos", { requestId: "conf-a-1", effect: probeEffect, source: "app" });
    const a1 = await app.waitFor((m) => m.t === "control.ack" && m.d.requestId === "conf-a-1", 3000);
    check("неизвестное воздействие → ack ok:false unknown_effect", a1 && a1.d.ok === false && a1.d.reason === "unknown_effect", JSON.stringify(a1?.d));
    app.send("control.chaos", { requestId: "conf-a-1", effect: probeEffect, source: "app" });
    await sleep(300);
    const dupes = app.messages.filter((m) => m.t === "control.ack" && m.d.requestId === "conf-a-1");
    check("повтор requestId → тот же ack", dupes.length === 2 && JSON.stringify(dupes[0].d) === JSON.stringify(dupes[1].d), dupes.map((m) => JSON.stringify(m.d)).join(" | "));
    // жетонов не больше двух: из трёх команд подряд последняя упирается в предел при любой истории
    for (const id of ["conf-a-2", "conf-a-3", "conf-a-4"]) app.send("control.chaos", { requestId: id, effect: probeEffect, source: "app" });
    const a4 = await app.waitFor((m) => m.t === "control.ack" && m.d.requestId === "conf-a-4", 3000);
    check("третья команда подряд → rate_limited", a4 && a4.d.reason === "rate_limited", JSON.stringify(a4?.d));

    // 4. resume
    const sessionId = aw?.d.sessionId;
    await sleep(400);
    const lastSeq = app.lastSeq;
    app.close();
    await app.waitClosed();
    await sleep(700);
    const back = await probe();
    back.hello(tokens.operator, { role: "operator", resume: { sessionId, lastSeq } });
    const bw = await back.waitFor((m) => m.t === "welcome");
    check("resume той же сессии: resumed true", bw && bw.d.resumed === true && bw.d.sessionId === sessionId && bw.d.mode === "show", JSON.stringify(bw?.d));
    await sleep(500);
    const after = back.messages.filter((m) => m.t !== "welcome" && m.t !== "control.ack" && m.t !== "pong" && m.t !== "error");
    check("после resume только новые сообщения (seq > lastSeq)", after.every((m) => m.seq > lastSeq || m.t === "world.keyframe"), after.filter((m) => m.seq <= lastSeq && m.t !== "world.keyframe").map((m) => `${m.t}#${m.seq}`).join(","));

    // режим, с которым сервер был до проверки
    if (MODES.includes(initialMode)) {
      back.send("control.mode", { requestId: "conf-m-3", mode: initialMode });
      const m3 = await ackOf(back, "conf-m-3");
      check("режим возвращён как был", m3?.d.ok === true && m3.d.data?.mode === initialMode, JSON.stringify(m3?.d));
    }

    // 5. телеметрия для tool
    const tool = await probe();
    tool.hello(tokens.tool, { role: "tool", want: ["telemetry"] });
    const tw = await tool.waitFor((m) => m.t === "welcome");
    check("tool: только запрошенный канал telemetry", tw && JSON.stringify(tw.d.channels) === '["telemetry"]', tw?.d.channels);
    const tel = await tool.waitFor((m) => m.t === "telemetry.server", 3000);
    check("telemetry.server приходит (tps, mspt)", tel && typeof tel.d.tps === "number" && tel.d.mspt && typeof tel.d.mspt.p99 === "number", JSON.stringify(tel?.d)?.slice(0, 200));

    // 6. конверты на всех соединениях
    const violations = probes.flatMap((p) => p.violations);
    check("конверт, seq/tick не убывают, кадр ≤ 64 KiB на всех соединениях", violations.length === 0, violations.slice(0, 5).join("; "));
  } catch (e) {
    check("проверка дошла до конца", false, e?.stack ?? e);
  } finally {
    for (const p of probes) p.close();
  }
  return { pass: checks.every((c) => c.ok), checks };
}

// CLI
if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const { issueToken } = await import("../src/token.js");
  const i = process.argv.indexOf("--url");
  const url = i >= 0 ? process.argv[i + 1] : "ws://127.0.0.1:8765/bridge";
  const secret = process.env.MAINCRAFT_BRIDGE_SECRET;
  if (!secret) {
    console.error("нужен MAINCRAFT_BRIDGE_SECRET (общий секрет сервера моста)");
    process.exit(2);
  }
  const exp = Math.floor(Date.now() / 1000) + 600;
  const tokens = {
    app: issueToken(secret, { role: "app", exp }),
    operator: issueToken(secret, { role: "operator", exp }),
    overlay: issueToken(secret, { role: "overlay", exp }),
    tool: issueToken(secret, { role: "tool", exp }),
    foreign: issueToken("conformance-foreign-secret-0123456789abcdef", { role: "app", exp }),
  };
  const r = await runConformance({ url, tokens });
  for (const c of r.checks) console.log(`${c.ok ? "ok  " : "FAIL"} ${c.name}${c.ok || !c.detail ? "" : ` — ${c.detail}`}`);
  console.log(r.pass ? "PASS" : "FAIL");
  process.exitCode = r.pass ? 0 : 1;
}
