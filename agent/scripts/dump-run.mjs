#!/usr/bin/env node
import fs from "fs";
import path from "path";
import { execFileSync } from "child_process";
import { fileURLToPath } from "url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const dry = process.argv.includes("--dry") || process.argv.includes("--dry-run");
const args = Object.fromEntries(process.argv.slice(2).filter((a) => a.startsWith("--") && a.includes("=")).map((a) => {
  const i = a.indexOf("=");
  return [a.slice(2, i), a.slice(i + 1)];
}));
const env = (k, fallback = "") => process.env[k] ?? args[k] ?? fallback;
const read = (rel) => {
  try { return fs.readFileSync(path.join(root, rel), "utf8"); } catch { return ""; }
};
const sh = (cmd, argv) => {
  try { return execFileSync(cmd, argv, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trimEnd(); }
  catch (e) { return `(unavailable: ${e?.message || e})`; }
};

const clearRaw = read("logs/clear-run.log").split(/\r?\n/).filter((l) => l.length > 0);
const dedup = [];
const dedupRawIndex = [];
clearRaw.forEach((line, i) => {
  if (!dedup.length || dedup[dedup.length - 1] !== line) {
    dedup.push(line);
    dedupRawIndex.push(i);
  }
});

const stepRe = /^\[(.*?)\] step=(\d+) phase=(\S+) ok=(\S+) msg=(.*?) hp=(\S+) food=(\S+) @([^ ]+) stuck=(\d+) deaths=(\d+)/;
const steps = [];
for (let i = 0; i < dedup.length; i++) {
  const m = dedup[i].match(stepRe);
  if (!m) continue;
  const ts = Date.parse(m[1]);
  steps.push({ i, rawI: dedupRawIndex[i], time: m[1], ts, step: +m[2], msg: m[5], pos: m[8], stuck: +m[9], line: dedup[i] });
}
for (let i = 0; i < steps.length; i++) {
  const dt = i + 1 < steps.length && Number.isFinite(steps[i].ts) && Number.isFinite(steps[i + 1].ts)
    ? Math.max(0, (steps[i + 1].ts - steps[i].ts) / 1000)
    : 0;
  steps[i].sec = dt;
}
const agg = new Map();
for (const s of steps) {
  const a = agg.get(s.msg) || { n: 0, sec: 0 };
  a.n += 1; a.sec += s.sec;
  agg.set(s.msg, a);
}
const top = [...agg.entries()].sort((a, b) => b[1].sec - a[1].sec || b[1].n - a[1].n || a[0].localeCompare(b[0])).slice(0, 15);
const reasons = new Map();
for (const line of dedup) {
  for (const m of line.matchAll(/reason=([^\s,;]+)/g)) reasons.set(m[1], (reasons.get(m[1]) || 0) + 1);
}
const maxStuck = steps.reduce((best, s) => (!best || s.stuck > best.stuck ? s : best), null);
let anchor = maxStuck?.i ?? Math.max(0, dedup.length - 1);
const stuckSlice = dedup.slice(Math.max(0, anchor - 12), Math.min(dedup.length, anchor + 13));
let stopI = -1;
for (let i = dedup.length - 1; i >= 0; i--) {
  if (dedup[i].includes("[harness] STOP")) { stopI = i; break; }
}
if (stopI < 0) {
  for (let i = dedup.length - 1; i >= 0; i--) {
    if (/CLEAR_RUN_RESULT|\[harness\] run over|SPLIT_5_TIMEOUT|DEATH_LIMIT/.test(dedup[i])) { stopI = i; break; }
  }
}
if (stopI < 0) stopI = dedup.length - 1;
const stopSlice = dedup.slice(Math.max(0, stopI - 30), stopI);

function finalCombatSummary(lines) {
  const tail = lines.slice(-260);
  let start = -1;
  for (let i = tail.length - 1; i >= 0; i--) {
    if (/^\s*"combat"\s*:\s*\{/.test(tail[i])) { start = i; break; }
  }
  if (start < 0) return null;
  const buf = [];
  let depth = 0;
  let began = false;
  for (let i = start; i < tail.length; i++) {
    const line = tail[i];
    buf.push(line);
    for (const ch of line) {
      if (ch === "{") { depth += 1; began = true; }
      else if (ch === "}") depth -= 1;
    }
    if (began && depth <= 0) break;
  }
  let txt = buf.join("\n").trim().replace(/^\s*"combat"\s*:\s*/, "").replace(/,\s*$/, "");
  try { return JSON.parse(txt); } catch { return null; }
}
const combatSummary = finalCombatSummary(clearRaw);

const milestoneRe = /MILESTONE|hurt|death|stall|rods=|pickup|kill|spawner-demote|demote|lava-block|nether pick|tossed|walloff|deep-retreat|vantage|peephole|CombatReflex|roof|fortress-site|oscillation/i;
let timeline = dedup.filter((l) => milestoneRe.test(l));
let timelineNote = "";
if (timeline.length > 40) {
  timeline = [...timeline.slice(0, 20), `… ${timeline.length - 40} middle timeline lines elided …`, ...timeline.slice(-20)];
  timelineNote = " (first/last 20 shown)";
}
const spawnerDemoteLines = dedup.filter((l) => l.includes("[spawner-demote]"));
const opusLines = read("server/logs/latest.log").split(/\r?\n/).filter((l) => l.includes("OpusBot"));
const opusShown = opusLines.length <= 20 ? opusLines : [...opusLines.slice(0, 8), `… ${opusLines.length - 16} middle OpusBot lines elided …`, ...opusLines.slice(-8)];
const latestRun = read("reports/LATEST_RUN.md") || "MISSING reports/LATEST_RUN.md";
const head = env("HEAD") || sh("git", ["log", "-1", "--oneline"]);
const gitStatus = env("GIT_STATUS") || sh("git", ["status", "-s", "agent/"]);
const checkpointLs = sh("ls", ["-la", path.join(root, "checkpoints")]);

const out = [];
const add = (x = "") => out.push(String(x));
add("RUN_DUMP.TXT — structured clear-run dump");
add(`generated_utc: ${new Date().toISOString()}`);
add(`dry_run: ${dry}`);
add("");
add("## integrity header");
add(`git log -1: ${head}`);
add(`git status -s agent/: ${gitStatus || "(clean)"}`);
add(`MD5-CLEAN: ${env("MD5_CLEAN", dry ? "dry-run/not-checked" : "unknown")}`);
add(`BACKUP_DIR: ${env("BACKUP_DIR", "unknown")}`);
add(`PAPER_PID: ${env("PAPER_PID", "unknown")}`);
add(`DONE_LINE: ${env("DONE_LINE", "unknown")}`);
add(`BOT_RC: ${env("BOT_RC", dry ? "dry-run" : "unknown")}`);
add("");
add("## reports/LATEST_RUN.md (complete)");
add(latestRun.trimEnd());
add("");
add("## clear-run.log histogram");
add("### top-15 step statuses: count + summed seconds");
for (const [msg, a] of top) add(`${String(a.n).padStart(5)} ${a.sec.toFixed(1).padStart(9)}s  ${msg}`);
if (!top.length) add("no step lines found");
add("");
add("### complete reason= summary");
for (const [r, n] of [...reasons.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))) add(`${String(n).padStart(5)}  reason=${r}`);
if (!reasons.size) add("no reason= tokens found");
add("");
if (maxStuck) add(`max stuck: ${maxStuck.stuck} at ${maxStuck.pos} step=${maxStuck.step} time=${maxStuck.time}`);
else add("max stuck: no step lines found");
add("");
add("## Spawner demotes");
out.push(...(spawnerDemoteLines.length ? spawnerDemoteLines : ["no [spawner-demote] lines found"]));
add("");
add(`## compact milestone timeline${timelineNote}`);
out.push(...(timeline.length ? timeline : ["no milestone/event lines found"]));
add("");
add("## raw slice: 25 lines around deepest stuck");
out.push(...(stuckSlice.length ? stuckSlice : ["no clear-run.log lines"]));
add("");
add("## raw slice: last 30 lines before stop");
out.push(...(stopSlice.length ? stopSlice : ["no clear-run.log lines"]));
add("");
add("## CombatReflex summary");
if (combatSummary) {
  const keys = ["engages", "hits", "blocks", "kills", "eats", "flees", "kites", "lastTarget", "blocking", "lockedId"];
  add(keys.map((k) => `${k}=${JSON.stringify(combatSummary[k] ?? null)}`).join(" "));
} else add("no final combat JSON block found");
add("");
add("## server latest.log OpusBot lines");
out.push(...(opusShown.length ? opusShown : ["no OpusBot lines found"]));
add("");
add("## ls -la checkpoints/");
add(checkpointLs);
add("");

const dest = path.join(root, "reports", "RUN_DUMP.txt");
fs.mkdirSync(path.dirname(dest), { recursive: true });
fs.writeFileSync(dest, out.join("\n"));
console.log(dest);
