/**
 * node src/main.js --port 25565 [--host ...] [--version 1.21.1] [--from <stage>] [--until <stage>] [--minutes 60] [--out dir] [--hardcore]
 * Exit code 0: the requested stage is done; 1: failed or died; 2: internal error. Last line of stdout: RESULT {json}.
 */
import { connect } from "./core/agent.js";
import { Journal } from "./core/journal.js";
import { Outlet } from "./core/outlet.js";
import { Runner } from "./core/stage.js";
import { wall } from "./core/warp.js";
import { START, routeFrom } from "./stages/index.js";

const args = {};
for (let i = 2; i < process.argv.length; i++) {
  const m = process.argv[i].match(/^--([^=]+)(?:=(.*))?$/);
  if (!m) continue;
  args[m[1]] = m[2] ?? (process.argv[i + 1] && !process.argv[i + 1].startsWith("--") ? process.argv[++i] : true);
}
const env = process.env;
const opt = {
  host: args.host ?? env.MC_HOST ?? "127.0.0.1",
  port: Number(args.port ?? env.MC_PORT ?? 25565),
  username: args.username ?? env.MC_USERNAME ?? "Mole",
  version: args.version ?? env.MC_VERSION ?? "1.21.1",
  hardcore: !!(args.hardcore ?? env.MC_HARDCORE),
};
const out = args.out ?? env.LIVE_OUT ?? null; // the live stand (tools/live) passes MC_* and LIVE_OUT
const journal = new Journal({ file: out ? `${out}/journal.jsonl` : null, meta: args.seed ? { seed: String(args.seed) } : {} });
process.on("SIGINT", () => process.exit(0));
/** Route finished under the stand: stay alive behind walls until it says stop. */
async function idle(c) {
  journal.log("run.done", { inventory: c.inv.summary() });
  for (;;) {
    try { if (!c.nav.sealed()) await c.nav.bunker(); await c.tick(100); } catch (e) { if (e?.threat) await c.survive.handle(e.threat); else throw e; }
  }
}
const finish = (code, r) => { console.log("RESULT " + JSON.stringify(r)); wall.setTimeout(() => process.exit(code), 300); };

process.on("unhandledRejection", (e) => journal.log("lib", { what: "unhandled", error: String(e?.stack ?? e).slice(0, 400) }));

try {
  const c = await connect({ ...opt, journal, memoryFile: out ? `${out}/memory.json` : null });
  const outlet = new Outlet(c);
  if (env.TRACE) globalThis.ctx = c; // debugging: node --inspect, then look at `ctx`
  journal.log("run.start", { version: c.bot.version, pos: c.where() });
  const runner = new Runner(c, routeFrom(args.from ?? START[env.LIVE_STAGE]), { until: args.until ?? null });
  const limit = Number(args.minutes ?? 0) * 1200;
  const stop = limit ? new Promise((r) => c.bot.on("physicsTick", () => { if (c.ticks > limit) r({ ok: false, stage: c.stage, reason: "time_limit" }); })) : new Promise(() => {});
  let res = { ok: false, stage: "spawn", reason: "dead" };
  for (;;) {
    if (!c.dead) res = await Promise.race([runner.run(), stop]);
    if (res.reason !== "dead" || opt.hardcore) break;
    // normal mode: a new life, the runner finds the first stage that is not done any more
    if (!(c.bot.health > 0)) await new Promise((r) => c.bot.once("spawn", r));
    c.dead = false;
    c.remember({ kit: false, netherDone: false, foothold: null, armed: false });
    try { await c.chunksLoaded(); } catch (e) { if (e?.name !== "Dead" && !c.dead) throw e; } // killed again next to the bed: one more life
  }
  if (res.ok && env.LIVE_OUT) await idle(c); // the stand stops the run itself once it has seen the goal
  const r = { ...res, ticks: c.ticks, deaths: c.stats.deaths, hp: c.bot.health, food: c.bot.food, pos: c.where(), dimension: c.dimension, stages: runner.table, spent: c.spent, inventory: c.inv.summary() };
  journal.log("run.end", r);
  finish(res.ok ? 0 : 1, r);
} catch (e) {
  journal.log("run.end", { ok: false, reason: "error", error: String(e?.stack ?? e).slice(0, 1200) });
  finish(2, { ok: false, reason: "error", error: String(e?.message ?? e) });
}
