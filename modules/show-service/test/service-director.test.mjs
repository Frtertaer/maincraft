/**
 * ИИ-Директор сквозь сервис (SHOW_DIRECTOR=1): сервис настоящий, вместо сервера Paper — двойник плагина, который
 * исполняет кадры control.director. Без SHOW_SERVICE_BIN — сервис на Node, Директор у него внутри; с ним — на Rust,
 * Директор — отдельный процесс под присмотром. Снаружи разницы нет, кроме `directorHost.process` в GET /state; что
 * бывает только с процессом (упал, осиротел, не запустился), — в тестах в конце.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync } from "node:fs";
import { issueToken } from "../../bridge/src/token.js";
import { BridgeClient } from "../../bridge/src/client.js";
import { cpuWaitReader } from "../src/cpu-wait.js";
import { startService } from "../harness/start.mjs";
import { fakePaper } from "./fixtures/fake-paper.mjs";

// Пороги времени: жёсткие — только в замере (npm run test:perf, по одному файлу, MAINCRAFT_PERF=1); в общем
// параллельном прогоне npm test — запас ×10, чтобы ловить поломку, а не соседей по ядрам (внешний критик, раунд 0).
const PERF = process.env.MAINCRAFT_PERF === "1";
const budget = (ms) => (PERF ? ms : ms * 10);

const BRIDGE_SECRET = "director-test-bridge-secret-0123456789-abcd";
const API_SECRET = "director-test-api-secret-0123456789-abcdefgh";
const OWN_PROCESS = process.env.SHOW_SERVICE_BIN ? {} : { skip: "Директор отдельным процессом — только у сервиса на Rust (SHOW_SERVICE_BIN)" };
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

const settings = (plugin, more = {}) => ({
  SHOW_API_SECRET: API_SECRET,
  SHOW_BRIDGE_URL: plugin.srv.url,
  MAINCRAFT_BRIDGE_SECRET: BRIDGE_SECRET,
  SHOW_HTTP_PORT: "0",
  SHOW_DIRECTOR: "1",
  SHOW_DIRECTOR_SEED: "svc-director-test",
  SHOW_DIRECTOR_STRESS: "12",
  SHOW_DIRECTOR_MAX_ALIVE: "20",
  ...more,
});

/** Плагин, сервис с Директором, оверлей и консоль владельца; Директор прогрет, режим — CLEAN RUN. */
async function startPair(more = {}) {
  const plugin = await fakePaper(BRIDGE_SECRET);
  const logs = [];
  const service = await startService(settings(plugin, more), { log: (l) => logs.push(l) });
  const exp = Math.floor(Date.now() / 1000) + 600;
  const seen = []; // всё, что пришло на оверлей; at — когда, мс
  const overlay = new BridgeClient({
    url: service.url,
    token: issueToken(API_SECRET, { role: "overlay", exp }),
    role: "overlay",
    onMessage: (m) => seen.push({ at: performance.now(), t: m.t, d: m.d }),
  });
  // консоль владельца: режим clean ↔ show меняет только роль operator
  const app = new BridgeClient({ url: service.url, token: issueToken(API_SECRET, { role: "operator", exp, sub: "owner-console" }), role: "operator" });
  overlay.start();
  app.start();
  const director = async () => (await service.state()).directorHost;
  const close = async () => {
    overlay.stop();
    app.stop();
    await service.close();
    await plugin.close();
  };
  const ready = async () => overlay.state === "open" && app.state === "open" && (await service.ready()) && (await director()).warmup?.ms !== undefined;
  if (!(await until(ready, 15_000))) {
    const state = JSON.stringify(await director());
    await close();
    throw new Error(`сервис не готов: ${state}; ${logs.join(" | ")}`);
  }
  return {
    plugin,
    service,
    overlay,
    app,
    seen,
    logs,
    director,
    of: (t) => seen.filter((m) => m.t === t),
    mode: (mode) => app.control("control.mode", { mode }),
    /** Идентификатор процесса Директора — последнего запущенного (сервис на Rust). */
    pid: () => Number(/^Директор: процесс (\d+) запущен$/.exec(logs.findLast((l) => /процесс \d+ запущен/.test(l)))?.[1]),
    close,
  };
}

/** Процесс есть (и не зомби). */
const alive = (pid) => existsSync(`/proc/${pid}/exe`);

test("Директор сервиса: в CLEAN RUN молчит; SHOW MODE — срез, кадры, мобы, director.state и карточки вниз; назад в clean — сцена снята", async () => {
  // подписи проверяются ниже; по умолчанию они выключены (эфир)
  const p = await startPair({ SHOW_DIRECTOR_LABELS: "1" });
  const { plugin, service, app } = p;
  try {
    await sleep(400);
    let h = await p.director();
    assert.equal(h.enabled, true);
    assert.equal(h.active, false, "CLEAN RUN: Директор выключен");
    assert.equal(plugin.st.frames + plugin.st.terrains, 0, "в CLEAN RUN ни одной команды Директора плагину");
    assert.equal(h.loopMs, null, "цикл Директора в clean не работает (только счёт опозданий)");

    assert.equal((await p.mode("show")).ok, true);
    assert.ok(await until(async () => (await service.mode()) === "show"));
    assert.ok(await until(() => plugin.st.mobs.size >= 10, 10_000), `мобов Директора у плагина: ${plugin.st.mobs.size}`);
    // снизу командовать мобами Директора нельзя: он у сервиса
    const own = await app.control("control.director", { op: "clear" });
    assert.deepEqual({ ok: own.ok, reason: own.reason }, { ok: false, reason: "service_director" });

    assert.ok(await until(() => p.of("director.state").some((m) => m.d.alive >= 10)), "director.state дошёл до оверлея");
    const ids = new Set(plugin.st.mobs.keys());
    const cards = () => p.of("persona.update").filter((m) => ids.has(m.d.entityId));
    assert.ok(await until(() => cards().length > 0), "карточка личности с id сущности мира");
    const card = cards()[0].d;
    assert.equal(typeof card.name, "string");
    assert.ok(card.badge, "архетип на карточке");
    assert.ok(await until(() => p.of("persona.update").some((m) => m.d.line && m.d.source === "fallback")), "реплика моба (без LLM — фолбэк) дошла до оверлея");
    const spoken = p.of("persona.update").find((m) => m.d.line).d.line;
    const { events } = await service.get("/api/v1/events?limit=500");
    assert.ok(events.some((e) => e.t === "persona.update" && e.d.line === spoken), "реплика — и в журнале событий");
    assert.ok(!events.some((e) => e.t === "director.state"), "состояние 4 Гц журнал не забивает");
    await sleep(2500); // не меньше двух отчётов процесса Директора (раз в секунду)

    h = await p.director();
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
    // порог 2 мс — в живом стрессе после прогрева (director-stress.mjs); здесь первые секунды на сцене
    assert.ok(h.lateMs.p99 < budget(40), `опоздание тика p99 ${h.lateMs.p99} мс`);
    if (process.env.DIRECTOR_TEST_VERBOSE) console.log("service-director", JSON.stringify({ step: h.stepMs, observe: h.observeMs, loop: h.loopMs, late: h.lateMs, rtt: h.rttMs }));
    assert.ok(h.rttMs.p50 < budget(50), `кадр туда-обратно p50 ${h.rttMs.p50} мс`);
    assert.ok(h.engine.entities >= 10, "личности у Системы A");

    // назад в CLEAN RUN: Директор выключается, мобов снимает плагин, кадры прекращаются
    assert.equal((await p.mode("clean")).ok, true);
    assert.ok(await until(async () => (await p.director()).active === false), "Директор выключился");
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
    assert.equal((await p.mode("show")).ok, true);
    assert.ok(await until(() => plugin.st.mobs.size >= 10, 10_000));
    assert.ok(await until(async () => (await p.director()).counts.activations === 2), "вторая сцена того же Директора");
  } finally {
    await p.close();
  }
});

test("LLM висит: цикл Директора не ждёт, реплики фолбэком к дедлайну, тайм-аут клиента не задевает тик", async () => {
  // «провайдер» ollama, который принимает запросы и никогда не отвечает
  const hung = [];
  const llm = createServer((req, res) => {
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
  try {
    assert.equal((await p.mode("show")).ok, true);
    // первая же реплика (появление моба) идёт в LLM; ответа нет — к дедлайну звучит фолбэк
    assert.ok(await until(() => hung.length > 0, 10_000), "запрос дошёл до провайдера");
    const first = p.seen.length;
    assert.ok(await until(async () => (await p.director()).engine.llmLate >= 1, 10_000), "запрос к LLM не дождался дедлайна");
    assert.ok(await until(async () => (await p.director()).llm.timeouts >= 1, 6000), "клиент LLM оборвал запрос по тайм-ауту");
    await sleep(1500);
    const h = await p.director();
    const e = h.engine;
    assert.ok(e.llmRequests >= 1);
    assert.equal(e.llmLines, 0, "от висящего LLM реплик нет");
    assert.ok(e.fallback >= e.llmLate, `фолбэк вместо каждой опоздавшей реплики (${e.fallback} ≥ ${e.llmLate})`);
    assert.ok(p.of("persona.update").some((m) => m.d.source === "fallback" && m.d.line), "реплика фолбэка дошла до оверлея");
    // цикл: 20 Гц без провалов, пока запрос висит (дедлайн 300 мс, тайм-аут клиента 2 с — всё внутри окна замера);
    // счёт тиков — из director.state, время — когда сообщение пришло
    const states = p.seen.slice(first).filter((m) => m.t === "director.state");
    const [from, to] = [states[0], states.at(-1)];
    const hz = ((to.d.stats.ticks - from.d.stats.ticks) / (to.at - from.at)) * 1000;
    // 20 Гц ± 3 в замере; в общем прогоне — лишь «цикл не встал» (ниже 10 Гц он бы ждал LLM)
    assert.ok(hz > (PERF ? 17 : 10) && hz < 23, `частота цикла ${hz.toFixed(1)} Гц`);
    assert.ok(h.lateMs.p99 < budget(40), `опоздание тика p99 ${h.lateMs.p99} мс`);
    if (process.env.DIRECTOR_TEST_VERBOSE) console.log("service-director hung llm", JSON.stringify({ hz, loop: h.loopMs, late: h.lateMs }));
    // не порог времени, а суть: цикл ни разу не ждал LLM (её дедлайн — 300 мс)
    assert.ok(h.lateMs.max < 280, `худшее опоздание ${h.lateMs.max} мс — меньше дедлайна LLM`);
    assert.ok(h.loopMs.p99 < budget(15), `цикл p99 ${h.loopMs.p99} мс`);
    assert.equal(h.counts.errors, 0, `ошибок нет (${h.lastError})`);
    assert.ok(p.plugin.st.mobs.size >= 10, "сцена живёт, пока LLM молчит");
    assert.ok(h.llm.provider === "ollama" && h.llm.timeouts >= 1, "статистика клиента LLM в /api/v1/state");
  } finally {
    await p.close();
    for (const res of hung) res.destroy();
    llm.closeAllConnections();
    await new Promise((r) => llm.close(r));
  }
});

test("Процесс Директора упал: сервис, оверлеи и команды живы; новый процесс убирает брошенных мобов и ведёт сцену", OWN_PROCESS, async () => {
  const p = await startPair();
  const { plugin, service, overlay } = p;
  const director = [p.pid()];
  try {
    assert.equal((await p.mode("show")).ok, true);
    assert.ok(await until(() => plugin.st.mobs.size >= 10, 10_000));
    assert.deepEqual((await p.director()).process, { running: true, restarts: 0, link: "open" });
    const left = [...plugin.st.mobs.keys()];

    process.kill(director[0], "SIGKILL");
    const down = await until(async () => {
      const h = await p.director();
      return h.process.running ? null : h;
    });
    assert.deepEqual(down, { enabled: true, active: false, lastError: "процесс завершился (сигнал 9)", process: { running: false, restarts: 1, link: null } });
    assert.equal(await service.link(), "open", "связь с плагином — у сервиса своя");

    const back = await until(async () => {
      const h = await p.director();
      return h.active && h.director.alive >= 10 ? h : null;
    }, 15_000);
    assert.deepEqual(back?.process, { running: true, restarts: 1, link: "open" });
    assert.ok(await until(() => !left.some((id) => plugin.st.mobs.has(id))), "мобов прежнего процесса снял новый");
    const from = p.seen.length;
    assert.ok(await until(() => p.seen.slice(from).some((m) => m.t === "director.state" && m.d.alive >= 10)), "director.state снова идёт");
    assert.equal(overlay.stats.connects, 1, "оверлей не переподключался");
    assert.ok(p.logs.includes("Директор: процесс завершился (сигнал 9), новый запуск через 1 с"), p.logs.join(" | "));
    director.push(p.pid());
  } finally {
    await p.close();
  }
  assert.notEqual(director[0], director[1]);
  assert.deepEqual(director.filter(alive), [], "после остановки сервиса процессов Директора нет");
});

test("Сервис убит без прощания: процесс Директора завершается сам, мобами больше никто не командует", OWN_PROCESS, async () => {
  const plugin = await fakePaper(BRIDGE_SECRET);
  const logs = [];
  try {
    const service = await startService(settings(plugin), { log: (l) => logs.push(l) });
    const started = await until(() => logs.map((l) => /^Директор: процесс (\d+) запущен$/.exec(l)?.[1]).find(Boolean));
    assert.ok(alive(started), "процесс Директора работает");
    assert.ok(await until(() => plugin.srv.hub.clients.size === 2), "у плагина две сессии: сервиса и Директора");
    process.kill(service.pid, "SIGKILL");
    assert.ok(await until(() => !alive(started)), "процесс Директора не остался сиротой");
    assert.ok(await until(() => plugin.srv.hub.clients.size === 0));
  } finally {
    await plugin.close();
  }
});

test("Директора запустить не на чем: сервис не стартует и говорит, чего не хватает", OWN_PROCESS, async () => {
  const plugin = { srv: { url: "ws://127.0.0.1:9/bridge" } };
  await assert.rejects(
    startService(settings(plugin, { SHOW_DIRECTOR_NODE: "/нет/такого/node" })),
    /Директор: не запускается \/нет\/такого\/node \(ENOENT\) — нужен Node 22, путь к нему — SHOW_DIRECTOR_NODE$/,
  );
});
