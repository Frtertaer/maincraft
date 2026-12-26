#!/usr/bin/env node
// Стенд живых прогонов: N сидов параллельно на настоящем Paper 1.21.1, старт с любого этапа.
//   node tools/live/run.mjs --seeds 1001,1002,1003 --stage fresh --bot utility --minutes 45 --lanes 2
// Итог: <out>/summary.md, summary.json и каталог на каждый прогон (result.json, bot.log, console.log, trace.jsonl).
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { Paper } from "./lib/paper.mjs";
import { LADDER, STAGES, STAGE_REV, setupStage } from "./lib/stages.mjs";
import { annotate, renderSummary, whyStuck } from "./lib/report.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const args = Object.fromEntries(
  process.argv.slice(2).join(" ").split(/(?:^|\s)--/).filter(Boolean).map((s) => {
    const [k, ...v] = s.trim().split(/[\s=]+/);
    return [k, v.length ? v.join(" ") : true];
  })
);
const opt = {
  seeds: String(args.seeds || "1001,1002").split(",").map((s) => s.trim()).filter(Boolean),
  stage: String(args.stage || "fresh"),
  bot: String(args.bot || "utility"), // legacy | utility — планировщики clear-run.js
  entry: args.entry ? String(args.entry) : null, // любой другой бот: файл внутри agent/
  cmd: args.cmd ? String(args.cmd) : null, // или произвольная команда из корня репозитория
  difficulty: String(args.difficulty || "normal"),
  oneLife: !!args["one-life"], // первая смерть = провал при любой сложности
  hardcore: !!args.hardcore, // настоящий хардкор: hardcore=true в server.properties, сложность hard, одна жизнь
  control: !!args.control, // контрольные сиды из control-seeds.json: на них не отлаживают, по ним считают итог
  minutes: Number(args.minutes || 45),
  lanes: Number(args.lanes || Math.max(1, Math.floor(os.cpus().length / 2))),
  port: Number(args.port || 25610),
  view: Number(args.view || 5),
  sim: Number(args.sim || 4),
  deaths: Number(args.deaths || 0), // 0 — смерть не останавливает прогон
  goal: args.goal ? String(args.goal) : null,
  heap: Number(args.heap || 1800),
  botHeap: Number(args["bot-heap"] || 3072),
  checkpoint: args.checkpoint ? String(args.checkpoint) : null,
  agent: path.resolve(String(args.agent || path.join(ROOT, "agent"))), // другой каталог agent/ — для сравнения версий
  template: path.resolve(String(args.template || path.join(ROOT, "server-lane2"))),
  out: path.resolve(String(args.out || path.join(ROOT, "logs", "live", new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)))),
  label: String(args.label || ""),
  keepWorld: !!args["keep-world"],
  rate: Number(args.rate || 20), // тактов в секунду: ускоренные серии только для отладки (боту нужны часы сервера, см. bot/src/core/warp.js)
  cache: args.cache ? path.resolve(String(args.cache)) : null, // каталог готовых миров этапа: повторная серия стартует сразу с боя
};
const stageSpec = STAGES[opt.stage];
if (!stageSpec) throw new Error(`нет этапа ${opt.stage}; есть: ${Object.keys(STAGES).join(", ")}`);
// Другой набор для этапа: --kit "bow 1, arrow 32, iron_sword 1" --armor iron|diamond|leather|none [--no-shield]
if (args.kit) stageSpec.kit = String(args.kit).split(",").map((x) => x.trim().split(/\s+/)).map(([id, n]) => [id, Number(n || 1)]);
if (args.armor) stageSpec.armor = args.armor === "none" ? {} : Object.fromEntries(Object.entries({ head: "helmet", chest: "chestplate", legs: "leggings", feet: "boots" }).map(([k, v]) => [k, `${args.armor}_${v}`]).concat(args["no-shield"] ? [] : [["offhand", "shield"]]));
if (args.kit || args.armor) stageSpec.note += `; набор: ${args.kit || "обычный"}; броня: ${args.armor || "железо"}${args["no-shield"] ? ", без щита" : ""}`;
const goal = opt.goal || stageSpec.goal;
if (opt.hardcore) Object.assign(opt, { difficulty: "hard", oneLife: true });
if (opt.oneLife) opt.deaths = 1;
if (opt.control) opt.seeds = JSON.parse(fs.readFileSync(path.join(ROOT, "tools/live/control-seeds.json"), "utf8")).seeds.slice(0, Number(args.count || 20)).map(String);
opt.mode = opt.hardcore ? "hardcore" : `${opt.difficulty}${opt.oneLife ? ", одна жизнь" : ""}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const say = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

// Бот пишет журналы и память рядом со своим src, поэтому каждому прогону — своя копия кода.
function botCopy(dir) {
  const dst = path.join(dir, "bot", "agent");
  fs.mkdirSync(dst, { recursive: true });
  for (const f of ["src", "config.json", "package.json"]) if (fs.existsSync(path.join(opt.agent, f))) fs.cpSync(path.join(opt.agent, f), path.join(dst, f), { recursive: true });
  fs.symlinkSync(fs.realpathSync(path.join(opt.agent, "node_modules")), path.join(dst, "node_modules"));
  fs.mkdirSync(path.join(dir, "bot", "logs"), { recursive: true });
  return dst;
}

function botCommand(agentDir, dir, port, serverDir) {
  const big = String(6 * 3600 * 1000);
  const env = {
    ...process.env,
    MC_HOST: "127.0.0.1",
    MC_PORT: String(port),
    MC_SERVER_DIR: serverDir,
    MC_WORLD_NAME: "world",
    RUN_REPORTS_DIR: path.join(dir, "reports"),
    RUN_CHECKPOINTS_DIR: path.join(dir, "checkpoints"),
    RUN_NO_CHECKPOINT: "1",
    RUN_MAX_MS: String(opt.minutes * 60000 + 120000),
    CLEAR_MAX_MS: String(opt.minutes * 60000 + 120000),
    // Судит стенд по событиям сервера: собственные дедлайны бота не должны обрывать прогон раньше.
    RUN_SPLIT1_MS: big, RUN_SPLIT2_MS: big, RUN_SPLIT3_MS: big, RUN_SPLIT4_MS: big, RUN_SPLIT5_MS: big, RUN_SPLIT6_MS: big,
    RUN_STALL_MS: String(15 * 60000),
    RUN_MAX_DEATHS: String(opt.deaths || 999),
    RUN_TARGET: "full",
    CLEAR_PLANNER: opt.bot === "utility" ? "utility" : "",
    MC_SERVER_START: "/nonexistent",
    // Договор с любым ботом: адрес, имя, этап и каталог для своих журналов. Сид боту не сообщается.
    MC_USERNAME: "OpusBot",
    LIVE_STAGE: opt.stage,
    LIVE_GOAL: goal,
    LIVE_OUT: dir,
  };
  delete env.JAVA_TOOL_OPTIONS;
  if (opt.cmd) return { cmd: "bash", argv: ["-c", `exec ${opt.cmd}`], env, cwd: ROOT };
  const entry = opt.entry || "src/clear-run.js";
  return { cmd: process.execPath, argv: [`--max-old-space-size=${opt.botHeap}`, entry], env, cwd: agentDir };
}

const stops = new Set();
async function oneRun(seed, idx) {
  const id = `${opt.stage}-${seed}`;
  const dir = path.join(opt.out, id);
  fs.mkdirSync(dir, { recursive: true });
  const port = opt.port + idx;
  const paper = new Paper({ template: opt.template, dir: path.join(dir, "server"), port, seed, heapMb: opt.heap, view: opt.view, sim: opt.sim, difficulty: opt.difficulty, hardcore: opt.hardcore });
  const res = { id, seed, stage: opt.stage, assisted: stageSpec.assisted || !!opt.checkpoint, checkpoint: opt.checkpoint, bot: opt.cmd || opt.entry || opt.bot, mode: opt.mode, difficulty: opt.difficulty, oneLife: opt.oneLife, control: opt.control, label: opt.label, goal, milestones: {}, deaths: [], lag: 0, commands: [], cheats: [], pass: false, stop: null };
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
    say(`${id} +${(at() / 60).toFixed(1)}m ${LADDER.find((l) => l.id === id2)?.title || id2} (${src})`);
    if (id2 === goal) {
      res.pass = true;
      finish("GOAL");
    }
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
  try {
    const worlds = opt.checkpoint ? ["", "_nether", "_the_end"].map((s) => [path.join(ROOT, "checkpoints", opt.checkpoint, `speedrun1${s}`), `world${s}`]) : null;
    const agentDir = botCopy(dir);
    const log = (m) => say(`${id} ${m}`);
    const slot = opt.cache && stageSpec.assisted && !worlds ? path.join(opt.cache, `${opt.stage}-${seed}-${createHash("sha1").update(JSON.stringify([stageSpec, opt.hardcore, STAGE_REV])).digest("hex").slice(0, 8)}`) : null;
    if (slot && fs.existsSync(path.join(slot, "setup.json"))) {
      res.setup = JSON.parse(fs.readFileSync(path.join(slot, "setup.json"), "utf8"));
      paper.prepare({ worlds: ["world", "world_nether", "world_the_end"].filter((d) => fs.existsSync(path.join(slot, d))).map((d) => [path.join(slot, d), d]) });
      await paper.start();
    } else {
      paper.prepare({ worlds });
      await paper.start();
      res.setup = await setupStage({ paper, stage: opt.stage, agentDir: opt.agent, log });
      if (slot) {
        const file = await paper.freeze(); // мир остановлен и записан: снимаем копию и поднимаем его же снова
        fs.rmSync(slot, { recursive: true, force: true });
        fs.mkdirSync(slot, { recursive: true });
        for (const d of ["world", "world_nether", "world_the_end"]) if (fs.existsSync(path.join(file, d))) fs.cpSync(path.join(file, d), path.join(slot, d), { recursive: true });
        fs.writeFileSync(path.join(slot, "setup.json"), JSON.stringify(res.setup));
        await paper.start();
      }
    }
    const { cmd, argv, env, cwd } = botCommand(agentDir, dir, port, path.join(dir, "server"));
    const out = fs.openSync(path.join(dir, "bot.log"), "w");
    child = spawn(cmd, argv, { cwd, env, stdio: ["ignore", out, out] });
    if (opt.rate !== 20) paper.cmd(`tick rate ${opt.rate}`);
    t0 = Date.now();
    live = true;
    child.on("exit", (code) => finish(`BOT_EXIT ${code}`));
    const timer = setTimeout(() => finish("TIME"), (opt.minutes * 60000 * 20) / opt.rate);
    let n = 0;
    let netherSince = null;
    const poll = (async () => {
      while (live) {
        const t = await paper.truth({ inventory: n % 4 === 0 }).catch(() => null);
        n += 1;
        if (t && live) {
          last = t;
          trace.write(`${JSON.stringify({ t: at(), ...t })}\n`);
          if (t.dim === "the_nether" && !["nether", "fortress", "pearls"].includes(opt.stage)) mark("nether", "измерение");
          netherSince = t.dim === "the_nether" && t.hp > 0 ? netherSince ?? at() : null;
          if (netherSince != null && at() - netherSince >= 60) mark("nether60", "измерение");
          if (t.gamemode != null && t.gamemode !== 0 && !(opt.hardcore && res.deaths.length)) res.cheats.push(`gamemode ${t.gamemode} на ${at()} с`);
          if (t.items) {
            res.last = { t: at(), pos: t.pos, dim: t.dim, hp: t.hp, food: t.food, items: Object.fromEntries(Object.entries(t.items.reduce((m, i) => ((m[i.id] = (m[i.id] || 0) + i.count), m), {}))) };
            for (const l of LADDER) if (l.truth?.(t)) mark(l.id, "инвентарь");
          }
        }
        await sleep(5000);
      }
    })();
    res.stop = await finished;
    clearTimeout(timer);
    live = false;
    res.seconds = at();
    await Promise.race([poll, sleep(6000)]);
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
  try {
    const con = fs.readFileSync(path.join(dir, "server", "console.log"), "utf8");
    res.commands = [...new Set([...con.matchAll(/OpusBot issued server command: (\S+)/g)].map((m) => m[1]))];
    // Честность проверяет сам стенд: права оператора, режим игры и выполненные сервером команды бота.
    if (JSON.parse(fs.readFileSync(path.join(dir, "server", "ops.json"), "utf8") || "[]").length) res.cheats.push("игрок получил права оператора");
    for (const m of con.matchAll(/\[OpusBot: (.+)\]/g)) res.cheats.push(`команда выполнена: ${m[1]}`);
    if (res.cheats.length) res.pass = false;
    fs.renameSync(path.join(dir, "server", "console.log"), path.join(dir, "console.log"));
  } catch { /* сервер не поднялся */ }
  res.why = whyStuck(path.join(dir, "bot.log"));
  if (!opt.keepWorld) fs.rmSync(path.join(dir, "server"), { recursive: true, force: true });
  fs.rmSync(path.join(dir, "bot", "agent"), { recursive: true, force: true });
  fs.writeFileSync(path.join(dir, "result.json"), JSON.stringify(res, null, 1));
  const best = [...LADDER].reverse().find((l) => res.milestones[l.id] != null);
  const line = `${id} ${res.pass ? "ПРОШЁЛ" : "не прошёл"} (${res.stop}), дошёл: ${best?.title || "—"}, смертей ${res.deaths.length}, ${Math.round((res.seconds || 0) / 60)} мин`;
  say(line);
  // в Actions итог и хвост журнала видны через API проверок, без скачивания архива
  if (process.env.GITHUB_ACTIONS) {
    // заметка в API обрезается на 4 КБ, поэтому журнал идёт частями, последняя часть — самый конец
    let tail = [];
    try { tail = fs.readFileSync(path.join(dir, "bot.log"), "utf8").split("\n").filter((l) => /^(\[|RESULT|Error|\s+at )/.test(l) && !/ stall /.test(l)).map((l) => l.slice(0, 220)); } catch { /* журнала нет */ }
    const parts = [""];
    for (const l of tail.slice(res.pass ? -14 : -60)) { if (parts.at(-1).length + l.length > 3300) parts.push(""); parts[parts.length - 1] += `${l}\n`; }
    const esc = (t) => t.replace(/%/g, "%25").replace(/\r/g, "").replace(/\n/g, "%0A");
    parts.slice(-4).forEach((t, n) => console.log(`::notice title=${esc(line).replace(/[:,]/g, " ")}::${esc(`${line} [${n + 1}]\n${t}`)}`));
  }
  return res;
}

fs.mkdirSync(opt.out, { recursive: true });
say(`стенд: этап ${opt.stage} (${stageSpec.note}), цель ${goal}, ${opt.mode}, бот ${opt.cmd || opt.entry || opt.bot}, сидов ${opt.seeds.length}, полос ${opt.lanes}, до ${opt.minutes} мин`);
const queue = opt.seeds.map((s, i) => [s, i]);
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
      const [seed, i] = queue.shift();
      results[i] = await oneRun(seed, i);
    }
  })
);
fs.writeFileSync(path.join(opt.out, "summary.json"), JSON.stringify({ opt: { ...opt, goal }, results }, null, 1));
const md = renderSummary({ opt: { ...opt, goal }, results, LADDER, stageSpec });
fs.writeFileSync(path.join(opt.out, "summary.md"), md);
console.log(`\n${md}`);
if (process.env.GITHUB_ACTIONS) annotate(results, (r) => path.join(opt.out, r.id, "bot.log"), args.skip ? new RegExp(String(args.skip)) : null);
process.exit(0);
