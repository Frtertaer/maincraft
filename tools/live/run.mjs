#!/usr/bin/env node
// Стенд живых прогонов на настоящем Paper. По умолчанию бот начинает в новом мире с пустыми руками.
//   node tools/live/run.mjs --seeds 1001,1002 --minutes 90 --lanes 2 --goal nether60
//   node tools/live/run.mjs --from-stage iron --count 3        продолжить с честных сохранений, до которых бот дошёл сам
// Вещей, телепортов и команд стенд не выдаёт: другого старта, кроме этих двух, нет.
// Итог: <out>/summary.md, summary.json и каталог на каждый прогон (result.json, bot.log, console.log, trace.jsonl).
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Paper } from "./lib/paper.mjs";
import { LADDER, best, title } from "./lib/ladder.mjs";
import { tracesOf } from "./lib/honesty.mjs";
import { SAVE_AFTER, libraryDir, listSaves, openSave, takeSave } from "./lib/saves.mjs";
import { readRules } from "./lib/rules.mjs";
import { renderSummary, whyStuck } from "./lib/report.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const args = Object.fromEntries(
  process.argv.slice(2).join(" ").split(/(?:^|\s)--/).filter(Boolean).map((s) => {
    const [k, ...v] = s.trim().split(/[\s=]+/);
    return [k, v.length ? v.join(" ") : true];
  })
);
for (const k of ["stage", "kit", "armor", "checkpoint", "cache"]) if (args[k] && args[k] !== "fresh") throw new Error(`--${k} больше нет: стенд ничего не выдаёт. Старт с пустых рук или --from-stage / --from из честных сохранений`);
const opt = {
  seeds: String(args.seeds || "1001,1002").split(",").map((s) => s.trim()).filter(Boolean),
  from: args.from ? String(args.from).split(",") : null, // конкретные сохранения библиотеки
  fromStage: args["from-stage"] ? String(args["from-stage"]) : null, // сохранения после этого этапа бота
  count: Number(args.count || 0),
  bot: args.bot ? String(args.bot) : null, // legacy | utility — планировщики старого clear-run.js, только для сравнения
  entry: args.entry ? String(args.entry) : null, // любой другой бот: файл внутри agent/
  cmd: String(args.cmd || "node bot/src/main.js"),
  difficulty: String(args.difficulty || "normal"),
  oneLife: !!args["one-life"], // первая смерть = провал при любой сложности
  hardcore: !!args.hardcore, // настоящий хардкор: hardcore=true в server.properties, сложность hard, одна жизнь
  control: !!args.control, // контрольные сиды из control-seeds.json: на них не отлаживают, по ним считают итог
  minutes: Number(args.minutes || 90),
  lanes: Number(args.lanes || Math.max(1, Math.floor(os.cpus().length / 2))),
  port: Number(args.port || 25610),
  view: Number(args.view || 10), // меньше обычной игры — прогон незачётный
  sim: Number(args.sim || 10),
  deaths: Number(args.deaths || 0), // 0 — смерть не останавливает прогон
  goal: String(args.goal || "dragon"),
  heap: Number(args.heap || 2600),
  botHeap: Number(args["bot-heap"] || 3072),
  agent: path.resolve(String(args.agent || path.join(ROOT, "agent"))), // другой каталог agent/ — для сравнения версий
  template: path.resolve(String(args.template || path.join(ROOT, "server-lane2"))),
  out: path.resolve(String(args.out || path.join(ROOT, "logs", "live", new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)))),
  saves: args["no-saves"] ? null : libraryDir(args.saves === true ? null : args.saves), // куда складывать честные сохранения
  label: String(args.label || ""),
  keepWorld: !!args["keep-world"],
  rate: Number(args.rate || 20), // тактов в секунду: быстрее 20 только для отладки, в зачёт такой прогон не идёт (боту от этого труднее, а не легче)
};
if (!LADDER.some((l) => l.id === opt.goal)) throw new Error(`нет вехи ${opt.goal}; есть: ${LADDER.map((l) => l.id).join(", ")}`);
if (opt.hardcore) Object.assign(opt, { difficulty: "hard", oneLife: true });
if (opt.oneLife) opt.deaths = 1;
if (opt.control) opt.seeds = JSON.parse(fs.readFileSync(path.join(ROOT, "tools/live/control-seeds.json"), "utf8")).seeds.slice(0, opt.count || 20).map(String);
if (!(opt.rate >= 20)) throw new Error("медленнее 20 тактов в секунду нельзя: это дало бы боту лишнее время");
opt.mode = `${opt.hardcore ? "hardcore" : `${opt.difficulty}${opt.oneLife ? ", одна жизнь" : ""}`}${opt.rate !== 20 ? `, ускорено до ${opt.rate}` : ""}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const say = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const git = (...a) => { try { return execFileSync("git", a, { cwd: ROOT, encoding: "utf8" }).trim(); } catch { return ""; } };
const version = { commit: git("rev-parse", "HEAD") || "unknown", dirty: !!git("status", "--porcelain", "--", "bot/src") };
const legacy = !!(opt.bot || opt.entry);

/** Что запускать: пустые руки на каждом сиде либо честные сохранения из библиотеки. */
function plan() {
  if (!opt.from && !opt.fromStage) return opt.seeds.map((seed) => ({ seed, save: null }));
  const all = listSaves(opt.saves || libraryDir(), { hardcore: opt.hardcore });
  if (opt.from) return opt.from.map((id) => { const save = all.find((s) => s.id === id); if (!save) throw new Error(`нет сохранения ${id}`); return { seed: save.seed, save }; });
  const bySeed = new Map(); // с одного сида берём последнее
  for (const s of all) if (s.stage === opt.fromStage && (!args.seeds || opt.seeds.includes(String(s.seed)))) bySeed.set(s.seed, s);
  const list = [...bySeed.values()].slice(opt.count ? -opt.count : 0);
  if (!list.length) throw new Error(`в библиотеке ${opt.saves} нет сохранений после этапа ${opt.fromStage} (${opt.mode})`);
  return list.map((save) => ({ seed: save.seed, save }));
}

// Старый бот пишет журналы и память рядом со своим src, поэтому каждому прогону — своя копия кода.
function botCopy(dir) {
  const dst = path.join(dir, "bot", "agent");
  fs.mkdirSync(dst, { recursive: true });
  for (const f of ["src", "config.json", "package.json"]) if (fs.existsSync(path.join(opt.agent, f))) fs.cpSync(path.join(opt.agent, f), path.join(dst, f), { recursive: true });
  fs.symlinkSync(fs.realpathSync(path.join(opt.agent, "node_modules")), path.join(dst, "node_modules"));
  fs.mkdirSync(path.join(dir, "bot", "logs"), { recursive: true });
  return dst;
}

function botCommand(dir, port, player) {
  // Договор с любым ботом: адрес, имя и каталог для своих журналов. Ни сид, ни каталог сервера боту не сообщаются.
  const env = { ...process.env, ...(opt.rate > 20 ? { DIG_CLOCK: "ticks" } : {}), MC_HOST: "127.0.0.1", MC_PORT: String(port), MC_USERNAME: player, LIVE_GOAL: opt.goal, LIVE_OUT: dir, ...(opt.hardcore ? { MC_HARDCORE: "1" } : {}) };
  delete env.JAVA_TOOL_OPTIONS;
  if (!legacy) return { cmd: "bash", argv: ["-c", `exec ${opt.cmd}`], env, cwd: ROOT };
  const big = String(6 * 3600 * 1000);
  Object.assign(env, {
    RUN_REPORTS_DIR: path.join(dir, "reports"), RUN_CHECKPOINTS_DIR: path.join(dir, "checkpoints"), RUN_NO_CHECKPOINT: "1",
    RUN_MAX_MS: String(opt.minutes * 60000 + 120000), CLEAR_MAX_MS: String(opt.minutes * 60000 + 120000),
    // судит стенд по событиям сервера: собственные дедлайны бота не должны обрывать прогон раньше
    RUN_SPLIT1_MS: big, RUN_SPLIT2_MS: big, RUN_SPLIT3_MS: big, RUN_SPLIT4_MS: big, RUN_SPLIT5_MS: big, RUN_SPLIT6_MS: big,
    RUN_STALL_MS: String(15 * 60000), RUN_MAX_DEATHS: String(opt.deaths || 999), RUN_TARGET: "full",
    CLEAR_PLANNER: opt.bot === "utility" ? "utility" : "", MC_SERVER_START: "/nonexistent",
  });
  return { cmd: process.execPath, argv: [`--max-old-space-size=${opt.botHeap}`, opt.entry || "src/clear-run.js"], env, cwd: botCopy(dir) };
}

/** Новые строки журнала бота с прошлого раза. */
function follow(file) {
  let at = 0;
  return () => {
    let size = 0;
    try { size = fs.statSync(file).size; } catch { return []; }
    if (size <= at) return [];
    const buf = Buffer.alloc(size - at);
    const fd = fs.openSync(file, "r");
    try { fs.readSync(fd, buf, 0, buf.length, at); } finally { fs.closeSync(fd); }
    const end = buf.lastIndexOf(10) + 1; // недописанную строку прочитаем в следующий раз
    at += end;
    return buf.subarray(0, end).toString("utf8").split("\n");
  };
}

const stops = new Set();
async function oneRun({ seed, save }, idx) {
  const id = save ? `from-${save.id}` : `fresh-${seed}`;
  const dir = path.join(opt.out, id);
  // каждый прогон с чистого листа: память бота или мир от прошлого запуска в том же каталоге были бы подсказкой
  for (const f of ["server", "save", "memory.json", "journal.jsonl", "bot.log", "trace.jsonl", "result.json", "console.log"]) fs.rmSync(path.join(dir, f), { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const port = opt.port + idx;
  const player = save?.player || "OpusBot"; // вещи и место в мире записаны на имя, с которым бот играл
  const paper = new Paper({ template: opt.template, dir: path.join(dir, "server"), port, seed, heapMb: opt.heap, view: opt.view, sim: opt.sim, difficulty: opt.difficulty, hardcore: opt.hardcore, player, rate: opt.rate });
  const link = save ? { id: save.id, stage: save.stage, commit: save.bot.commit, honest: save.honest, seconds: save.seconds, deaths: save.deaths } : null;
  const res = {
    id, seed, start: save ? save.id : "пустые руки", startStage: save?.stage || null, chain: save ? [...(save.chain || []), link] : [], continuous: !save,
    bot: legacy ? opt.entry || opt.bot : opt.cmd, version, mode: opt.mode, difficulty: opt.difficulty, oneLife: opt.oneLife, hardcore: opt.hardcore, control: opt.control, label: opt.label, goal: opt.goal,
    milestones: {}, deaths: [], lag: 0, commands: [], cheats: [], saves: [], honest: true, rate: opt.rate, rules: null, tps: null, pass: false, stop: null,
  };
  const foul = (what) => { if (!res.cheats.includes(what)) { res.cheats.push(what); say(`${id} НЕЧЕСТНО: ${what}`); } res.honest = false; };
  const trace = fs.createWriteStream(path.join(dir, "trace.jsonl"));
  let t0 = Date.now();
  let live = false;
  const at = () => Math.round(((Date.now() - t0) / 1000) * (opt.rate / 20)); // секунды игры
  let finish;
  const finished = new Promise((r) => (finish = r));
  stops.add(finish);
  const mark = (id2, src) => {
    if (!live || res.milestones[id2] != null) return;
    res.milestones[id2] = at();
    say(`${id} +${(at() / 60).toFixed(1)}m ${title(id2)} (${src})`);
    if (id2 === opt.goal) finish("GOAL");
  };
  let last = null;
  paper.on("advancement", (name) => {
    trace.write(`${JSON.stringify({ t: at(), adv: name })}\n`);
    const l = LADDER.find((x) => x.adv === name);
    if (l) mark(l.id, "достижение");
  });
  paper.on("death", (text) => {
    if (!live) return;
    res.deaths.push({ t: at(), text, pos: last?.pos, dim: last?.dim });
    trace.write(`${JSON.stringify({ t: at(), death: text, pos: last?.pos })}\n`);
    say(`${id} +${(at() / 60).toFixed(1)}m смерть: ${text}`);
    if (opt.deaths && res.deaths.length >= opt.deaths) finish("DEATHS");
  });
  paper.on("lag", () => live && (res.lag += 1));
  paper.on("exit", () => finish("SERVER_EXIT"));
  let child = null;
  const memoryFile = path.join(dir, "memory.json");
  try {
    let worlds = null;
    if (save) {
      const got = await openSave(save, path.join(dir, "save"));
      worlds = got.worlds;
      if (fs.existsSync(got.memory)) fs.copyFileSync(got.memory, memoryFile);
    }
    paper.prepare({ worlds });
    fs.rmSync(path.join(dir, "save"), { recursive: true, force: true });
    await paper.start();
    paper.cmd("save-all flush"); // мир на диске нужен, чтобы сверить гейм-правила
    await paper.waitFor(/^Saved the game/, 60000);
    res.rules = readRules({ dir: paper.dir, difficulty: opt.difficulty, hardcore: opt.hardcore, nbtFrom: path.join(ROOT, "agent") });
    if (res.rules.diff.length) say(`${id} НЕЗАЧЁТ, настройки не как в обычной игре: ${res.rules.diff.join("; ")}`);
    const { cmd, argv, env, cwd } = botCommand(dir, port, player);
    const logFile = path.join(dir, "bot.log");
    const out = fs.openSync(logFile, "w");
    paper.hurry();
    child = spawn(cmd, argv, { cwd, env, stdio: ["ignore", out, out] });
    t0 = Date.now();
    live = true;
    child.on("exit", (code) => finish(`BOT_EXIT ${code}`));
    const timer = setTimeout(() => finish("TIME"), (opt.minutes * 60000 * 20) / opt.rate);
    const news = follow(logFile);
    let n = 0;
    let netherSince = null;
    let clock = null;
    const keep = async (stage) => {
      if (!opt.saves || !res.honest || res.rules.diff.length || !(last?.hp > 0) || res.saves.some((s) => s.stage === stage)) return;
      const meta = {
        stage, seed, player, server: "Paper 1.21.1", mode: opt.mode, difficulty: opt.difficulty, hardcore: opt.hardcore, honest: true, rate: opt.rate, rules: res.rules.seen, parent: save?.id || null, chain: res.chain,
        seconds: at(), total: at() + (save ? save.total || save.seconds : 0), deaths: res.deaths.length, milestones: res.milestones, bot: { ...version, cmd: res.bot }, now: { pos: last.pos, dim: last.dim, hp: last.hp, items: res.last?.items },
      };
      try {
        const s = await takeSave({ paper, lib: opt.saves, meta, memoryFile, tmp: dir });
        res.saves.push({ id: s.id, stage, t: at(), bytes: s.bytes });
        say(`${id} +${(at() / 60).toFixed(1)}m сохранение ${s.id} (${(s.bytes / 1e6).toFixed(1)} МБ)`);
      } catch (e) { say(`${id} сохранение после ${stage} не вышло: ${e.message}`); }
    };
    const poll = (async () => {
      while (live) {
        const t = await paper.truth({ inventory: n % 4 === 0 }).catch(() => null);
        n += 1;
        if (t && live) {
          last = { ...last, ...t };
          trace.write(`${JSON.stringify({ t: at(), ...t })}\n`);
          if (t.dim === "the_nether") mark("nether", "измерение");
          netherSince = t.dim === "the_nether" && t.hp > 0 ? netherSince ?? at() : null;
          if (netherSince != null && at() - netherSince >= 60) mark("nether60", "измерение");
          if (t.gametime) {
            const now = { real: Date.now(), game: t.gametime };
            clock ??= { first: now, last: now, worst: opt.rate };
            if (now.real - clock.last.real > 55000) { clock.worst = Math.min(clock.worst, ((now.game - clock.last.game) * 1000) / (now.real - clock.last.real)); clock.last = now; }
            if (now.real > clock.first.real) res.tps = { mean: +(((now.game - clock.first.game) * 1000) / (now.real - clock.first.real)).toFixed(1), worst: +clock.worst.toFixed(1) };
          }
          if (t.gamemode != null && t.gamemode !== 0 && !(opt.hardcore && res.deaths.length)) foul(`режим игры ${t.gamemode}`);
          if (t.items) {
            res.last = { t: at(), pos: t.pos, dim: t.dim, hp: t.hp, food: t.food, items: Object.fromEntries(Object.entries(t.items.reduce((m, i) => ((m[i.id] = (m[i.id] || 0) + i.count), m), {}))) };
            for (const l of LADDER) if (l.truth?.(t)) mark(l.id, "инвентарь");
          }
        }
        for (const cmd2 of paper.meddling) foul(`команда стенда: ${cmd2}`);
        // конец этапа у бота — место для честного сохранения
        for (const line of news()) {
          const stage = /stage\.done .*?stage=(\w+)/.exec(line)?.[1];
          if (stage && SAVE_AFTER.includes(stage) && live) await keep(stage);
        }
        await sleep(Math.max(1000, 100000 / opt.rate));
      }
    })();
    res.stop = await finished;
    clearTimeout(timer);
    live = false;
    res.seconds = at();
    await Promise.race([poll, sleep(20000)]);
    // цель взята: с этого места пойдёт следующий кусок
    if (res.stop === "GOAL" && opt.goal !== "dragon" && !paper.closed) await keep(opt.goal);
  } catch (err) {
    res.stop = `STAND_ERROR ${err?.message || err}`;
    say(`${id} ошибка стенда: ${err?.stack || err}`);
  } finally {
    live = false;
    if (child && child.exitCode == null) {
      child.kill("SIGINT");
      await Promise.race([new Promise((r) => child.once("exit", r)), sleep(8000)]);
      if (child.exitCode == null) child.kill("SIGKILL");
    }
    await paper.stop().catch(() => {});
    trace.end();
  }
  // Честность проверяет сам стенд: права оператора, команды стенда и следы вмешательства в консоли сервера.
  try {
    const con = fs.readFileSync(path.join(dir, "server", "console.log"), "utf8");
    res.commands = [...new Set([...con.matchAll(/ issued server command: (\S+)/g)].map((m) => m[1]))];
    if (JSON.parse(fs.readFileSync(path.join(dir, "server", "ops.json"), "utf8") || "[]").length) foul("игрок получил права оператора");
    for (const c of paper.meddling) foul(`команда стенда: ${c}`);
    for (const c of tracesOf(con, player)) foul(c);
    fs.renameSync(path.join(dir, "server", "console.log"), path.join(dir, "console.log"));
  } catch (e) { foul(`консоль сервера не прочитана: ${e.message}`); }
  if (!res.honest && opt.saves) for (const s of res.saves) fs.rmSync(path.join(opt.saves, s.id), { recursive: true, force: true }); // нечестное в библиотеке не остаётся
  res.pass = res.stop === "GOAL" && res.honest && res.rules?.diff.length === 0;
  res.why = whyStuck(path.join(dir, "bot.log"));
  if (!opt.keepWorld) fs.rmSync(path.join(dir, "server"), { recursive: true, force: true });
  if (legacy) fs.rmSync(path.join(dir, "bot", "agent"), { recursive: true, force: true });
  fs.writeFileSync(path.join(dir, "result.json"), JSON.stringify(res, null, 1));
  say(`${id} ${res.pass ? "ПРОШЁЛ" : "не прошёл"} (${res.stop}${res.honest ? "" : ", НЕЧЕСТНО"}${res.rules?.diff.length ? ", НЕЗАЧЁТ по настройкам" : ""}), дошёл: ${best(res.milestones)?.title || "—"}, смертей ${res.deaths.length}, ${Math.round((res.seconds || 0) / 60)} мин, TPS ${res.tps?.mean ?? "?"} (худшая минута ${res.tps?.worst ?? "?"})`);
  return res;
}

const queue = plan().map((s, i) => [s, i]);
fs.mkdirSync(opt.out, { recursive: true });
if (opt.saves) fs.mkdirSync(opt.saves, { recursive: true });
say(`стенд: ${queue[0][0].save ? `с честных сохранений (${opt.fromStage || opt.from.join(", ")})` : "новый мир, пустые руки"}, цель ${opt.goal}, ${opt.mode}, бот ${legacy ? opt.entry || opt.bot : opt.cmd} ${version.commit.slice(0, 7)}${version.dirty ? "+правки" : ""}, прогонов ${queue.length}, полос ${opt.lanes}, до ${opt.minutes} мин`);
// остановка стенда гасит и ботов, и серверы, а сводка пишется по тому, что успели
for (const sig of ["SIGTERM", "SIGINT"]) process.once(sig, () => {
  queue.length = 0;
  for (const f of stops) f("STOPPED");
});
const results = [];
await Promise.all(
  Array.from({ length: Math.min(opt.lanes, queue.length) }, async (_, lane) => {
    await sleep(lane * 4000); // старты серверов не накладываются
    while (queue.length) {
      const [what, i] = queue.shift();
      results[i] = await oneRun(what, i);
    }
  })
);
fs.writeFileSync(path.join(opt.out, "summary.json"), JSON.stringify({ opt, version, results }, null, 1));
const md = renderSummary({ opt, version, results });
fs.writeFileSync(path.join(opt.out, "summary.md"), md);
console.log(`\n${md}`);
process.exit(0);
