/**
 * Разбор пауз кадра в замерах оверлея: чем был занят главный поток страницы и стоял ли в это время процессор хоста.
 *
 * Страница сообщает, когда были фризы и длинные задачи (window.__overlayResult.stalls); трасса Chromium — что
 * выполнял каждый поток и сколько это заняло по часам и по процессору; сторож (host-witness.mjs) — когда ядро
 * не работало. Пауза, которой без остановки ядра не было бы, — «пауза хоста»: о странице она ничего не говорит.
 * Окно, где все паузы такие, замеряется заново (steadyMeasure); пороги при этом не меняются — нужно целое
 * окно без единого фриза, а если его не вышло и с последней попытки, проверка красная.
 */
import { printCheck, printWarning } from "../../server-pack/scripts/checks.mjs";
import { stalledMs, startHostWitness } from "./host-witness.mjs";

/** Трасса: задачи потоков с процессорным временем, кадр и отрисовка, сборка мусора, шрифты, отметки страницы. */
const TRACE_CATEGORIES = ["devtools.timeline", "disabled-by-default-devtools.timeline", "v8", "blink.user_timing", "fonts"];
/** Отметка страницы в начале окна замера (BENCH_MARK в overlay-main.js). */
const BENCH_MARK = "overlay-bench";
const FREEZE_MS = 1000 / 30;
const LONG_TASK_MS = 50;
const MIN_FPS = 58;
/** Насколько неточно совпадают длина паузы и остановки ядра: сон сторожа и метка кадра. */
const SLACK_MS = 5;
const WINDOWS = 3;

const r1 = (v) => Math.round(v * 10) / 10;

/**
 * Записывать трассу и остановки ядер, пока идёт замер. Начинать до прогрева страницы: включение трассы само
 * занимает браузер на несколько миллисекунд.
 * @param {import("playwright").Browser} browser
 */
export async function recordStalls(browser) {
  const witness = await startHostWitness();
  await browser.startTracing(undefined, { categories: TRACE_CATEGORIES });
  let done = null;
  const finish = async () => {
    const trace = await browser.stopTracing();
    await witness.stop();
    return JSON.parse(trace.toString("utf8")).traceEvents;
  };
  return {
    /**
     * Остановить запись и объяснить паузы страницы.
     * @param {{freezes: {kind:string, at:number, ms:number}[], longTasks: {at:number, ms:number}[]}} stalls
     */
    async explain(stalls) {
      done ??= finish();
      return { ...explainStalls(stalls, { events: await done, gaps: witness.gaps }), cpus: witness.cpus, realtime: witness.realtime };
    },
    /** Остановить запись без разбора (замер не состоялся). */
    async stop() {
      done ??= finish();
      await done.catch(() => {});
    },
  };
}

/** Нарушения порогов кадра по результату страницы: профайлер кадров, длинные задачи, FPS. */
export function frameProblems(result) {
  const problems = [...result.problems];
  if (result.longTasks.count) problems.push(`long tasks: ${result.longTasks.count}`);
  if (result.frame.fps < MIN_FPS) problems.push(`FPS ${result.frame.fps.toFixed(2)} < ${MIN_FPS}`);
  return problems;
}

const threadKey = (e) => `${e.pid}:${e.tid}`;

/** Часы страницы и её главный поток по отметке в трассе: мс performance.now() → мкс трассы (CLOCK_MONOTONIC). */
function pageClock(events) {
  const mark = events.find((e) => e.name === BENCH_MARK && String(e.cat).includes("blink.user_timing"));
  const start = mark?.args?.startTime ?? mark?.args?.data?.startTime;
  if (typeof start !== "number") return null;
  return { main: threadKey(mark), toTrace: (at) => mark.ts + (at - start) * 1000, startedAt: start };
}

/** Самые долгие вложенные события задачи — от внешнего к внутреннему, пока каждое занимает хотя бы половину её времени. */
function heaviest(task, events) {
  const out = [];
  const inside = events
    .filter((e) => e !== task && e.ts >= task.ts && e.ts + e.dur <= task.ts + task.dur + 1 && e.dur >= task.dur / 2)
    .sort((a, b) => b.dur - a.dur);
  for (const e of inside) if (!/RunTask/.test(e.name) && !out.some((x) => x.name === e.name)) out.push(e);
  return out.slice(0, 3);
}

const cost = (e) => `${r1(e.dur / 1000)} мс (процессор ${e.tdur === undefined ? "?" : r1(e.tdur / 1000)})`;

/** Что делали потоки браузера в отрезке [from, from + ms·1000] мкс трассы: главный поток и занятые дольше половины паузы. */
function describeThreads(from, ms, { events, main, names }) {
  const to = from + ms * 1000;
  const tasks = events.filter((e) => /RunTask$/.test(e.name) && e.ts < to && e.ts + e.dur > from);
  const byThread = Map.groupBy(tasks, threadKey);
  const parts = [];
  for (const [key, list] of byThread) {
    const longest = list.reduce((a, b) => (b.dur > a.dur ? b : a));
    if (key !== main && longest.dur < ms * 500) continue;
    const inner = heaviest(longest, events.filter((e) => threadKey(e) === key));
    parts.push({ first: key === main, text: `${key === main ? "главный поток" : (names.get(key) ?? key)}: задача ${cost(longest)}${inner.length ? ` — ${inner.map((e) => `${e.name} ${cost(e)}`).join(" › ")}` : ""}` });
  }
  if (!parts.some((p) => p.first)) parts.push({ first: true, text: "главный поток: задач нет" });
  return parts.sort((a, b) => Number(b.first) - Number(a.first)).slice(0, 4).map((p) => p.text).join("; ");
}

/**
 * Причина каждой паузы окна замера.
 * @param {{freezes?: {kind:string, at:number, ms:number}[], longTasks?: {at:number, ms:number}[]}} stalls времена страницы
 * @param {{events: object[], gaps: {cpu:number, at:number, ms:number}[]}} evidence трасса и остановки ядер
 * @returns {{list: {kind:string, atS:number, ms:number, hostMs:number, host:boolean, text:string}[], gaps: object[], allHost: boolean}}
 *   allHost — паузы были, и каждую устроил хост
 */
export function explainStalls({ freezes = [], longTasks = [] } = {}, { events, gaps }) {
  const clock = pageClock(events);
  const spans = [...freezes, ...longTasks.map((t) => ({ kind: "task", ...t }))].sort((a, b) => a.at - b.at);
  if (!clock) return { list: spans.map((s) => ({ kind: s.kind, atS: null, ms: r1(s.ms), hostMs: 0, host: false, text: "в трассе нет отметки начала замера" })), gaps, allHost: false };
  const complete = events.filter((e) => e.ph === "X" && e.dur > 0);
  const names = new Map(events.filter((e) => e.ph === "M" && e.name === "thread_name").map((e) => [threadKey(e), e.args?.name]));
  const list = spans.map((s) => {
    const from = clock.toTrace(s.at);
    const span = { at: from / 1000, ms: s.ms };
    const hostMs = stalledMs(span, gaps);
    // без остановки ядра этой паузы не было бы: остаток короче фриза (или длинной задачи)
    const host = hostMs > 0 && s.ms - hostMs <= (s.kind === "task" ? LONG_TASK_MS : FREEZE_MS) + SLACK_MS;
    const cpus = [...new Set(gaps.filter((g) => g.at < span.at + span.ms && g.at + g.ms > span.at).map((g) => g.cpu))].sort((a, b) => a - b);
    const what = { interval: "фриз", work: "долгий кадр", task: "длинная задача" }[s.kind] ?? s.kind;
    const cpuText = hostMs > 0 ? `процессор хоста стоял ${r1(hostMs)} мс (ядра ${cpus.join(", ")})` : "процессор хоста не останавливался";
    return { kind: s.kind, atS: r1((s.at - clock.startedAt) / 1000), ms: r1(s.ms), hostMs: r1(hostMs), host, text: `${what} ${r1(s.ms)} мс на ${r1((s.at - clock.startedAt) / 1000)} с: ${cpuText}; ${describeThreads(from, s.ms, { events: complete, main: clock.main, names })}` };
  });
  return { list, gaps, allHost: list.length > 0 && list.every((s) => s.host) };
}

/** Паузы окна одной строкой: первые три с причинами и сколько ещё; работал ли сторож. */
export function describeStalls(stalls) {
  const more = stalls.list.length - 3;
  const list = stalls.list.slice(0, 3).map((s) => s.text).join(". ") + (more > 0 ? `. И ещё пауз: ${more}` : "");
  const watch = stalls.cpus ? `сторож: ядер ${stalls.cpus}${stalls.realtime ? " (реальное время)" : ""}, остановок ${stalls.gaps.length}` : "сторожа хоста нет";
  return `${list ? `${list} ` : ""}[${watch}]`;
}

/**
 * Замер, который хост не испортил. Окно повторяется, только если нарушены одни пороги кадра и каждую паузу в нём
 * устроил хост; последнее окно засчитывается как есть.
 * @param {string} title заголовок аннотаций
 * @param {() => Promise<{scenario:string, pass:boolean, timingOnly:boolean, stalls:{allHost:boolean, list:{text:string}[]}}>} measure одно окно
 * @returns {Promise<object>} последнее окно и windows — сколько их понадобилось, spoiled — чем испорчены прежние
 */
export async function steadyMeasure(title, measure, { windows = WINDOWS, warn = printWarning } = {}) {
  const spoiled = [];
  for (let i = 1; ; i++) {
    const r = await measure();
    if (r.pass || !r.timingOnly || !r.stalls.allHost || i >= windows) return { ...r, windows: i, spoiled };
    spoiled.push(r.stalls.list.map((s) => s.text));
    warn(title, `${r.scenario}: окно ${i} из ${windows} испортил хост, замер повторяется. ${describeStalls(r.stalls)}`);
  }
}

/** Итог сцены одной строкой: «ok  сцена» или «FAIL сцена — нарушения, цифры кадра и причины пауз» (в CI — ещё и аннотацией). */
export function printFrameVerdict(title, r) {
  const f = r.frame;
  const figures = `FPS ${f.fps.toFixed(2)}, кадров ${f.frames}, пропуски vsync ${f.dropped}, фризы ${f.freezes}, интервал max ${f.interval.max} мс, work P99 ${f.work.p99} / max ${f.work.max} мс, long tasks ${r.longTasks.count} (max ${r.longTasks.maxMs} мс)`;
  printCheck(title, r.scenario, r.pass, `${r.problems.join("; ")} [${figures}] ${describeStalls(r.stalls)}${r.windows > 1 ? ` [окон замера: ${r.windows}]` : ""}`);
}
