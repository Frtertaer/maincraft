// Директор show-сервиса (M10): сервис ведёт живого Директора, «плагин» исполняет его кадры control.director.
// Плагин здесь — мост из modules/bridge с той же семантикой, что DirectorHost.java: срез рельефа (op terrain),
// кадр (spawn/orders/despawn → ack с id, событиями мира и missing), clear; в CLEAN RUN хаб плагина отклоняет
// control.director сам (clean_mode), а при переходе в clean плагин снимает мобов Директора (endAll).
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { startBridgeServer, issueToken } from "../../bridge/src/server.js";
import { BridgeClient } from "../../bridge/src/client.js";
import { startShowService, configFromEnv } from "../src/index.js";
import { CELL } from "../../ai-director/live/terrain.js";
import { DirectorHost } from "../src/director-host.js";
import { cpuWaitReader } from "../src/cpu-wait.js";
import { AIDirector } from "../../ai-director/src/director.js";
import { Grid } from "../../ai-director/src/grid.js";
import { DEFAULT_PROFILE } from "../../ai-director/src/profile.js";

// Пороги времени: жёсткие — только в замере (npm run test:perf, по одному файлу, MAINCRAFT_PERF=1); в общем
// параллельном прогоне npm test — запас ×10, чтобы ловить поломку, а не соседей по ядрам (внешний критик, раунд 0).
const PERF = process.env.MAINCRAFT_PERF === "1";
const budget = (ms) => (PERF ? ms : ms * 10);

const BRIDGE_SECRET = "director-test-bridge-secret-0123456789-abcd";
const API_SECRET = "director-test-api-secret-0123456789-abcdefgh";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function until(fn, ms = 8000, step = 20) {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - t0 > ms) return null;
    await sleep(step);
  }
}

const b64 = (bytes) => Buffer.from(bytes).toString("base64");

/** Срез как у TerrainSlice.toJson(): ровный пол на refY, стена вдоль z = wallZ (с проходом при |x| < 4). */
function slice({ x0, z0, w, d, refY = 64, wallZ = 30 }) {
  const cls = new Uint8Array(w * d);
  const dy = new Int8Array(w * d);
  let reached = 0;
  for (let gz = 0; gz < d; gz++) {
    for (let gx = 0; gx < w; gx++) {
      const i = gz * w + gx;
      const x = x0 + gx;
      const z = z0 + gz;
      cls[i] = z === wallZ && Math.abs(x) >= 4 ? CELL.wall : CELL.floor;
      if (cls[i] === CELL.floor) reached++;
    }
  }
  return { x0, z0, w, d, y: refY, reached, cls: b64(cls), dy: b64(new Uint8Array(dy.buffer)) };
}

/** Мост «как у плагина»: мир 20 Гц со стримером 7 и мобами Директора (флаг 16), control.director как в Java. */
async function fakePaper() {
  const st = { tick: 0, nextId: 1000, mobs: new Map(), events: [], frames: 0, terrains: 0, spawned: 0, despawned: 0, endAll: 0, tooMany: 0, maxSpawn: 0, maxOrders: 0, modes: {}, labels: new Map(), kinds: {} };
  const streamer = { id: 7, type: "player", x: 0.5, y: 64, z: 0.5, yaw: 0, hp: 20, maxHp: 20, flags: 0 };
  const frame = (d) => {
    const spawn = Array.isArray(d.spawn) ? d.spawn : [];
    const orders = Array.isArray(d.orders) ? d.orders : [];
    const despawn = Array.isArray(d.despawn) ? d.despawn : [];
    if (spawn.length > 8 || orders.length > 64 || despawn.length > 64) {
      st.tooMany++;
      return { ok: false, reason: "too_many" };
    }
    st.frames++;
    st.maxSpawn = Math.max(st.maxSpawn, spawn.length);
    st.maxOrders = Math.max(st.maxOrders, orders.length);
    for (const id of despawn) if (st.mobs.delete(id)) st.despawned++;
    const spawned = [];
    const failed = [];
    for (const s of spawn) {
      if (st.mobs.size >= 32) {
        failed.push({ did: s.did, reason: "capacity" });
        continue;
      }
      const id = st.nextId++;
      st.mobs.set(id, { id, kind: s.kind, x: s.x, y: s.y, z: s.z, hp: 20, mode: "engage", goal: null, speed: 1, cd: 0 });
      st.kinds[s.kind] = (st.kinds[s.kind] ?? 0) + 1;
      st.spawned++;
      spawned.push({ did: s.did, id });
    }
    const missing = [];
    for (const o of orders) {
      const m = st.mobs.get(o.id);
      if (!m) {
        missing.push(o.id);
        continue;
      }
      m.mode = o.mode;
      if (o.mode === "move") m.goal = { x: o.x, z: o.z };
      if (typeof o.speed === "number") m.speed = o.speed;
      if (typeof o.label === "string") st.labels.set(o.id, o.label);
      st.modes[o.mode] = (st.modes[o.mode] ?? 0) + 1;
    }
    const events = st.events.splice(0, 256);
    return { ok: true, data: { spawned, failed, missing, alive: st.mobs.size, events, dirty: false } };
  };
  const srv = await startBridgeServer({
    secret: BRIDGE_SECRET,
    controls: {
      "control.director": (d) => {
        if (d.op === "terrain") {
          st.terrains++;
          return { ok: true, data: slice(d) };
        }
        if (d.op === "clear") {
          const removed = st.mobs.size;
          st.mobs.clear();
          return { ok: true, data: { removed } };
        }
        if (d.op === "frame") return frame(d);
        return { ok: false, reason: "unknown_op" };
      },
    },
  });
  // как MaincraftBridgePlugin.modeChanged: в CLEAN RUN мобы Директора снимаются
  srv.hub.onMode((mode) => {
    if (mode === "clean") {
      st.endAll++;
      st.mobs.clear();
    }
  });
  const timer = setInterval(() => {
    st.tick++;
    srv.hub.tick = st.tick;
    streamer.x = 0.5 + Math.sin(st.tick / 60) * 3;
    streamer.z = 0.5 + Math.cos(st.tick / 60) * 3;
    for (const m of st.mobs.values()) {
      const tx = m.mode === "engage" ? streamer.x : m.mode === "move" && m.goal ? m.goal.x : null;
      const tz = m.mode === "engage" ? streamer.z : m.mode === "move" && m.goal ? m.goal.z : null;
      if (tx !== null) {
        const dx = tx - m.x;
        const dz = tz - m.z;
        const dist = Math.hypot(dx, dz);
        const v = Math.min(dist, 0.12 * m.speed);
        if (dist > 1e-6) {
          m.x += (dx / dist) * v;
          m.z += (dz / dist) * v;
        }
      }
      if (m.cd > 0) m.cd--;
      if (m.mode === "engage" && Math.hypot(streamer.x - m.x, streamer.z - m.z) < 1.6 && m.cd === 0) {
        m.cd = 20;
        st.events.push({ type: "bot_hurt", by: m.id, amount: 1.5, via: "melee" });
      }
    }
    const ents = [{ ...streamer }];
    for (const m of st.mobs.values()) ents.push({ id: m.id, type: m.kind, x: m.x, y: m.y, z: m.z, yaw: 0, hp: m.hp, maxHp: 20, flags: 16 });
    srv.hub.world(ents);
    if (st.tick % 10 === 0) srv.hub.publish("bot.status", { username: "Streamer", entityId: 7, health: 20, maxHealth: 20, food: 20, inventory: [], curses: [] });
    srv.hub.flush();
    srv.hub.sweep();
  }, 50);
  return {
    srv,
    st,
    async close() {
      clearInterval(timer);
      await srv.close();
    },
  };
}

function tokens() {
  const exp = Math.floor(Date.now() / 1000) + 600;
  return { operator: issueToken(API_SECRET, { role: "operator", exp, sub: "owner-console" }), overlay: issueToken(API_SECRET, { role: "overlay", exp }) };
}

async function startPair(extraEnv = {}) {
  const plugin = await fakePaper();
  const logs = [];
  const cfg = configFromEnv({
    SHOW_API_SECRET: API_SECRET,
    SHOW_BRIDGE_URL: plugin.srv.url,
    MAINCRAFT_BRIDGE_SECRET: BRIDGE_SECRET,
    SHOW_HTTP_PORT: "0",
    SHOW_DIRECTOR: "1",
    SHOW_DIRECTOR_SEED: "svc-director-test",
    SHOW_DIRECTOR_STRESS: "12",
    SHOW_DIRECTOR_LABELS: "1", // подписи проверяются ниже; по умолчанию они выключены (эфир)
    SHOW_DIRECTOR_MAX_ALIVE: "20",
    ...extraEnv,
  });
  const service = await startShowService(cfg, { log: (l) => logs.push(l) });
  await until(() => service.upstream.open && service.upstream.world.ready);
  const t = tokens();
  const seen = [];
  const overlay = new BridgeClient({ url: service.url, token: t.overlay, role: "overlay", onMessage: (m) => seen.push(m) });
  // консоль владельца: режим clean ↔ show меняет только роль operator
  const app = new BridgeClient({ url: service.url, token: t.operator, role: "operator" });
  overlay.start();
  app.start();
  await until(() => overlay.state === "open" && app.state === "open");
  return {
    plugin,
    service,
    overlay,
    app,
    seen,
    logs,
    state: () => fetch(`${service.httpUrl}/api/v1/state`, { headers: { authorization: `Bearer ${t.overlay}` } }).then((r) => r.json()),
    async close() {
      overlay.stop();
      app.stop();
      await service.close();
      await plugin.close();
    },
  };
}

test("Директор сервиса: в CLEAN RUN молчит; SHOW MODE — срез, кадры, мобы, director.state и карточки вниз; назад в clean — сцена снята", async () => {
  const p = await startPair();
  const { plugin, service, app, seen } = p;
  try {
    assert.ok(service.director, "SHOW_DIRECTOR=1 — Директор в сервисе");
    await sleep(400);
    let s = await p.state();
    assert.equal(s.directorHost.enabled, true);
    assert.equal(s.directorHost.active, false, "CLEAN RUN: Директор выключен");
    assert.equal(plugin.st.frames + plugin.st.terrains, 0, "в CLEAN RUN ни одной команды Директора плагину");
    assert.equal(s.directorHost.loopMs, null, "цикл Директора в clean не работает (только счёт опозданий)");

    const sw = await app.control("control.mode", { mode: "show" });
    assert.equal(sw.ok, true);
    assert.ok(await until(() => service.hub.mode === "show"));
    assert.ok(await until(() => plugin.st.mobs.size >= 10, 10_000), `мобов Директора у плагина: ${plugin.st.mobs.size}`);
    // снизу командовать мобами Директора нельзя: он у сервиса
    const own = await app.control("control.director", { op: "clear" });
    assert.deepEqual({ ok: own.ok, reason: own.reason }, { ok: false, reason: "service_director" });

    assert.ok(await until(() => seen.some((m) => m.t === "director.state" && m.d.alive >= 10)), "director.state дошёл до оверлея");
    const ids = new Set(plugin.st.mobs.keys());
    assert.ok(await until(() => seen.some((m) => m.t === "persona.update" && ids.has(m.d.entityId))), "карточка личности с id сущности мира");
    const card = seen.find((m) => m.t === "persona.update" && ids.has(m.d.entityId)).d;
    assert.equal(typeof card.name, "string");
    assert.ok(card.badge, "архетип на карточке");
    assert.ok(await until(() => seen.some((m) => m.t === "persona.update" && m.d.line && m.d.source === "fallback")), "реплика моба (без LLM — фолбэк) дошла до оверлея");
    await sleep(1500);

    s = await p.state();
    const h = s.directorHost;
    assert.equal(h.active, true);
    assert.equal(h.director.alive, plugin.st.mobs.size, "у Директора столько же мобов, сколько у плагина");
    assert.ok(h.counts.terrain >= 1 && plugin.st.terrains >= 1, "срез рельефа получен");
    assert.ok(h.counts.frames >= 10, `кадров ${h.counts.frames}`);
    assert.ok(h.counts.acked >= h.counts.frames - h.inFlight, `подтверждены все кадры, кроме летящих (${h.counts.acked} из ${h.counts.frames})`);
    assert.equal(plugin.st.tooMany, 0, "кадры в пределах протокола (spawn ≤ 8, orders ≤ 64)");
    assert.ok(plugin.st.maxSpawn <= 4, "появлений не больше 4 за кадр");
    assert.equal(h.counts.errors, 0, `ошибок цикла нет (${h.lastError})`);
    assert.ok((plugin.st.modes.engage ?? 0) > 0, "кто-то идёт в бой");
    assert.ok(plugin.st.labels.size >= 10 && [...plugin.st.labels.values()].every((l) => l.length <= 40 && l.includes("·")), "подписи над мобами");
    assert.ok(Object.keys(plugin.st.kinds).length >= 3, `виды: ${Object.keys(plugin.st.kinds)}`);
    assert.ok(h.loopMs.p99 < budget(15), `цикл Директора p99 ${h.loopMs.p99} мс`);
    // шаг Системы B меряется отдельно (performance.now, доли мс) — в каждом тике и внутри тика
    assert.ok(h.stepMs && h.observeMs, "шаг Системы B и разбор мира — отдельные замеры");
    assert.equal(h.stepMs.n, h.loopMs.n, "шаг меряется в каждом тике");
    assert.ok(h.stepMs.max <= h.loopMs.max && h.observeMs.max <= h.loopMs.max, "шаг и разбор мира — части тика");
    assert.ok(!Number.isInteger(h.stepMs.p50) || !Number.isInteger(h.stepMs.max), `доли миллисекунды: ${JSON.stringify(h.stepMs)}`);
    // ожидание процессора (Linux, счётчик ядра): замер на каждый шаг; шаг без ожидания не длиннее шага
    if (h.cpuWait) {
      assert.equal(h.cpuWait.n, h.stepMs.n);
      assert.equal(h.stepRunMs.n, h.stepMs.n);
      assert.ok(h.stepRunMs.p50 <= h.stepMs.p50 && h.stepRunMs.max <= h.stepMs.max, `без ожидания ${JSON.stringify(h.stepRunMs)} против ${JSON.stringify(h.stepMs)}`);
      assert.ok(Number.isInteger(h.cpuWait.steps) && h.cpuWait.steps >= 0 && h.cpuWait.steps <= h.cpuWait.n && h.cpuWait.maxMs >= 0);
    } else {
      assert.equal(h.stepRunMs, null, "нет счётчика ядра — нет и шага без ожидания");
    }
    const probe = cpuWaitReader();
    probe?.close();
    assert.equal(probe !== null, h.cpuWait !== null, "счётчик есть у процесса — есть и у цикла");
    // порог 2 мс — в живом стрессе после прогрева (director-stress.mjs); здесь 2 с холодного старта (JIT, первый срез)
    assert.ok(h.lateMs.p99 < budget(40), `опоздание тика p99 ${h.lateMs.p99} мс`);
    if (process.env.DIRECTOR_TEST_VERBOSE) console.log("director-host", JSON.stringify({ step: h.stepMs, observe: h.observeMs, loop: h.loopMs, late: h.lateMs, rtt: h.rttMs }));
    assert.ok(h.rttMs.p50 < budget(50), `кадр туда-обратно p50 ${h.rttMs.p50} мс`);
    assert.ok(h.engine.entities >= 10, "личности у Системы A");

    // назад в CLEAN RUN: Директор выключается, мобов снимает плагин, кадры прекращаются
    const back = await app.control("control.mode", { mode: "clean" });
    assert.equal(back.ok, true);
    assert.ok(await until(() => service.director.active === false), "Директор выключился");
    assert.equal(plugin.st.mobs.size, 0);
    assert.equal(plugin.st.endAll, 1);
    const frames = plugin.st.frames;
    await sleep(600);
    assert.equal(plugin.st.frames, frames, "в CLEAN RUN кадров нет");
    const refused = await app.control("control.director", { op: "clear" });
    assert.equal(refused.reason, "clean_mode", "в clean control.director отсекается ещё до сервиса Директора");
    assert.ok(p.logs.some((l) => l.includes("Директор: выключен (CLEAN RUN)")));

    // снова show: новая сцена, матрица контрмер прежняя
    await sleep(1100);
    assert.equal((await app.control("control.mode", { mode: "show" })).ok, true);
    assert.ok(await until(() => plugin.st.mobs.size >= 10, 10_000));
    assert.equal(service.director.counts.activations, 2);
  } finally {
    await p.close();
  }
});

test("LLM висит: цикл Директора не ждёт, реплики фолбэком к дедлайну, тайм-аут клиента не задевает тик", async () => {
  // «провайдер» ollama, который принимает запросы и никогда не отвечает
  const hung = [];
  const llm = http.createServer((req, res) => {
    req.resume();
    hung.push(res);
  });
  await new Promise((r) => llm.listen(0, "127.0.0.1", r));
  const p = await startPair({
    SHOW_DIRECTOR_SEED: "svc-director-hung-llm",
    CE_LLM_PROVIDER: "ollama",
    CE_LLM_BASE_URL: `http://127.0.0.1:${llm.address().port}`,
    CE_LLM_MODEL: "stub",
    SHOW_LLM_TIMEOUT_MS: "2000",
    SHOW_LLM_DEADLINE_MS: "300",
  });
  const { plugin, service, app, seen } = p;
  try {
    assert.equal((await app.control("control.mode", { mode: "show" })).ok, true);
    assert.ok(await until(() => service.director.active));
    const loops0 = service.director.live.stats.ticks;
    const t0 = Date.now();
    // первая же реплика (появление моба) идёт в LLM; ответа нет — к дедлайну звучит фолбэк
    assert.ok(await until(() => service.director.engine.counters.llmLate >= 1, 10_000), "запрос к LLM ушёл и не дождался дедлайна");
    assert.ok(await until(() => (service.director.cfg.llm.stats().timeouts ?? 0) >= 1, 6000), "клиент LLM оборвал запрос по тайм-ауту");
    await sleep(1000);
    const elapsed = Date.now() - t0;
    const loops = service.director.live.stats.ticks - loops0;
    const s = (await p.state()).directorHost;
    const e = s.engine;
    assert.ok(hung.length >= 1, "запросы дошли до провайдера");
    assert.ok(e.llmRequests >= 1);
    assert.equal(e.llmLines, 0, "от висящего LLM реплик нет");
    assert.ok(e.fallback >= e.llmLate, `фолбэк вместо каждой опоздавшей реплики (${e.fallback} ≥ ${e.llmLate})`);
    assert.ok(seen.some((m) => m.t === "persona.update" && m.d.source === "fallback" && m.d.line), "реплика фолбэка дошла до оверлея");
    // цикл: 20 Гц без провалов, пока запрос висит (дедлайн 300 мс, тайм-аут клиента 2 с — всё внутри окна замера)
    const hz = (loops / elapsed) * 1000;
    // 20 Гц ± 3 в замере; в общем прогоне — лишь «цикл не встал» (ниже 10 Гц он бы ждал LLM)
    assert.ok(hz > (PERF ? 17 : 10) && hz < 23, `частота цикла ${hz.toFixed(1)} Гц`);
    assert.ok(s.lateMs.p99 < budget(40), `опоздание тика p99 ${s.lateMs.p99} мс`);
    if (process.env.DIRECTOR_TEST_VERBOSE) console.log("director-host hung llm", JSON.stringify({ hz, loop: s.loopMs, late: s.lateMs }));
    // не порог времени, а суть: цикл ни разу не ждал LLM (её дедлайн — 300 мс)
    assert.ok(s.lateMs.max < 280, `худшее опоздание ${s.lateMs.max} мс — меньше дедлайна LLM`);
    assert.ok(s.loopMs.p99 < budget(15), `цикл p99 ${s.loopMs.p99} мс`);
    assert.equal(s.counts.errors, 0, `ошибок нет (${s.lastError})`);
    assert.ok(plugin.st.mobs.size >= 10, "сцена живёт, пока LLM молчит");
    assert.ok(s.llm && s.llm.provider === "ollama" && s.llm.timeouts >= 1, "статистика клиента LLM в /api/v1/state");
  } finally {
    await p.close();
    for (const res of hung) res.destroy();
    llm.closeAllConnections();
    await new Promise((r) => llm.close(r));
  }
});

/** Таймеры под рукой теста: срок дедлайна LLM наступает, когда тест скажет. */
function manualTimers() {
  const due = new Map();
  let next = 1;
  return {
    due,
    setTimeout: (fn, ms) => (due.set(next, { fn, ms }), next++),
    clearTimeout: (id) => due.delete(id),
    fire() {
      const all = [...due.values()];
      due.clear();
      for (const t of all) t.fn();
    },
  };
}

test("Профиль охотников от LLM (M16): запрос не чаще profileSec и не в тике, JSON — в Директор, мусор и опоздание — прежний профиль", async () => {
  let t = 1_000_000;
  const now = () => t;
  const timers = manualTimers();
  const calls = [];
  let reply = () => Promise.resolve({ ok: true, text: JSON.stringify({ ...DEFAULT_PROFILE, aggression: 0.8, menaceThreshold: 0.7, branches: ["check_hideouts"] }) });
  const llm = { ready: () => true, complete: (req) => (calls.push(req), reply()), stats: () => ({ provider: "stub" }) };
  const published = [];
  const logs = [];
  const host = new DirectorHost({
    upstream: { open: false, world: null, control: async () => ({ ok: false, reason: "closed" }) },
    mode: () => "show",
    publish: (type, d) => published.push({ type, d }),
    cfg: { llm, profileSec: 60, style: "alien" },
    log: (l) => logs.push(l),
    now,
    timers,
  });
  const flush = () => new Promise((r) => setImmediate(r));
  host.active = true;
  host.state();
  assert.equal(calls.length, 0, "пока нет среза (Директора) — профиль не спрашивают");

  const dir = new AIDirector({ seed: "svc-tuner", grid: new Grid(48, 48), spawn: () => null, style: "alien" });
  host.live.dir = dir;
  const before = dir.alien.profile;
  host.state();
  assert.equal(host.tuner.state().stats.asked, 1, "первый опрос — запрос назначен");
  assert.equal(calls.length, 0, "сам вызов LLM — уже вне опроса (микрозадача)");
  assert.equal(dir.alien.profile, before, "ответ не применяется в том же опросе: запрос асинхронный");
  await flush();
  assert.equal(calls.length, 1);
  assert.ok(!/death|смерт/i.test(calls[0].user), "смерти игрока в запрос не попадают");
  host.state();
  assert.equal(dir.alien.profile.aggression, 0.8);
  assert.equal(dir.alien.profile.menaceThreshold, 0.7);
  assert.deepEqual([...dir.alien.profile.branches], [], "ветка без доказанной привычки не открылась");
  assert.equal(dir.externalProfile, true, "правила Директора больше не перезаписывают профиль LLM");
  assert.ok(logs.some((l) => l.includes("профиль охотников от LLM")));
  const st = published.findLast((m) => m.type === "director.state").d;
  assert.equal(st.tuner.stats.accepted, 1, "состояние настройщика уходит с director.state");
  assert.equal(st.style, "alien");
  host.state();
  assert.equal(calls.length, 1, "раньше profileSec — без нового запроса");

  // мусор вместо JSON: профиль прежний, причина в счётчиках
  t += 60_000;
  reply = () => Promise.resolve({ ok: true, text: "агрессия: высокая, иди к нему" });
  host.state();
  await flush();
  host.state();
  assert.equal(calls.length, 2);
  assert.equal(dir.alien.profile.aggression, 0.8);
  assert.equal(host.tuner.state().stats.rejected, 1);
  // ключ вне схемы и число вне границ: ответ целиком отклонён или обрезан, но не управляет мобом
  t += 60_000;
  reply = () => Promise.resolve({ ok: true, text: JSON.stringify({ ...DEFAULT_PROFILE, aggression: 7, branches: [], target: { x: 1, z: 2 } }) });
  host.state();
  await flush();
  host.state();
  assert.equal(dir.alien.profile.aggression, 0.8, "лишний ключ (target) — ответ отклонён");
  assert.equal(host.tuner.state().stats.rejected, 2);

  // LLM висит: дедлайн срабатывает, запрос снят, профиль прежний, следующий — через период
  t += 60_000;
  reply = () => new Promise(() => {});
  host.state();
  await flush();
  assert.equal(host.tuner.state().inFlight, true);
  host.state();
  await flush();
  assert.equal(calls.length, 4, "пока запрос в полёте — второго нет");
  timers.fire();
  assert.equal(host.tuner.state().inFlight, false);
  assert.equal(host.tuner.state().stats.late, 1);
  assert.equal(dir.alien.profile.aggression, 0.8);

  // отряды (horde) — охотников нет, LLM о профиле не спрашивают
  t += 60_000;
  host.live.dir = new AIDirector({ seed: "svc-tuner-horde", grid: new Grid(48, 48), spawn: () => null, style: "horde" });
  host.state();
  assert.equal(calls.length, 4);
  assert.equal(host.status().tuner.stats.asked, 4);
  assert.equal(host.status().style, "alien");
});

/** Хост без моста: «плагин» на связи, SHOW MODE, мир есть; кадры и срезы подтверждать некому. */
function bareHost(cfg, extra = {}) {
  const logs = [];
  const entities = new Map([[7, { id: 7, type: "player", x: 0.5, y: 64, z: 0.5, yaw: 0, hp: 20, maxHp: 20, flags: 0 }]]);
  const host = new DirectorHost({
    upstream: { open: true, world: { ready: true, entities, tick: 1 }, control: async () => ({ ok: false, reason: "closed" }) },
    mode: () => "show",
    publish: () => {},
    cfg,
    log: (l) => logs.push(l),
    ...extra,
  });
  return { host, logs };
}

test("Прогрев до первого показа: на сцену Директор выходит прогретым, порциями; ошибка прогрева показу не мешает", async () => {
  const a = bareHost({ warmupSteps: 300, seed: "svc-warm" });
  a.host.start();
  try {
    assert.equal(a.host.ready(), false, "пока идёт прогрев — не на сцене");
    assert.deepEqual(a.host.status().warmup, { steps: 0, of: 300 });
    let free = 0;
    const busy = setInterval(() => free++, 1);
    assert.ok(await until(() => a.host.active), "после прогрева — на сцене");
    clearInterval(busy);
    assert.ok(free >= 3, `цикл событий между порциями свободен (${free})`);
    assert.equal(a.host.status().warmup.steps, 300);
    assert.ok(a.logs.findIndex((l) => l.includes("прогрет (300 шагов")) < a.logs.findIndex((l) => l.includes("включён (SHOW MODE)")), a.logs.join(" | "));
    assert.equal(a.host.live.stats.ticks, 0, "счётчики показа — без прогрева");
    assert.equal(a.host.counts.errors, 0);
  } finally {
    a.host.stop();
  }

  const b = bareHost({ warmupSteps: 300 });
  b.host.start();
  try {
    b.host.warmup.slice = () => {
      throw new Error("сломан");
    };
    assert.ok(await until(() => b.host.active), "показ начался и без прогрева");
    assert.equal(b.host.lastError, "сломан");
    assert.ok(b.logs.some((l) => l.includes("прогрев не удался (сломан)")));
  } finally {
    b.host.stop();
  }

  const c = bareHost({ warmupSteps: 1e6 });
  c.host.start();
  await sleep(20);
  c.host.stop();
  const steps = c.host.status();
  assert.equal(steps.warmup, null, "остановка обрывает прогрев");
  await sleep(20);
  assert.equal(c.host.active, false);
});

test("Без LLM профиль ведут правила Директора; привычки и профиль переходят в следующий show", () => {
  const host = new DirectorHost({
    upstream: { open: false, world: null, control: async () => ({ ok: false }) },
    mode: () => "clean",
    publish: () => {},
    cfg: { noLook: [{ x: 100, z: 100, r: 8 }] },
  });
  assert.equal(host.tuner.enabled, false);
  assert.equal(host.live.style, "alien");
  assert.deepEqual(host.live.noLook, [{ x: 100, z: 100, r: 8 }], "зоны без взгляда дошли до живого Директора");
  const dir = new AIDirector({ seed: "svc-carry", grid: new Grid(48, 48), spawn: () => null, style: "alien" });
  host.live.dir = dir;
  host.active = true;
  host.state();
  assert.equal(dir.externalProfile, false, "без LLM внешний профиль не ставится");
  dir.alien.habits.counts.hide_spot = 5;
  dir.alien.setProfile({ ...DEFAULT_PROFILE, aggression: 0.65 }, "rules");
  host.deactivate("тест");
  assert.equal(host.live.dir, null, "новая сцена");
  assert.equal(host.live.profile.aggression, 0.65, "профиль перешёл");
  assert.equal(host.live.habits.counts.hide_spot, 5, "привычки перешли");
});
