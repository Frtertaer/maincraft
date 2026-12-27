/**
 * Timeboxed benchmark-run harness: hard split timers, stall watchdog,
 * diagnostic counters, per-action time attribution and a Markdown report
 * dropped into reports/runs/ (+ reports/LATEST_RUN.md) on every exit.
 *
 * Stop reasons: SPLIT_1_TIMEOUT | SPLIT_2_TIMEOUT | SPLIT_3_TIMEOUT |
 * SPLIT_4_TIMEOUT | SPLIT_5_TIMEOUT | SPLIT_6_TIMEOUT | STALL_DETECTED |
 * DEATH_LIMIT_REACHED | TIMEBOX | TIMEBOX_WALL | CLEAR | CONNECTION_LOST |
 * CRASH | KILLED
 *
 * Env knobs (ms unless noted):
 *   RUN_MAX_MS      hard timebox           (default 30 min)
 *   RUN_SPLIT1_MS   stone tools deadline   (default  6 min, restarts at hole exit)
 *   RUN_SPLIT2_MS   mine-ready deadline    (default 18 min)
 *   RUN_SPLIT3_MS   iron kit deadline      (default 30 min)
 *   RUN_SPLIT4_MS   nether entry deadline  (default 45 min)
 *   RUN_SPLIT5_MS   blaze rods deadline    (default 35 min from split4)
 *   RUN_SPLIT6_MS   stronghold-ready       (default 55 min from split4)
 *   RUN_STALL_MS    stall window           (default  4 min)
 *   RUN_NETHER_STALL_MS  nether stall window (default 6 min; RUN_STALL_MS is the floor)
 *   RUN_STALL_R     stall radius blocks    (default 20)
 *   RUN_MAX_DEATHS  deaths allowed         (default  2)
 *   RUN_REPORTS_DIR report root            (default <repo>/reports)
 *   RUN_CHECKPOINTS_DIR                    (default <repo>/checkpoints)
 *   RUN_NO_CHECKPOINT=1  disable world snapshot on split2/split3/split4/split5/split6 gates
 */
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { Vec3 } from "vec3";
import { countItem, detectPhase, errandSkyOpen, inventoryItems } from "./progression.js";
import { foodNutrition } from "./insurance.js";
import { act, getAct, getCounters } from "./runstate.js";
import { cancelSteps } from "./stepctl.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(__dirname, "../..");

const MIN = 60 * 1000;
const num = (v, d) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : d;
};

// The food bank counts HUNGER POINTS, not item count — cooked_beef x6 is 48
// points of food, not "6" (193320: food_bank_16 never fired on six steaks;
// 204138: three mutton = 18 pts read as "3"). Raw meat counts at its raw
// table value; it is smelted before the descent. Values come from
// FOOD_NUTRITION in insurance.js via foodNutrition().
const FOOD_RE =
  /^(cooked_|bread$|baked_potato$|golden_carrot$|pumpkin_pie$|cookie$|cake$|mushroom_stew$|rabbit_stew$|beetroot_soup$|suspicious_stew$|apple$|golden_apple$|enchanted_golden_apple$|melon_slice$|sweet_berries$|glow_berries$|carrot$|potato$|beetroot$|dried_kelp$|kelp$|honey_bottle$|chorus_fruit$|beef$|porkchop$|mutton$|chicken$|rabbit$|cod$|salmon$|tropical_fish$|rotten_flesh$|spider_eye$|poisonous_potato$|pufferfish$)/;
const COOKED_RE =
  /^(cooked_|bread$|baked_potato$|golden_carrot$|pumpkin_pie$|cookie$|cake$|mushroom_stew$|rabbit_stew$|beetroot_soup$|suspicious_stew$)/;

// Inventory items that count as "progress" for the stall watchdog.
const KEY_ITEM_RE =
  /(_log$|_stem$|_wood$|_hyphae$|^bamboo|_planks$|^stick$|crafting_table|cobblestone|furnace|torch|coal|charcoal|_pickaxe$|_axe$|_sword$|_shovel$|_hoe$|^shield$|^bucket$|water_bucket|lava_bucket|raw_iron|iron_ore|iron_ingot|iron_nugget|raw_gold|gold_ingot|diamond|obsidian|flint|flint_and_steel|ender_pearl|ender_eye|blaze_rod|blaze_powder|netherite|_helmet$|_chestplate$|_leggings$|_boots$|raw_copper|copper_ingot|lapis|redstone|bed$|_bed$|bow$|arrow$|crossbow$|cooked_|bread$|baked_potato$|beef$|porkchop$|mutton$|chicken$|rabbit$|cod$|salmon$|apple$|carrot$|potato$|melon|berries|kelp)/;

const MILESTONES = [
  ["crafting_table", (bot) => countItem(bot, "crafting_table") > 0],
  ["stone_pickaxe", (bot) => countItem(bot, "stone_pickaxe") > 0],
  ["furnace", (bot) => countItem(bot, "furnace") > 0],
  ["food_bank_16", (bot, h) => h._foodPts(bot) >= 16],
  ["raw_iron", (bot) => countItem(bot, "raw_iron") > 0 || countItem(bot, "iron_ore") > 0 || countItem(bot, "deepslate_iron_ore") > 0],
  ["shield", (bot) => countItem(bot, "shield") > 0],
  ["bucket", (bot) => countItem(bot, (i) => /^(bucket|water_bucket|lava_bucket|milk_bucket)$/.test(i.name)) > 0],
  ["iron_pickaxe", (bot) => countItem(bot, "iron_pickaxe") > 0],
  ["nether_portal", (bot, h) => h._inNether(bot) || h._portalNear(bot)],
];

const pad = (n, w = 2) => String(n).padStart(w, "0");
const LEGIT_CONSOLE_CMDS = new Set(["save-off", "save-all flush", "save-on"]);
export function isAllowedLegitConsoleCmd(cmd) {
  return typeof cmd === "string" && !/[\r\n]/.test(cmd) && LEGIT_CONSOLE_CMDS.has(cmd.trim());
}
export function fmtClock(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${pad(Math.floor(s / 60))}:${pad(s % 60)}`;
}
function fmtStamp(d) {
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}
function fmtPos(bot) {
  const p = bot?.entity?.position;
  return p ? `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}` : "?";
}
// items() covers only slots 9-44 — worn armor (5-8) and the off-hand (45)
// are equipped but invisible: run 165448 crafted the shield, moved it to
// the off-hand, and every gate read shield:0 (SPLIT_3 kit went dark).
// inventoryItems() folds the equipment slots in; bot may be null here.
function invAll(bot) {
  try {
    return bot?.inventory ? inventoryItems(bot) : [];
  } catch {
    return [];
  }
}

// Checkpoint quality score — a same-tag re-save must beat the snapshot it
// would erase (run 154222: a keep-world resume fired split3 at 00:00 on a
// starving kit and rmSync'd a better split3_iron_ready). The food bank and
// hp carry survival; diamonds/obsidian mark real progression.
// meta shape: { cookedBank, food, hp, inventory: ["diamond x3", ...] }
function ckScore(meta) {
  const inv = Array.isArray(meta?.inventory) ? meta.inventory : [];
  const cnt = (name) =>
    inv.reduce((n, s) => {
      const m = typeof s === "string" ? s.match(/^(.*) x(\d+)$/) : null;
      return n + (m && m[1] === name ? Number(m[2]) : 0);
    }, 0);
  return (meta?.cookedBank || 0) * 20 + (meta?.food || 0) * 2 + cnt("diamond") * 50 + cnt("obsidian") * 15 + (meta?.hp || 0);
}

export class RunHarness {
  constructor(opts = {}) {
    this.t0 = opts.t0 ?? Date.now();
    this.meta = opts.meta || {};
    this.legitRun = this.meta.legitRun === true || this.meta.legitRun === 1 || this.meta.legitRun === "1" || process.env.LEGIT_RUN === "1";
    this.maxMs = num(process.env.RUN_MAX_MS ?? opts.maxMs, 30 * MIN);
    this.split1Ms = num(process.env.RUN_SPLIT1_MS, 6 * MIN);
    this.split2Ms = num(process.env.RUN_SPLIT2_MS, 18 * MIN);
    this.split3Ms = num(process.env.RUN_SPLIT3_MS, 30 * MIN);
    this.split4Ms = num(process.env.RUN_SPLIT4_MS, 45 * MIN);
    this.split5Ms = num(process.env.RUN_SPLIT5_MS, 35 * MIN);
    this.split6Ms = num(process.env.RUN_SPLIT6_MS, 55 * MIN);
    this.stallMs = num(process.env.RUN_STALL_MS, 4 * MIN);
    // run 044623: a nether leg died at 4.2min alive + tunneling with zero
    // key items — fortress hunts hold small radii for minutes on end. The
    // nether window only ever EXTENDS the base stall window, never cuts it.
    this.netherStallMs = num(process.env.RUN_NETHER_STALL_MS, 6 * MIN);
    this.stallR = num(process.env.RUN_STALL_R, 20);
    this.maxDeaths = num(process.env.RUN_MAX_DEATHS, 2);
    this.sampleMs = num(process.env.RUN_SAMPLE_MS, 500);
    // RUN_ACTIVE_CLOCK=1: split/timebox deadlines measure bot-active time,
    // subtracting host-park spans (lag spikes). Default is wall clock.
    this.activeClock = process.env.RUN_ACTIVE_CLOCK === "1";
    this._parkMs = 0;
    // Wall bound is a leak backstop only — 24h. Container parks freeze every
    // clock equally; killing the run on wall time punishes infra, not the bot.
    // Real hangs are caught by the bench orchestrator's log-liveness watchdog.
    this.wallCapMs = num(process.env.RUN_WALL_CAP_MS, 24 * 3600 * 1000);
    this.reportsDir = process.env.RUN_REPORTS_DIR || path.join(REPO, "reports");
    this.checkpointsDir = process.env.RUN_CHECKPOINTS_DIR || path.join(REPO, "checkpoints");
    this.serverDir = process.env.MC_SERVER_DIR || path.join(REPO, "server");
    this.worldName = process.env.MC_WORLD_NAME || "speedrun1";
    this.noCheckpoint = process.env.RUN_NO_CHECKPOINT === "1";
    if (this.noCheckpoint && this.legitRun) throw new Error("LEGIT_RUN=1 forbids RUN_NO_CHECKPOINT=1");
    this.runTarget = String(process.env.RUN_TARGET || "").toLowerCase() || null;
    this.targetMetrics = {
      preparationMs: null,
      fortressSearchMs: null,
      firstPreparedFightToSevenMs: null,
    };

    this.bot = null;
    this.state = null;
    this.combat = null;
    this.log = () => {};
    this.stopReason = null;
    this.finished = false;

    this._split1BaseElapsed = 0; // restarts when the first sealed-night wait ends
    this._split2BaseElapsed = 0; // same pinning — first night is dead time
    this._split3BaseElapsed = 0;
    this._split4BaseElapsed = 0;
    // split5/split6 measure from the sample split4 first passes, not from t0
    this._netherEntryElapsed = null;
    this._stallResetOnNether = false;
    this._lastDim = null;
    // the overall TIMEBOX freezes with the splits: run 025842 sat out a
    // 10-min first night sealed, then died to maxMs 82s after dawn —
    // a legit sealed wait must not eat the run budget
    this._nightWaitMs = 0;
    this._wasSealedWait = false;
    this._exemptedNight = false;
    this._sealedNightActive = false;

    this.deaths = 0;
    this.milestones = new Map(); // name -> ms from t0
    this.splits = {
      split1_stone_tools: { deadlineMs: this.split1Ms, passedAt: null, desc: "stone_pickaxe + stone_axe|sword + furnace + 8 cobble" },
      split2_mine_ready: { deadlineMs: this.split2Ms, passedAt: null, desc: "hp>=16 + food>=16 + furnace" },
      split3_iron_kit: { deadlineMs: this.split3Ms, passedAt: null, desc: "shield + iron_pickaxe + bucket" },
      split4_nether_entry: { deadlineMs: this.split4Ms, passedAt: null, desc: "in the_nether or lit portal within 12m" },
      split5_blaze_rods: { deadlineMs: this.split5Ms, passedAt: null, desc: "blaze_rod >= 7 within 35m of nether entry" },
      split6_stronghold_ready: { deadlineMs: this.split6Ms, passedAt: null, desc: "blaze_rod >= 7, ender_pearl >= 12, overworld within 55m of nether entry" },
    };

    this.actTimes = new Map(); // action -> ms
    this.events = []; // {t, kind, pos, detail}
    this.counters = {
      wet_goals_rejected: 0,
      combat_zero_hit_aborts: 0,
      jev_calls: 0,
      server_lag_spikes: 0,
      step_budget_aborts: 0,
      relocations: 0,
      column_relocations: 0,
      phase_changes: 0,
    };
    this.jevPicks = {}; // choice -> n
    this.jevErrors = {}; // status -> n

    this._sig = null;
    this._stallActiveMs = 0;
    this._stallPts = [];
    this._stallLastT = 0;
    this._stallWinUsed = null; // effective window when STALL fired (nether differs)
    // nether frontier tracking for the smart stall (run 044623): the anchor
    // upgrades to state.netherPortalPos once nether-guard writes it, else it
    // is the first nether sample; _netherMaxD is the farthest credited reach
    this._netherAnchor = null;
    this._netherAnchorPortal = false;
    this._netherMaxD = 0;
    // set while the socket is down: _sample() bills the whole span to
    // lag_parked and the stall watchdog freezes until reconnected() clears it
    this._disconnectedAt = null;

    this.totalDriftMs = 0;
    this.maxDriftMs = 0;
    this.lagSpikeMs = 0;
    this.simTicks = 0;
    this._lastTimeOfDay = null;
    this._lastTickDim = null;
    this._lastT = 0;
    this._lastPhase = null;
    this._lastKaT = 0;
    this._checkpointDone = false;
    this._checkpointDone3 = false;
    this._checkpointDone4 = false;
    this._checkpointDone4Pick = false;
    this._checkpointDone5 = false;
    this._checkpointDone6 = false;
    this._checkpointDoneSurf = false;
    this._checkpointDoneFort = false;
    this._checkpointBusy = false;
    this._ckSkipWhy = null; // last logged bad-kit signature — dedupes the skip log
    this._ckRetryAt = 0; // next allowed save attempt after a failed copy
    // split3_surface_ready's own pacer: the split3 iron upgrade claims every
    // 30s slot on the shared _ckRetryAt before each attempt, so a surface gate
    // on that clock would starve forever behind it. A separate clock keeps the
    // two upgrade families independent — both tags can land in one run.
    this._ckSurfAt = 0;
    // split5_fortress_found's own retry clock — same starvation class as
    // _ckSurfAt: a held split3 kit re-claims every 30s _ckRetryAt slot, and
    // a contact save queued behind it lands after the fight window (or
    // never — run 26 died inside the structure with no snapshot taken).
    this._ckFortAt = 0;
    this._ckTimer = null;
    this._sampleTimer = null;
    this._kaHandler = null;
    this._portalLastCheck = 0;
    this._portalFound = false;
    this.checkpointInfo = null;
  }

  attach({ bot, state, combat, log }) {
    this.bot = bot;
    this.state = state;
    this.combat = combat;
    this.log = log || this.log;
    try {
      this._kaHandler = () => {
        const now = Date.now();
        if (this._lastKaT && now - this._lastKaT > 20000) this._lagSpike(`keepalive gap ${Math.round(now - this._lastKaT)}ms`);
        this._lastKaT = now;
      };
      bot._client?.on("keep_alive", this._kaHandler);
      this._lastKaT = Date.now();
      bot.on?.("entityHurt", (e) => {
        if (e === bot.entity) this.event("hurt", `hp=${Math.round((bot.health ?? -1) * 10) / 10} food=${bot.food ?? -1}`);
      });
      bot.on?.("respawn", () => this.event("respawn", `phase=${this._phaseSafe()}`));
    } catch {
      /* instrumentation must never kill the run */
    }
  }

  start() {
    this._lastT = Date.now();
    this._stallLastT = this._lastT;
    this._lastPhase = this._phaseSafe();
    this.event("run_start", `maxMs=${Math.round(this.maxMs / 1000)}s splits=${this.split1Ms / 60000}/${this.split2Ms / 60000}/${this.split3Ms / 60000}/${this.split4Ms / 60000}/${this.split5Ms / 60000}/${this.split6Ms / 60000}m stall=${this.stallMs / 60000}m deaths<=${this.maxDeaths}`);
    this._sampleTimer = setInterval(() => {
      try {
        this._sample();
      } catch {
        /* never let telemetry crash the run */
      }
    }, this.sampleMs);
    if (this._sampleTimer.unref) this._sampleTimer.unref();

    // a run must ALWAYS land a report — a SIGINT from the bench wrapper, a
    // tmux kill, or a hard exit mid-step must not lose the blackbox
    const sigReport = (sig) => {
      try {
        this.writeReport(this.stopReason || "KILLED", { signal: sig });
      } catch {
        /* ignore */
      }
      try {
        this.bot?.quit?.(`signal ${sig}`);
      } catch {
        /* ignore */
      }
      process.exit(3);
    };
    process.once("SIGINT", () => sigReport("SIGINT"));
    process.once("SIGTERM", () => sigReport("SIGTERM"));
    process.on("exit", () => {
      if (!this._reportWritten) {
        try {
          this.writeReport(this.stopReason || "KILLED", { signal: "exit" });
        } catch {
          /* ignore */
        }
      }
    });
    // a natural event-loop drain (no explicit process.exit) takes this path;
    // writeReport is synchronous fs writes so it is legal here where async
    // work would never run
    process.on("beforeExit", () => {
      if (!this._reportWritten) {
        try {
          this.writeReport(this.stopReason || "KILLED", { signal: "beforeExit" });
        } catch {
          /* ignore */
        }
      }
    });
    process.on("uncaughtException", (err) => {
      console.error("uncaughtException:", err);
      try {
        this.writeReport(this.stopReason || "CRASH", {
          signal: `uncaughtException ${String(err?.message || err).slice(0, 80)}`,
        });
      } catch {
        /* ignore */
      }
      process.exit(1);
    });
  }

  // ---- instrumentation sinks -------------------------------------------------

  noteLog(line) {
    const s = String(line || "");
    // wet_goals_rejected is counted via bump() at the reject site — a log
    // match here would double-count whenever a caller does print the message
    if (/wet goal rejected/.test(s)) {
      this.event("wet_goal_rejected", s.slice(0, 120));
    }
    if (/0 hits in 10s|combat abort 0 hits/.test(s)) {
      this.counters.combat_zero_hit_aborts += 1;
      this.event("zero_hit_abort", s.slice(0, 140));
    }
    if (/step budget/.test(s)) this.counters.step_budget_aborts += 1;
    if (/RELOCATE site/.test(s)) this.counters.relocations += 1;
    if (/relocateColumn done/.test(s)) this.counters.column_relocations += 1;
    if (/MILESTONE|STEP_CRASH|shelter fail|drop written off|connection ended|kicked|shooter loop|method switch|night seal failed|flooded column|camp\] zone/.test(s)) {
      this.event("log", s.replace(/^\[[^\]]*\]\s*/, "").slice(0, 160));
    }
  }

  event(kind, detail = "") {
    this.events.push({ t: Date.now() - this.t0, kind, pos: fmtPos(this.bot), detail: String(detail).slice(0, 180) });
    if (this.events.length > 4000) this.events.splice(0, this.events.length - 4000);
  }

  jevCall() {
    this.counters.jev_calls += 1;
  }
  jevResult(choice, status) {
    if (choice) this.jevPicks[choice] = (this.jevPicks[choice] || 0) + 1;
    if (status && status !== "ok") this.jevErrors[status] = (this.jevErrors[status] || 0) + 1;
    this.event("jev", `pick=${choice || "none"} status=${status}${choice ? "" : ""}`);
  }

  notifyDeath(phase) {
    this.deaths += 1;
    this.event("death", `#${this.deaths} phase=${phase || this._phaseSafe()}`);
    // a death is real progress signal (new spawn point, cleared inventory):
    // reset the stall window so the post-death scramble is measured fresh
    this._stallReset();
    // run 145455: died at 28:37, respawned at night, burrowed into a
    // pocket — but the first-night exemption was already spent, so the
    // sealed wait had no watchdog cover and STALLed 5min in. A post-death
    // night burrow is exactly what the exemption exists for: re-arm it so
    // the run must not stall inside the very thing it was built to allow.
    this._exemptedNight = false;
    this._sealedNightActive = false;
    if (this.deaths >= this.maxDeaths) this._stop("DEATH_LIMIT_REACHED");
  }

  // The gov shelter loop holds the night by re-calling burrowForNight each
  // iteration — the leg inside overwrites the act tag within milliseconds,
  // so the 500ms sampler never sees a burrow-family tag and
  // _sealedNightActive never arms (run_20261120_044809 accumulated 260s of
  // "active" stall inside the very hold the exemption exists for and died
  // at hp=6). clear-run.js calls this when it decides to keep holding for
  // the night so the cover applies directly.
  noteNightHold() {
    if (!this._exemptedNight) this._sealedNightActive = true;
  }

  // A step that actually dug blocks is real work even when the wander
  // radius stays small — strip corridors turn and net displacement can
  // sit under 12m for minutes while the pick keeps breaking stone
  // (run_20261120_072955 STALLed mid "iron hunt strip" at ~6m with
  // mined>0 on every leg). clear-run.js calls this when a step reports
  // mined/digs > 0. Bounded at 8 resets (~30min of pure digging without
  // key-item progress) so a mine-forever wedge still trips the watchdog.
  noteWork() {
    if ((this._workResets || 0) >= 8) return;
    this._workResets = (this._workResets || 0) + 1;
    this._stallReset();
  }

  // Socket dropped — the bot is parked, not stalling. clear-run.js calls this
  // from the bot's end/kicked handlers and again inside the reconnect loop;
  // while the flag is set _sample() bills every tick to lag_parked and the
  // stall window below stops accumulating.
  disconnect() {
    if (this._disconnectedAt) return;
    this._disconnectedAt = Date.now();
    this.event("disconnect", "socket lost — stall watchdog parked");
  }

  // Back on a live socket — resume the stall clock fresh. Pre-disconnect
  // stall debt must not survive a gap the bot had no control over.
  reconnected() {
    if (!this._disconnectedAt) return;
    const parked = Date.now() - this._disconnectedAt;
    this._disconnectedAt = null;
    this._stallReset();
    this.event("reconnected", `socket back after ${Math.round(parked / 1000)}s parked`);
  }

  // Sets the stop reason once and cancels the in-flight progression step so
  // the main loop unwinds within seconds instead of riding the 100s budget.
  _stop(reason) {
    if (this.stopReason) return;
    this.stopReason = reason;
    this.event("stop", reason);
    this.log?.(`[harness] STOP ${reason} @${fmtPos(this.bot)} t+${fmtClock(Date.now() - this.t0)}`);
    try {
      cancelSteps(this.bot);
    } catch {
      /* ignore */
    }
    // A healthy unwind exits through the main-loop epilogue within seconds
    // and lands the report on the way out. A step wedged inside a hung await
    // never observes stopReason — one run sat 22min past STOP TIMEBOX with
    // no report on disk and the process still alive. Arm a hard fallback
    // beyond the 100s step budget: flush the report, then die.
    clearTimeout(this._stopFallback);
    // The suite drives _stop directly; an exit-timer there kills node
    // mid-run (and SELFTEST_FAST clamps the 120s to ~12ms).
    if (!/selftest/i.test(process.argv[1] || "")) {
      this._stopFallback = setTimeout(() => {
        try {
          this.writeReport(reason, { finalPhase: this._phaseSafe() });
        } catch {
          /* ignore */
        }
        process.exit(2);
      }, 120000);
    }
  }

  notifyMilestone(name) {
    if (!this.milestones.has(name)) this.milestones.set(name, Date.now() - this.t0);
  }

  notifyCheckpoint(info) {
    this.checkpointInfo = info;
  }

  // Called by the main loop; returns a stop reason once set.
  tick() {
    return this.stopReason;
  }

  // ---- internals --------------------------------------------------------------

  _phaseSafe() {
    try {
      return this.bot?.entity ? detectPhase(this.bot) : "dead";
    } catch {
      return this.state?.phase || "?";
    }
  }

  _inNether(bot) {
    return /nether/i.test(String(bot?.game?.dimension || ""));
  }

  // mineflayer reports "minecraft:overworld"; a bare "overworld" counts too.
  // the_end must not satisfy split6 — eyes are thrown in the overworld.
  _inOverworld(bot) {
    const d = String(bot?.game?.dimension || "");
    return /overworld/i.test(d) && !/nether/i.test(d);
  }

  // A split4 restore is already past stone/iron. The kit regexes can never
  // pass on a nether bag, and the early gates would SPLIT_1/3_TIMEOUT.
  _netherResume(bot, ph) {
    return (
      this._inNether(bot) ||
      /^(blaze|pearls|eyes|stronghold|end|dragon|clear)$/.test(String(ph || "")) ||
      this._has(bot, "diamond_pickaxe") ||
      this._count(bot, "blaze_rod") > 0
    );
  }

  _portalNear(bot) {
    const now = Date.now();
    if (this._portalFound) return true;
    if (now - this._portalLastCheck < 3000) return false;
    this._portalLastCheck = now;
    try {
      const b = bot.findBlock?.({ matching: (x) => x?.name === "nether_portal", maxDistance: 12 });
      if (b) this._portalFound = true;
      return !!b;
    } catch {
      return false;
    }
  }

  // First nether_brick-family cell within `r` of the bot, walked with a
  // sync blockAt sphere — the local contact probe behind the
  // split5_fortress_found gate. phaseNetherBlaze's own latch only sees
  // hits from the y46..84 belt-scan lattice, which is blind to a high
  // deck: run 26 fought blazes at y94-105 INSIDE the structure and any
  // scanned hit sat >16m away in dy alone, so state.fortressContact never
  // latched and no snapshot was ever written. This probe reads the blocks
  // the bot is actually standing in at ANY height. Nearest shells first,
  // early-out on the first hit; a full miss is ~17k reads, only ever run
  // while the fortress gate is still open at hp>=14 in the nether.
  _fortressBrickNear(bot, r = 16) {
    const me = bot?.entity?.position;
    if (!me || typeof bot?.blockAt !== "function") return null;
    const bx = Math.floor(me.x);
    const by = Math.floor(me.y);
    const bz = Math.floor(me.z);
    const r2 = r * r;
    for (let dy = 0; dy <= r; dy += 1) {
      for (const sy of dy === 0 ? [0] : [-dy, dy]) {
        for (let dx = -r; dx <= r; dx += 1) {
          for (let dz = -r; dz <= r; dz += 1) {
            // block-position distance — the same <=16 predicate the phase
            // latch runs on detPos (a floored block position)
            const ddx = bx + dx - me.x;
            const ddy = by + sy - me.y;
            const ddz = bz + dz - me.z;
            if (ddx * ddx + ddy * ddy + ddz * ddz > r2) continue;
            let b = null;
            try {
              b = bot.blockAt(new Vec3(bx + dx, by + sy, bz + dz));
            } catch {
              b = null; // unloaded chunk edge — skip the cell
            }
            if (/^nether_brick/.test(b?.name || "")) return { x: bx + dx, y: by + sy, z: bz + dz };
          }
        }
      }
    }
    return null;
  }

  _foodPts(bot) {
    return foodNutrition((bot?.inventory?.items() || []).filter((i) => FOOD_RE.test(i.name)));
  }
  _cookedPts(bot) {
    return foodNutrition((bot?.inventory?.items() || []).filter((i) => COOKED_RE.test(i.name)));
  }

  _invSig(bot) {
    // Names, not counts: crafting a third stone pickaxe must not reset the
    // stall clock — acquiring a NEW kind of key item is progress, duping one
    // owned is the spin we are watching for (run 175035: TIMEBOX not STALL).
    // Obsidian and diamond are the exception. The portal mine stands on one
    // sheet, so the name is already in the bag at 1 and further blocks would
    // never reset the 4min window (run 174747 stalled at mined 4/10).
    // Blaze rods and ender pearls are the same exception: the name is in
    // the bag at 1, and another rod or pearl is fortress progress.
    const sig = new Set();
    let obsidian = 0;
    let diamond = 0;
    let blazeRod = 0;
    let enderPearl = 0;
    for (const it of invAll(bot)) {
      if (KEY_ITEM_RE.test(it.name)) sig.add(it.name);
      if (it.name === "obsidian") obsidian += it.count || 0;
      if (it.name === "diamond") diamond += it.count || 0;
      if (it.name === "blaze_rod") blazeRod += it.count || 0;
      if (it.name === "ender_pearl") enderPearl += it.count || 0;
    }
    sig.add(`obsidian=${obsidian}`);
    sig.add(`diamond=${diamond}`);
    sig.add(`blaze_rod=${blazeRod}`);
    sig.add(`ender_pearl=${enderPearl}`);
    sig.add(`food=${this._foodPts(bot)}`);
    return [...sig].sort().join("|");
  }

  _has(bot, re) {
    const test = typeof re === "string" ? (n) => n === re : (n) => re.test(n);
    return invAll(bot).some((i) => test(i.name) && i.count > 0);
  }

  _count(bot, re) {
    const test = typeof re === "string" ? (n) => n === re : (n) => re.test(n);
    return invAll(bot).reduce((n, i) => n + (test(i.name) ? i.count : 0), 0);
  }

  // furnace item OR a furnace block standing within reach — cookFoodStock
  // deploys it, so inventory-only checks flip gates off mid-smelt
  _furnaceReady(bot) {
    if (this._has(bot, "furnace")) return true;
    try {
      return !!bot?.findBlock?.({ matching: (b) => b?.name === "furnace", maxDistance: 16 });
    } catch {
      return false;
    }
  }

  _lagSpike(why) {
    this.counters.server_lag_spikes += 1;
    this.event("lag_spike", why);
    this.log?.(`[harness] lag spike: ${why}`);
  }

  _sample() {
    if (this.finished) return;
    const bot = this.bot;
    const now = Date.now();
    const dt = now - this._lastT;
    this._lastT = now;
    const drift = Math.max(0, dt - this.sampleMs);
    this.totalDriftMs += drift;
    this.maxDriftMs = Math.max(this.maxDriftMs, drift);

    // server/client tick lag: sampler drift >5s means the event loop (or the
    // server) stalled a tick that should have fired 5s ago
    if (dt - this.sampleMs > 5000) {
      this.lagSpikeMs += drift;
      this._lagSpike(`tick drift ${dt}ms`);
    }
    const tod = bot?.time?.timeOfDay;
    const dim = String(bot?.game?.dimension || "");
    if (typeof tod === "number" && Number.isFinite(tod)) {
      if (this._lastTimeOfDay != null && this._lastTickDim === dim) {
        const delta = (((tod - this._lastTimeOfDay) % 24000) + 24000) % 24000;
        if (delta <= 12000) this.simTicks += delta;
      }
      this._lastTimeOfDay = tod;
      this._lastTickDim = dim;
    } else {
      this._lastTimeOfDay = null;
      this._lastTickDim = null;
    }
    // accumulate BEFORE the entity guard: a null-entity sample right after a
    // freeze would otherwise drop the whole parked span and burn the splits
    if (dt > 10000) this._parkMs += dt - 10000; // frozen span — not bot time
    // a dropped socket is parked time, not bot work — bill it BEFORE the
    // entity guard too, so a null-entity sample mid-reconnect still lands on
    // lag_parked instead of inflating whatever step was in flight
    if (this._disconnectedAt) this.actTimes.set("lag_parked", (this.actTimes.get("lag_parked") || 0) + dt);

    if (!bot?.entity) return;
    const elapsed = now - this.t0 - (this.activeClock ? this._parkMs : 0);
    const hp = bot.health ?? 0;
    const alive = hp > 0;

    // fold in counters bumped below the log layer (wet rejects et al) —
    // authoritative source, never decrement
    const ext = getCounters();
    for (const k of Object.keys(ext)) {
      if (ext[k] > (this.counters[k] || 0)) this.counters[k] = ext[k];
    }

    // -- time attribution: combat reflex overrides whatever is tagged.
    // A frozen host parks every clock equally — bill only the first 10s of a
    // giant gap to the current action and the rest to lag_parked, so a park
    // does not masquerade as 15 min of work inside one step.
    const engaged = this.combat && now < (this.combat._engagedUntil || 0);
    const label = !alive ? "dead" : engaged ? "combat" : getAct() || `idle:${this.state?.phase || "?"}`;
    const billed = Math.min(dt, 10000);
    // while the socket is down the whole span was already billed to
    // lag_parked above — a reconnect gap must not read as step work
    if (!this._disconnectedAt) {
      this.actTimes.set(label, (this.actTimes.get(label) || 0) + billed);
      if (dt > billed) this.actTimes.set("lag_parked", (this.actTimes.get("lag_parked") || 0) + (dt - billed));
    }

    // -- night-seal bookkeeping: the FIRST sealed night wait is exempt from
    //    the stall clock and restarts the split-1 timer when it ends.
    //    All burrow-family tags at night count — the act tag flips to
    //    "sealNightHole"/"burrowForNight" during the 4s hold beats, and a
    //    narrow tag there is what let the first sealed night trip the
    //    stall watchdog mid-hold.
    const todN = bot.time?.timeOfDay ?? 0;
    const mcNight = todN >= 12541 && todN <= 23458;
    const actN = getAct();
    const sealedWait =
      mcNight &&
      alive &&
      (actN === "nightSealWait" || actN === "sealNightHole" || actN === "burrowForNight" || actN === "breakOutOfHole");
    if (sealedWait && !this._exemptedNight) this._sealedNightActive = true;
    // The exemption spans the WHOLE first sealed night — dawn roof-digging
    // flips the act tag off the burrow family for a tick while it is still
    // game-night, and ending the exemption on that flicker let the stall
    // watchdog eat the remaining hold (run 201439, STALL at maxD=18.1m).
    if (this._sealedNightActive) {
      this._split1BaseElapsed = elapsed;
      this._split2BaseElapsed = elapsed;
      this._split3BaseElapsed = elapsed;
      this._split4BaseElapsed = elapsed;
      this._nightWaitMs += Math.min(dt, 10000); // first night exempts maxMs too
      if (!mcNight) {
        this._sealedNightActive = false;
        this._exemptedNight = true;
        this._split1BaseElapsed = elapsed; // "(или выхода из норы)"
        // The stall window restarts at dawn too: pre-seal wander debt
        // (_stallActiveMs + the trailing position ring) rides through the
        // exempt night untouched — the freeze only stops it GROWING — and
        // one run died to "active=250s maxD=0.0m" two seconds after sunrise
        // for a hold the watchdog itself had parked.
        this._stallReset();
        this.event("night_wait_end", "first sealed night over — split clocks restarted");
      }
    }
    this._wasSealedWait = sealedWait;

    // -- phase transitions into the blackbox
    const ph = this._phaseSafe();
    if (ph !== this._lastPhase) {
      this.counters.phase_changes += 1;
      this.event("phase", `${this._lastPhase} -> ${ph}`);
      this._lastPhase = ph;
    }

    // -- milestone first-seen
    for (const [name, test] of MILESTONES) {
      if (!this.milestones.has(name)) {
        try {
          if (test(bot, this)) {
            this.milestones.set(name, elapsed);
            this.event("milestone", name);
          }
        } catch {
          /* ignore */
        }
      }
    }

    // A portal cross changes dimension between samples. That teleport is not
    // a 4-minute stall — drop the window once per transition.
    const dimNow = String(bot.game?.dimension ?? "");
    if (this._lastDim != null && dimNow !== this._lastDim) this._stallReset();
    this._lastDim = dimNow;

    // -- stall watchdog (active time only: one exempted sealed night does not count)
    // checkpointSave/Done hold the bot still by design — a world copy is
    // host-park work, not bot idling (the 041630 copy ran 266s inside it)
    const ckHold = actN === "checkpointSave" || actN === "checkpointDone";
    // a dead socket parks the watchdog too — disconnected time bills to
    // lag_parked above and is not "active without key-item progress"
    const inactive = this._disconnectedAt || this._sealedNightActive || (sealedWait && !this._exemptedNight) || ckHold;
    if (alive && !inactive) {
      const sig = this._invSig(bot);
      if (this._sig == null) this._sig = sig;
      if (sig !== this._sig) {
        // key-item progress resets the window — and re-arms the bounded
        // work resets noteWork() spends (a real find proves the hunt)
        this._sig = sig;
        this._workResets = 0;
        this._stallReset();
      }
      const gap = now - this._stallLastT;
      this._stallActiveMs += Math.min(gap, 5000); // cap: a lag spike must not gift active time
      const p = bot.entity.position;
      // run 044623: a nether exploration leg died at 4.2min — alive, moving
      // (circling a trap) and digging tunnels, but zero key-item progress.
      // Nether/blaze legs get a longer window (RUN_NETHER_STALL_MS; the base
      // stall window stays the floor) and _netherProgress resets it only on
      // REAL ground won — position wiggles inside one radius still stall.
      const netherLeg = this._inNether(bot) || /^(nether|blaze)$/.test(String(ph || ""));
      const stallMs = netherLeg ? Math.max(this.stallMs, this.netherStallMs) : this.stallMs;
      // 3D distance: a mine descent holds X/Z inside 2m while digging DOWN —
      // y must count or real shaft work reads as a stall (run 193320)
      this._stallPts.push({ x: p.x, y: p.y, z: p.z, t: now });
      // only the TRAILING stallMs window counts — a 200m trek that ended in a
      // wedge still trips the watchdog once the tail drops out of the window
      while (this._stallPts.length && now - this._stallPts[0].t > stallMs) this._stallPts.shift();
      // the cap tracks the window: a 6m nether window at a fast sampler must
      // not lose its tail to a bound sized for 4m of default ticks
      const ptsCap = Math.max(1200, Math.ceil(stallMs / Math.max(50, this.sampleMs)) + 30);
      if (this._stallPts.length > ptsCap) this._stallPts.shift();
      // position progress needs the live nether frame — a blaze phase
      // ratcheted into the overworld must not re-anchor on overworld coords
      if (this._inNether(bot)) this._netherProgress(p);
      if (this._stallActiveMs >= stallMs && this._stallPts.length > 4) {
        const mx = this._stallPts.reduce((a, q) => a + q.x, 0) / this._stallPts.length;
        const my = this._stallPts.reduce((a, q) => a + q.y, 0) / this._stallPts.length;
        const mz = this._stallPts.reduce((a, q) => a + q.z, 0) / this._stallPts.length;
        let maxD = 0;
        // dy is weighted 1.5x so vertical shaft work counts more than a flat
        // wander of the same size (run 174453: +18y escape climb read maxD=3.1)
        for (const q of this._stallPts) maxD = Math.max(maxD, Math.hypot(q.x - mx, q.z - mz, (q.y - my) * 1.5));
        // Net window displacement: a staircase descent holds X/Z inside ~2m
        // and its centroid-distance tops out ~half the shaft depth (<20m) —
        // pure vertical work read as a stall even though the bot moved 25m
        // (the 18:32 restore run died mid-descent at maxD≈10). A pacing bot
        // ends the window where it began, so net displacement stays tiny.
        const f = this._stallPts[0];
        const l = this._stallPts[this._stallPts.length - 1];
        const netD = Math.hypot(l.x - f.x, l.y - f.y, l.z - f.z);
        // shaft-digging escape hatch: crossing >=3 block boundaries vertically
        // inside the window is real work even when the wander radius stays
        // small. y RANGE (not net dy) — a pickless fist-climb rises ~1blk/min
        // and still clears 3 (keep-world run 214615 died at +3); jump-in-place
        // stays inside a ~1.25m arc and can never fake three full blocks.
        const dy = Math.abs(l.y - f.y);
        let yLo = this._stallPts[0].y;
        let yHi = yLo;
        for (const q of this._stallPts) {
          if (q.y < yLo) yLo = q.y;
          if (q.y > yHi) yHi = q.y;
        }
        const yRange = Math.max(dy, yHi - yLo);
        if (maxD <= this.stallR && netD <= 12 && yRange < 3 && !this.stopReason) {
          this._stallWinUsed = stallMs; // report the window that actually fired
          this.event("stall", `active=${Math.round(this._stallActiveMs / 1000)}s maxD=${maxD.toFixed(1)}m dy=${dy.toFixed(1)}m win=${Math.round(stallMs / 60000)}m no key-item progress`);
          this._stop("STALL_DETECTED");
        }
      }
    }
    this._stallLastT = now;

    // -- splits
    const s = this.splits;
    if (!s.split1_stone_tools.passedAt) {
      // run 175634/182212: a keep-world resume starts PAST the stone era
      // (raw_iron/ingots in the bag, still a wooden sword) and can never
      // satisfy the kit regex — iron-age loot or a post-stone phase
      // auto-passes the gate before it burns to SPLIT_1_TIMEOUT.
      if (this._netherResume(bot, ph)) {
        s.split1_stone_tools.passedAt = elapsed;
        this.event("split", "SPLIT_1 auto-passed (nether resume)");
      } else {
        const pastStone =
          this._count(bot, /^raw_iron$/) > 0 ||
          this._count(bot, /^iron_ingot$/) > 0 ||
          this._count(bot, /^diamond$/) > 0 ||
          /^(iron|food_armor|diamond|portal|nether|blaze|pearls|eyes|stronghold|end|dragon|clear)$/.test(ph);
        // >=stone tiers count too: a checkpoint-resumed run already carries
        // iron kit and can never satisfy a literal stone_(axe|sword) — it
        // would SPLIT_1_TIMEOUT on a strictly better kit (live run 042912).
        const kit =
          this._has(bot, /^(stone|iron|diamond|netherite)_pickaxe$/) &&
          this._has(bot, /^(stone|iron|diamond|netherite)_(axe|sword)$/) &&
          this._furnaceReady(bot) &&
          this._count(bot, /^(cobblestone|cobbled_deepslate|blackstone)$/) >= 8;
        if (pastStone || kit) {
          s.split1_stone_tools.passedAt = elapsed;
          this.event("split", pastStone ? "SPLIT_1 auto-passed (past stone era)" : `SPLIT_1 passed ${fmtClock(elapsed)}`);
        } else if (elapsed - this._split1BaseElapsed > this.split1Ms) {
          this._stop("SPLIT_1_TIMEOUT");
        }
      }
    }
    if (!s.split2_mine_ready.passedAt) {
      // run 212701: SPLIT_3 passed at 01:56 (shield+iron_pick+bucket, phase
      // diamond) yet the hp/food/furnace gate never re-satisfied and the
      // run still died SPLIT_2_TIMEOUT at 18:11 — iron-age evidence must
      // auto-pass the surface-prep gate the same way pastStone rescues
      // SPLIT_1 (split3 already passed is proof enough on its own).
      if (this._netherResume(bot, ph)) {
        s.split2_mine_ready.passedAt = elapsed;
        this.event("split", "SPLIT_2 auto-passed (nether resume)");
      } else {
        const pastSurface =
          s.split3_iron_kit.passedAt != null ||
          this._count(bot, /^raw_iron$/) > 0 ||
          this._count(bot, /^iron_ingot$/) > 0 ||
          this._count(bot, /^shield$/) > 0 ||
          /^(iron|food_armor|diamond|portal|nether|blaze|pearls|eyes|stronghold|end|dragon|clear)$/.test(ph);
        // furnace must be in the BAG: _furnaceReady() also passes on a
        // deployed block within 16m, and the checkpoint then saved a world
        // whose bot walked off furnace-less (170641/175639: furnace=0 after
        // restore with cobble x107)
        if (pastSurface) {
          s.split2_mine_ready.passedAt = elapsed;
          this.event("split", "SPLIT_2 auto-passed (past surface prep)");
        } else if (hp >= 16 && this._foodPts(bot) >= 16 && this._has(bot, "furnace")) {
          s.split2_mine_ready.passedAt = elapsed;
          this.event("split", `SPLIT_2 passed ${fmtClock(elapsed)}`);
        } else if (elapsed - this._split2BaseElapsed > this.split2Ms) {
          this._stop("SPLIT_2_TIMEOUT");
        }
      }
    }
    if (!s.split3_iron_kit.passedAt) {
      if (this._netherResume(bot, ph)) {
        s.split3_iron_kit.passedAt = elapsed;
        this.event("split", "SPLIT_3 auto-passed (nether resume)");
      } else if (this._has(bot, "shield") && this._has(bot, "iron_pickaxe") && this._has(bot, /^(bucket|water_bucket|lava_bucket|milk_bucket)$/)) {
        s.split3_iron_kit.passedAt = elapsed;
        this.event("split", `SPLIT_3 passed ${fmtClock(elapsed)}`);
      } else if (elapsed - this._split3BaseElapsed > this.split3Ms) {
        this._stop("SPLIT_3_TIMEOUT");
      }
    }
    if (!s.split4_nether_entry.passedAt) {
      // dim is authoritative — bot.game.dimension flips to the_nether once
      // the portal cross lands (insurance.js writes the same field into
      // the inv JSON as "dim"). The nether_portal milestone is the
      // portal-lit fallback: it latches on a real nether_portal block
      // within 12m, so standing at a lit frame counts before the dim flip.
      const inNether = this._inNether(bot);
      if (inNether || this.milestones.has("nether_portal")) {
        s.split4_nether_entry.passedAt = elapsed;
        this._netherEntryElapsed = elapsed;
        this.event("split", `SPLIT_4 passed ${fmtClock(elapsed)}`);
        // Spawn-already-in-nether has no dimension *change* (first sample).
        // One reset so that cross does not look like a 4-minute stall.
        if (inNether && !this._stallResetOnNether) {
          this._stallResetOnNether = true;
          this._stallReset();
        }
      } else if (elapsed - this._split4BaseElapsed > this.split4Ms) {
        this._stop("SPLIT_4_TIMEOUT");
      }
    }
    if (s.split4_nether_entry.passedAt != null && this._netherEntryElapsed == null) {
      this._netherEntryElapsed = s.split4_nether_entry.passedAt;
    }
    if (s.split4_nether_entry.passedAt != null && !this.stopReason) {
      if (!s.split5_blaze_rods.passedAt) {
        if (this._count(bot, "blaze_rod") >= 7) {
          s.split5_blaze_rods.passedAt = elapsed;
          this.event("split", `SPLIT_5 passed ${fmtClock(elapsed)}`);
          this._updateSplit5TargetMetrics(elapsed);
          if (this.runTarget === "split5" && this.deaths === 0 && !this.stopReason) {
            this._stop("TARGET_REACHED");
          }
        } else if (elapsed - this._netherEntryElapsed > this.split5Ms) {
          this._stop("SPLIT_5_TIMEOUT");
        }
      }
      if (!s.split6_stronghold_ready.passedAt && !this.stopReason) {
        if (
          this._count(bot, "blaze_rod") >= 7 &&
          this._count(bot, "ender_pearl") >= 12 &&
          this._inOverworld(bot)
        ) {
          s.split6_stronghold_ready.passedAt = elapsed;
          this.event("split", `SPLIT_6 passed ${fmtClock(elapsed)}`);
        } else if (elapsed - this._netherEntryElapsed > this.split6Ms) {
          this._stop("SPLIT_6_TIMEOUT");
        }
      }
    }
    if (elapsed - this._nightWaitMs >= this.maxMs && !this.stopReason) {
      // past the hard box: a failed split-3 gate owns the reason when its own
      // deadline has also passed; otherwise this is a plain timebox cut
      this._stop(!s.split3_iron_kit.passedAt && elapsed - this._split3BaseElapsed >= this.split3Ms ? "SPLIT_3_TIMEOUT" : "TIMEBOX");
    }
    if (this.activeClock && now - this.t0 >= this.wallCapMs && !this.stopReason) {
      this._stop("TIMEBOX_WALL");
    }

    // -- world checkpoint once the mine-entry gate is truly met. Re-checked
    // on EVERY sample while the SPLIT_2 conditions hold and no save exists:
    // run 165448 logged "bad kit" on wood, the dusk top-up then fixed logs,
    // but the save never re-ran — a refusal must not be permanent.
    if (
      !this.noCheckpoint &&
      !this._checkpointDone &&
      !this._checkpointBusy &&
      now >= this._ckRetryAt &&
      alive &&
      hp >= 16 &&
      this._foodPts(bot) >= 16 &&
      this._has(bot, "furnace")
    ) {
      // The restore point must be self-sufficient: run 111652 saved it at
      // the bottom of a mine (82,14,123) with no wood and no table, so
      // every --restore after that spawned into a crippled kit. Require a
      // surface position plus wood+table stock; a failed gate just retries
      // on a later sample.
      const y = bot.entity?.position?.y;
      const table = this._count(bot, "crafting_table");
      const logs = this._count(bot, /_log$/);
      const planks = this._count(bot, /_planks$/);
      const pick = this._has(bot, /^(stone|iron|diamond|netherite)_pickaxe$/);
      const blade = this._has(bot, /^(stone|iron|diamond|netherite)_(axe|sword)$/);
      const kitOk =
        y >= 60 &&
        table > 0 &&
        this._has(bot, "furnace") &&
        pick &&
        blade &&
        this._foodPts(bot) >= 16 &&
        (logs >= 5 || planks >= 16);
      if (!kitOk) {
        // once per distinct failure signature — this re-fires every sample
        // while SPLIT_2 holds, and an unchanged reason must not spam
        const why = `y=${Math.floor(y ?? -1)} table=${table} logs=${logs} planks=${planks} pick=${pick ? 1 : 0} blade=${blade ? 1 : 0}`;
        if (why !== this._ckSkipWhy) {
          this._ckSkipWhy = why;
          this.log?.(`[harness] split2 checkpoint skipped — bad kit (${why})`);
          this.event("checkpoint_skip", why);
        }
      } else {
        this._checkpointBusy = true;
        this._makeCheckpoint().catch((err) => this.log?.(`[harness] checkpoint failed ${err?.message || err}`));
      }
    }

    // -- split3 restore point: the iron kit is the last station before the
    // portal trek, so the moment shield + a carried bucket + an iron-or-
    // better pick are all in the bag (off-hand included — _has reads invAll)
    // the world gets a second snapshot a --restore lands on past the whole
    // iron phase. Same every-sample re-eval as the split2 gate: one landed
    // save latches _checkpointDone3, a failed copy retries after _ckRetryAt.
    if (
      !this.noCheckpoint &&
      !this._checkpointDone3 &&
      !this._checkpointBusy &&
      now >= this._ckRetryAt &&
      alive &&
      this._has(bot, "shield") &&
      this._has(bot, /^(iron|diamond|netherite)_pickaxe$/) &&
      this._has(bot, /^(bucket|water_bucket|lava_bucket|milk_bucket)$/)
    ) {
      this._checkpointBusy = true;
      this._makeCheckpoint({ tag: "split3_iron_ready", gate: "split3", doneProp: "_checkpointDone3" }).catch((err) =>
        this.log?.(`[harness] checkpoint failed ${err?.message || err}`)
      );
    }

    // -- split3 kit UPGRADE (same-tag re-save): the gate above latches on
    // the FIRST shield+pick+any-bucket kit, which can be a starved bag —
    // an empty bucket at depth restores into a run that can never stage
    // cast water (230643). Once the bot is back on the surface (y>=55)
    // holding the finished portal kit — water_bucket + flint_and_steel +
    // an iron-tier pick + shield — hand _makeCheckpoint another pass at
    // the same tag. Its keep/overwrite compare only lets a strictly
    // better state land: this kit counts as strictly better than a save
    // missing water_bucket, so a same-or-worse bag costs one checkpoint
    // .json read and nothing else. Paced by _ckRetryAt so a held kit
    // can't burn a save-all every sample.
    if (
      !this.noCheckpoint &&
      this._checkpointDone3 &&
      !this._checkpointBusy &&
      now >= this._ckRetryAt &&
      alive &&
      (bot.entity?.position?.y ?? -1) >= 55 &&
      this._count(bot, "water_bucket") >= 1 &&
      this._has(bot, "flint_and_steel") &&
      this._has(bot, /^(iron|diamond|netherite)_pickaxe$/) &&
      this._has(bot, "shield")
    ) {
      this._checkpointBusy = true;
      this._ckRetryAt = now + 30000; // upgrade attempts pace at 30s, not per-sample
      this._makeCheckpoint({ tag: "split3_iron_ready", gate: "split3", doneProp: "_checkpointDone3" }).catch((err) =>
        this.log?.(`[harness] checkpoint failed ${err?.message || err}`)
      );
    }

    // -- split3 SURFACE restore point: a --restore onto this tag skips the
    // 7-13min post-mine climb, so the save must prove the bot is genuinely
    // UP — y>=58 under real open sky (errandSkyOpen walks the column over
    // the head; a skylight leak at depth reads skyLight>=4 on the feet and
    // would bank a still-underground world) and hp>=12 to survive the
    // portal trek. The kit is the SPLIT_3 set plus the lighter: shield +
    // an iron-tier pick + any carried bucket + flint_and_steel.
    // UPGRADE rule: the gate re-fires every ~30s while the kit holds and
    // each pass hands _makeCheckpoint the live bag — its keep/overwrite
    // compare lands the rewrite when water_bucket>=1 or a two-log wood
    // bank newly appears (the full portal-prep pair), and a same-or-worse
    // bag costs one checkpoint .json read. Paced on _ckSurfAt — the iron
    // upgrade above claims every 30s slot on the shared _ckRetryAt, so a
    // shared clock would starve this tag forever; the busy flag alone
    // serializes the two families (both can fire in one run).
    if (
      !this.noCheckpoint &&
      !this._checkpointBusy &&
      now >= this._ckSurfAt &&
      alive &&
      hp >= 12 &&
      (bot.entity?.position?.y ?? -1) >= 58 &&
      errandSkyOpen(bot) &&
      this._has(bot, "shield") &&
      this._has(bot, /^(iron|diamond|netherite)_pickaxe$/) &&
      this._has(bot, /^(bucket|water_bucket|lava_bucket|milk_bucket)$/) &&
      this._has(bot, "flint_and_steel")
    ) {
      this._checkpointBusy = true;
      this._ckSurfAt = now + 30000; // ~30s write pacing, same pattern as _ckRetryAt
      this._makeCheckpoint({
        tag: "split3_surface_ready",
        gate: "split3_surface",
        doneProp: "_checkpointDoneSurf",
        retryProp: "_ckSurfAt",
      }).catch((err) => this.log?.(`[harness] checkpoint failed ${err?.message || err}`));
    }

    // -- split4 restore point: the portal cross is the point of no return
    // for the overworld kit, so the moment SPLIT_4 passes the world gets a
    // third snapshot a --restore lands on inside the nether. Same every-
    // sample re-eval as the split3 gate: one landed save latches
    // _checkpointDone4, a failed copy retries after _ckRetryAt.
    if (
      !this.noCheckpoint &&
      !this._checkpointDone4 &&
      !this._checkpointBusy &&
      now >= this._ckRetryAt &&
      alive &&
      s.split4_nether_entry.passedAt != null
    ) {
      this._checkpointBusy = true;
      this._makeCheckpoint({ tag: "split4_nether_entered", gate: "split4", doneProp: "_checkpointDone4" }).catch((err) =>
        this.log?.(`[harness] checkpoint failed ${err?.message || err}`)
      );
    }

    // -- split5 restore point: seven blaze rods is the fortress payout.
    // Same every-sample re-eval as split4: one landed save latches
    // _checkpointDone5, a failed copy retries after _ckRetryAt.
    if (
      !this.noCheckpoint &&
      !this._checkpointDone5 &&
      !this._checkpointBusy &&
      now >= this._ckRetryAt &&
      alive &&
      s.split5_blaze_rods.passedAt != null
    ) {
      this._checkpointBusy = true;
      this._makeCheckpoint({ tag: "split5_blaze_done", gate: "split5", doneProp: "_checkpointDone5" }).catch((err) =>
        this.log?.(`[harness] checkpoint failed ${err?.message || err}`)
      );
    }

    // -- split5 FORTRESS-CONTACT restore point: first verified contact is a
    // nether_brick cell inside 16m at hp>=14. state.fortressContact is the
    // first-true latch (phaseNetherBlaze stamps it off its detector, the
    // roof descent stamps it on landing, and the probe below stamps it when
    // neither saw the deck). A --restore on this tag lands back AT the
    // structure instead of re-running the whole fortress sweep.
    // Run 26: the bot fought blazes at y94-105 — ABOVE the y46..84 belt
    // lattice the phase latch reads — so the flag never latched and this
    // dir was never written. _fortressBrickNear is the height-agnostic
    // fallback: the first nether_bricks touch <=16m arms the flag and the
    // SAME sample fires save-all + snapshot on its own _ckFortAt clock —
    // not the shared _ckRetryAt the split3 upgrade keeps re-claiming.
    const fortBrick =
      !this.noCheckpoint && !this._checkpointDoneFort && !this._checkpointBusy && alive && hp >= 14 && this._inNether(bot)
        ? this._fortressBrickNear(bot, 16)
        : null;
    if (fortBrick && this.state && !this.state.fortressContact) {
      this.state.fortressContact = { x: fortBrick.x, y: fortBrick.y, z: fortBrick.z, at: Date.now() };
      this.log?.(`[harness] fortress contact ${fortBrick.x},${fortBrick.y},${fortBrick.z} — checkpoint armed`);
    }
    if (
      !this.noCheckpoint &&
      !this._checkpointDoneFort &&
      !this._checkpointBusy &&
      now >= this._ckFortAt &&
      alive &&
      hp >= 14 &&
      this._inNether(bot) &&
      fortBrick &&
      this.state?.fortressContact
    ) {
      this._checkpointBusy = true;
      this._makeCheckpoint({
        tag: "split5_fortress_found",
        gate: "split5_fortress",
        doneProp: "_checkpointDoneFort",
        retryProp: "_ckFortAt",
      }).catch((err) => this.log?.(`[harness] checkpoint failed ${err?.message || err}`));
    }

    // -- split6 restore point: rods + pearls back in the overworld.
    // Same latch as split4 (_checkpointDone6).
    if (
      !this.noCheckpoint &&
      !this._checkpointDone6 &&
      !this._checkpointBusy &&
      now >= this._ckRetryAt &&
      alive &&
      s.split6_stronghold_ready.passedAt != null
    ) {
      this._checkpointBusy = true;
      this._makeCheckpoint({ tag: "split6_ready_for_stronghold", gate: "split6", doneProp: "_checkpointDone6" }).catch((err) =>
        this.log?.(`[harness] checkpoint failed ${err?.message || err}`)
      );
    }

    // split4 pick: the classic route's diamond_pickaxe, wherever it lands.
    // No surface-y requirement. One save latches _checkpointDone4Pick.
    if (
      !this.noCheckpoint &&
      !this._checkpointDone4Pick &&
      !this._checkpointBusy &&
      now >= this._ckRetryAt &&
      alive &&
      this._has(bot, "diamond_pickaxe")
    ) {
      this._checkpointBusy = true;
      this._makeCheckpoint({ tag: "split4_diamond_pick", gate: "split4_pick", doneProp: "_checkpointDone4Pick" }).catch((err) =>
        this.log?.(`[harness] checkpoint failed ${err?.message || err}`)
      );
    }
  }

  _stallReset() {
    this._stallActiveMs = 0;
    this._stallPts = [];
    this._stallLastT = Date.now();
  }

  // Nether real-progress reset (run 044623: the exploration leg died at
  // 4.2min circling a trap — alive, digging tunnels, zero key items).
  // Only ground won counts; wiggles inside the same radius still stall.
  //  (1) frontier — anchor on state.netherPortalPos once nether-guard has
  //      written the frame (upgraded late if the first sample beat it),
  //      else the first nether position (the bot materializes inside it);
  //      every >=18m push past the farthest reach is new ground. A second
  //      portal's rewrite after the anchor latches is ignored — a stale
  //      anchor still self-heals on the first big read.
  //  (2) tunnel work — dig/place telemetry never reaches the watchdog, so
  //      a trailing window with net displacement >=8m AND yRange >=3 stands
  //      in for ">=25 blocks dug with real displacement". Approximation:
  //      a staircase commute can fake the shape; the >=8m net gate keeps
  //      pure circling from ever clearing it.
  _netherProgress(p) {
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.z)) return;
    const pp = this.state?.netherPortalPos;
    const ppOk = !!(pp && Number.isFinite(pp.x) && Number.isFinite(pp.z));
    if (!this._netherAnchor || (ppOk && !this._netherAnchorPortal)) {
      this._netherAnchor = ppOk
        ? { x: pp.x, y: Number.isFinite(pp.y) ? pp.y : p.y, z: pp.z }
        : { x: p.x, y: p.y, z: p.z };
      this._netherAnchorPortal = ppOk;
    }
    const a = this._netherAnchor;
    const d = Math.hypot(p.x - a.x, p.y - a.y, p.z - a.z);
    if (d >= this._netherMaxD + 18) {
      this._netherMaxD = d;
      this._stallReset();
      this.event("nether_progress", `frontier ${Math.round(d)}m from portal`);
      return;
    }
    const n = this._stallPts.length;
    if (n < 5) return;
    const f = this._stallPts[0];
    const l = this._stallPts[n - 1];
    const netD = Math.hypot(l.x - f.x, l.y - f.y, l.z - f.z);
    if (netD < 8) return;
    let yLo = f.y;
    let yHi = f.y;
    for (const q of this._stallPts) {
      if (q.y < yLo) yLo = q.y;
      if (q.y > yHi) yHi = q.y;
    }
    if (Math.max(Math.abs(l.y - f.y), yHi - yLo) < 3) return;
    // the event only logs resets that bought real time — a digging leg
    // fires this every few seconds and would flood the blackbox otherwise
    const was = this._stallActiveMs;
    this._stallReset();
    if (was >= 30000) this.event("nether_progress", `tunnel work netD=${netD.toFixed(1)}m`);
  }

  // Paper console channel. The harness never owns the java stdin — the
  // launchers do: run-parallel.sh / restore-and-run.sh feed Paper from a
  // FIFO (`tail -f $FIFO | java`, /tmp/mc-console-lane<N> and the legacy
  // /tmp/mc-console-in), and a foreign launcher can register a writer on
  // state.serverConsole / globalThis.__mcConsole instead. Returns true when
  // the line reached a channel; false means the caller falls back to an
  // in-game /command (the bot is op level 4 in ops.json).
  _consoleCmd(cmd) {
    const legit = this.legitRun === true || process.env.LEGIT_RUN === "1";
    if (legit && !isAllowedLegitConsoleCmd(cmd)) {
      throw new Error(`LEGIT_RUN=1: console command rejected: ${typeof cmd === "string" ? JSON.stringify(cmd) : Object.prototype.toString.call(cmd)}`);
    }
    const payload = legit ? cmd.trim() : cmd;
    try {
      const fn = this.state?.serverConsole || globalThis.__mcConsole;
      if (typeof fn === "function") {
        fn(payload);
        return true;
      }
    } catch {
      /* a dead writer falls through to the fifo/chat channels */
    }
    const fifos = [];
    if (process.env.MC_CONSOLE_FIFO) fifos.push(process.env.MC_CONSOLE_FIFO);
    fifos.push("/tmp/mc-console-in", "/tmp/mc-console-lane1");
    for (const f of fifos) {
      try {
        // O_NONBLOCK: a fifo no `tail -f` reads (the lane-1 launcher runs
        // java on < /dev/null) fails with ENXIO instead of parking the
        // sampler inside open() — a plain O_WRONLY open would block.
        const fd = fs.openSync(f, fs.constants.O_WRONLY | (fs.constants.O_NONBLOCK || 0o004000));
        try {
          fs.writeSync(fd, `${payload}\n`);
        } finally {
          fs.closeSync(fd);
        }
        return true;
      } catch {
        /* no reader / not a fifo — try the next candidate */
      }
    }
    return false;
  }

  // The split4 snapshot must prove the cross LANDED. SPLIT_4 also passes on
  // a lit portal within 12m, so the checkpoint once fired at the portal
  // mouth and banked an overworld region missing the just-built portal plus
  // a playerdata Pos still pointing at the frame — an unrestorable save.
  // Hold until the_nether has been the live dimension for >=2s (server
  // chunks and the player file are real by then); give up after ~20s.
  // state.netherPortalPos is already persisted by nether-guard — don't
  // gate on it.
  async _awaitNetherDim(bot) {
    let since = -1;
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline) {
      if (/the_nether/i.test(String(bot?.game?.dimension || ""))) {
        if (since < 0) since = Date.now();
        else if (Date.now() - since >= 2000) return true;
      } else {
        since = -1; // a flicker back to the overworld restarts the settle
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    return false;
  }

  // "Saved the game" in logs/latest.log is the flush-complete line. The
  // launchers pipe java stdout where the harness can't see it, but Paper's
  // own log file lands under serverDir either way — read the bytes appended
  // after `off`. Bounded: a silent or rotated log never parks the copy.
  async _awaitSavedLine(logFile, off) {
    if (off < 0) return false;
    const deadline = Date.now() + 8000;
    let buf = "";
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 250));
      try {
        const size = fs.statSync(logFile).size;
        if (size > off) {
          const fd = fs.openSync(logFile, "r");
          try {
            const start = Math.max(off, size - 1048576); // tail window — the line lands at the end
            const b = Buffer.alloc(size - start);
            fs.readSync(fd, b, 0, b.length, start);
            buf = (buf + b.toString("utf8")).slice(-8192); // a split line survives the next poll
          } finally {
            fs.closeSync(fd);
          }
          off = size;
          if (/saved the game/i.test(buf)) return true;
        }
      } catch {
        /* rotated/missing mid-poll — the deadline bounds it */
      }
    }
    return false;
  }

  async _makeCheckpoint({ tag = "split2_ready_for_iron", gate = "split2", doneProp = "_checkpointDone", retryProp = "_ckRetryAt" } = {}) {
    const bot = this.bot;
    const dst = path.join(this.checkpointsDir, tag);
    const srcs = [this.worldName, `${this.worldName}_nether`, `${this.worldName}_the_end`].map((w) =>
      path.join(this.serverDir, w)
    );
    // Overwrite protection (run 154222): a keep-world resume can fire this
    // gate on a starving kit at 00:00 and rmSync a better same-tag snapshot.
    // If a checkpoint.json already sits in dst, score old vs the live kit —
    // only a strictly better state earns the overwrite. Unreadable meta
    // fails open (proceed to overwrite) rather than pinning a corrupt file.
    const ckFile = path.join(dst, "checkpoint.json");
    if (fs.existsSync(ckFile)) {
      let old = null;
      try {
        old = JSON.parse(fs.readFileSync(ckFile, "utf8"));
      } catch {
        old = null; // unreadable — fail open
      }
      if (old) {
        const fresh = {
          food: bot.food,
          hp: bot.health,
          cookedBank: this._cookedPts(bot),
          pos: fmtPos(bot),
          inventory: invAll(bot).map((i) => `${i.name} x${i.count}`),
        };
        // Portal-prep upgrade (run 230643): the score guard can pin a
        // restore that leaves the run unfinishable — a split3_iron_ready at
        // y=11 held an EMPTY bucket, zero wood and no lighter, and every
        // resume dug to y=-45 and stalled. A same-tag save carrying the
        // kit the old one lacked (water_bucket + stick-wood + a lighter)
        // wins the overwrite outright; the score compare still decides
        // ordinary kit-for-kit swaps.
        const ckInv = (meta) => {
          const m = new Map();
          for (const s of Array.isArray(meta?.inventory) ? meta.inventory : []) {
            const mm = typeof s === "string" ? s.match(/^(.*) x(\d+)$/) : null;
            if (mm) m.set(mm[1], (m.get(mm[1]) || 0) + Number(mm[2]));
          }
          return m;
        };
        const kitSum = (m, re) => [...m].reduce((n, [k, v]) => n + (re.test(k) ? v : 0), 0);
        const portalKit = (m) =>
          (m.get("water_bucket") || 0) >= 1 &&
          ((m.get("flint_and_steel") || 0) >= 1 || (m.get("fire_charge") || 0) >= 1) &&
          ((m.get("stick") || 0) >= 4 || kitSum(m, /_planks$/) >= 4 || kitSum(m, /(_log|_stem|_wood|_hyphae)$|^bamboo(_block)?$/) >= 2);
        // The _sample upgrade gate's kit — the full surface portal bag.
        // Counts as strictly better than a save missing water_bucket (the
        // empty-bucket split3 trap: no cast water can ever stage), whatever
        // the rest of the old inventory scored — the score compare below
        // still decides ordinary kit-for-kit swaps.
        const surfaceCastKit = (m) =>
          (m.get("water_bucket") || 0) >= 1 &&
          (m.get("flint_and_steel") || 0) >= 1 &&
          kitSum(m, /^(iron|diamond|netherite)_pickaxe$/) >= 1 &&
          (m.get("shield") || 0) >= 1;
        // split3_surface_ready's upgrade halves — the portal-prep pair.
        // Each compares on its own "newly present" basis: a water_bucket
        // landing upgrades a dry save, and a two-log wood bank landing
        // upgrades a water-only one (cast water + frame wood stage the
        // whole portal off this restore; more-of-the-same still falls to
        // the score compare).
        const surfaceWater = (m) => (m.get("water_bucket") || 0) >= 1;
        const surfaceWood = (m) => kitSum(m, /(_log|_stem|_wood|_hyphae)$|^bamboo(_block)?$/) >= 2;
        // split3_surface_ready's FULL-kit upgrade (run_20261119_113939): the
        // portal-prep pair alone can still pin a save that descends on zero
        // food — a starved snapshot outscored the stocked surface bag under
        // ckScore and every restore re-ran the bug. A fresh save holding
        // the whole departure set — y>=58 (meta.pos), water_bucket, the
        // lighter, an iron-tier pick, a 3-log wood bank (12 planks or 6
        // sticks cover it) and a 16-pt food bank at hp>=16 — beats any old
        // save that wasn't, whatever the score compare would have said.
        const metaY = (meta) => {
          const n = typeof meta?.pos === "string" ? Number(meta.pos.split(",")[1]) : NaN;
          return Number.isFinite(n) ? n : -1;
        };
        const surfaceReady = (m, meta) =>
          metaY(meta) >= 58 &&
          (m.get("water_bucket") || 0) >= 1 &&
          ((m.get("flint_and_steel") || 0) >= 1 || (m.get("fire_charge") || 0) >= 1) &&
          kitSum(m, /^(iron|diamond|netherite)_pickaxe$/) >= 1 &&
          (kitSum(m, /(_log|_stem|_wood|_hyphae)$|^bamboo(_block)?$/) >= 3 ||
            kitSum(m, /_planks$/) >= 12 ||
            (m.get("stick") || 0) >= 6) &&
          foodNutrition(Object.fromEntries(m)) >= 16 &&
          (meta?.hp || 0) >= 16;
        // run_20261119_132437: a 16-pt food bank is a portal-kit leg too —
        // the pinned save can carry water+wood+lighter and still ride down
        // on food_bank=0 (starved mid-shaft). On top of the portal kit
        // conditions, a live bag holding the kit AND the bank overwrites a
        // save whose bank came up short.
        const surfaceFood = (m) => foodNutrition(Object.fromEntries(m)) >= 16;
        const freshInv = ckInv(fresh);
        const oldInv = ckInv(old);
        const prepUpgrade =
          (portalKit(freshInv) && !portalKit(oldInv)) ||
          (surfaceCastKit(freshInv) && (oldInv.get("water_bucket") || 0) < 1) ||
          (surfaceWater(freshInv) && !surfaceWater(oldInv)) ||
          (surfaceWood(freshInv) && !surfaceWood(oldInv)) ||
          (surfaceReady(freshInv, fresh) && !surfaceReady(oldInv, old)) ||
          (portalKit(freshInv) && surfaceFood(freshInv) && !surfaceFood(oldInv));
        if (!prepUpgrade && ckScore(fresh) <= ckScore(old)) {
          this.log?.(`[harness] keeping existing ${tag} (better kit)`);
          this.event("checkpoint_skip", `existing ${tag} kept`);
          this[doneProp] = true; // latch — the gate must not re-fire every sample
          this.checkpointInfo = old;
          this._checkpointBusy = false; // caller set it; free the other gate
          return;
        }
      }
    }
    // run_20261119_145455: "checkpointDone" used to stay pinned after the
    // save and billed the next 109s of real work to a finished copy —
    // capture the caller's tag and hand it back when the write ends.
    const prevAct = getAct();
    act("checkpointSave");
    this.log?.(`[harness] ${gate} gate met — saving world checkpoint ${tag}`);
    this.event("checkpoint", `save-all -> ${tag}`);
    try {
      if (gate === "split4") {
        // Only snapshot once the_nether is the settled live dimension —
        // aborting hands the gate back to the next sample (retryProp
        // backoff) instead of banking another stale overworld save.
        if (!(await this._awaitNetherDim(bot))) {
          this.log?.(`[harness] ${tag} aborted — the_nether never settled within 20s`);
          this.event("checkpoint_skip", `${tag}: no settled nether dim`);
          this[retryProp] = Date.now() + 5000;
          return;
        }
      }
      if (!this._consoleCmd("save-off")) bot.chat("/save-off");
      await new Promise((r) => setTimeout(r, 500));
      const saveAt = Date.now();
      // "save-all flush" must reach the Paper CONSOLE: sync-chunk-writes is
      // false, so a bare copy races chunks still queued in memory. The
      // in-game /command is the fallback when no console channel exists.
      const logFile = path.join(this.serverDir, "logs", "latest.log");
      let logOff = -1;
      try {
        logOff = fs.statSync(logFile).size;
      } catch {
        /* no live log — the bounded settle below covers it */
      }
      if (!this._consoleCmd("save-all flush")) bot.chat("/save-all flush");
      if (!(await this._awaitSavedLine(logFile, logOff))) {
        await new Promise((r) => setTimeout(r, 2500)); // no log line — bounded settle
      }
      // The level save returns before the PLAYER file lands — a copy taken
      // too early restores a stale inventory (the split2 checkpoint once
      // restored cobble x4 instead of the bank the gate saw). Poll the
      // playerdata mtime until it proves the flush reached disk.
      const pdDir = path.join(this.serverDir, this.worldName, "playerdata");
      for (let i = 0; i < 24; i += 1) {
        await new Promise((r) => setTimeout(r, 500));
        try {
          const fresh = fs
            .readdirSync(pdDir)
            .filter((f) => f.endsWith(".dat"))
            .some((f) => fs.statSync(path.join(pdDir, f)).mtimeMs >= saveAt - 4000);
          if (fresh) break;
        } catch {
          /* dir may not exist on a fresh world */
        }
      }
      fs.mkdirSync(this.checkpointsDir, { recursive: true });
      fs.rmSync(dst, { recursive: true, force: true });
      fs.mkdirSync(dst, { recursive: true });
      // Async copy: a ~21MB cpSync froze the event loop 266s on a slow SATA
      // box and the Paper watchdog restarted the server mid-run (041630).
      // The filter keeps session.lock / *.lck out (a stale lock restores as
      // a boot-lock warning) and skips world logs/. The span is host-park
      // time — bill it to _parkMs so active-clock splits don't charge it.
      const cpAt = Date.now();
      try {
        for (const src of srcs) {
          if (!fs.existsSync(src)) continue;
          await fs.promises.cp(src, path.join(dst, path.basename(src)), {
            recursive: true,
            filter: (s) => {
              const b = path.basename(s);
              return b !== "session.lock" && !b.endsWith(".lck") && b !== "logs";
            },
          });
        }
      } finally {
        this._parkMs += Date.now() - cpAt;
      }
      // Snapshot sanity: the tag claims "in the nether", so the nether
      // world must have flushed at least one region file. Warn only —
      // never fail the run on a half-proven copy.
      if (gate === "split4" || gate === "split5_fortress") {
        try {
          const regDir = path.join(dst, `${this.worldName}_nether`, "DIM-1", "region");
          const mcas = fs.readdirSync(regDir).filter((f) => f.endsWith(".mca") && fs.statSync(path.join(regDir, f)).size > 0);
          if (!mcas.length) {
            this.log?.(`[harness] WARN ${tag}: ${this.worldName}_nether/DIM-1/region has no non-empty .mca — nether chunks may not have flushed`);
            this.event("checkpoint_warn", `${tag}: empty nether region`);
          }
        } catch {
          this.log?.(`[harness] WARN ${tag}: ${this.worldName}_nether/DIM-1/region missing in snapshot`);
          this.event("checkpoint_warn", `${tag}: nether region dir missing`);
        }
      }
      const meta = {
        tag,
        savedAt: new Date().toISOString(),
        elapsedSec: Math.round((Date.now() - this.t0) / 1000),
        pos: fmtPos(bot),
        hp: bot.health,
        food: bot.food,
        cookedBank: this._cookedPts(bot),
        inventory: invAll(bot).map((i) => `${i.name} x${i.count}`),
      };
      fs.writeFileSync(path.join(dst, "checkpoint.json"), JSON.stringify(meta, null, 2));
      this[doneProp] = true;
      this.checkpointInfo = meta;
      this.log?.(`[harness] checkpoint written ${dst}`);
      this.event("checkpoint_done", dst);
    } catch (err) {
      this.log?.(`[harness] checkpoint copy failed ${err?.message || err}`);
      // a persisting copy failure must not hot-loop — back off on the
      // caller's clock (split3_surface_ready paces on its own _ckSurfAt)
      this[retryProp] = Date.now() + 15000;
    } finally {
      try {
        if (!this._consoleCmd("save-on")) bot.chat("/save-on");
      } catch {
        /* ignore */
      }
      this._checkpointBusy = false; // a failed save isn't saved — let the gate retry
      // Restore the tag the save hijacked — but only while the tag is
      // still ours: the main loop may have set a fresh act during the
      // 60s+ copy, and reverting that back to prevAct would be the same
      // stale-tag bug in the other direction.
      const curAct = getAct();
      if (curAct === "checkpointSave" || curAct === "checkpointDone") act(prevAct || "checkpointDone");
    }
  }

  _updateSplit5TargetMetrics(elapsed) {
    const entryElapsed = this.splits?.split4_nether_entry?.passedAt;
    if (entryElapsed != null) this.targetMetrics.preparationMs = Math.max(0, entryElapsed);
    const entryWall = entryElapsed != null ? this.t0 + entryElapsed : null;
    const fortressAt =
      Number(this.state?.plannerMetrics?.fortressFoundAt || 0) ||
      Number(this.state?.fortressContact?.at || this.state?.fortressContact?.t || 0) ||
      null;
    const fortressGoalAt = Number(this.state?.plannerMetrics?.fortressGoalAcceptedAt || 0) || entryWall;
    if (fortressGoalAt != null && fortressAt) this.targetMetrics.fortressSearchMs = Math.max(0, fortressAt - fortressGoalAt);
    const firstFightAt = Number(this.state?.plannerMetrics?.firstPreparedFightAt || 0) || null;
    if (firstFightAt) this.targetMetrics.firstPreparedFightToSevenMs = Math.max(0, Date.now() - firstFightAt);
    this.event(
      "target_metrics",
      `prep=${this.targetMetrics.preparationMs != null ? fmtClock(this.targetMetrics.preparationMs) : "?"} fortress=${this.targetMetrics.fortressSearchMs != null ? fmtClock(this.targetMetrics.fortressSearchMs) : "?"} fight7=${this.targetMetrics.firstPreparedFightToSevenMs != null ? fmtClock(this.targetMetrics.firstPreparedFightToSevenMs) : "?"}`
    );
    return this.targetMetrics;
  }

  finalizeReason({ clear, connectionDead } = {}) {
    if (this.stopReason) return this.stopReason;
    if (clear) return "CLEAR";
    if (connectionDead) return "CONNECTION_LOST";
    return "TIMEBOX";
  }

  _splitGateRow(name, s, elapsed) {
    const at = s.passedAt != null ? fmtClock(s.passedAt) : "—";
    const status = s.passedAt != null ? "PASS" : elapsed > s.deadlineMs ? "FAIL (timeout)" : "pending at cutoff";
    return `| ${name} | ${s.desc} | ${fmtClock(s.deadlineMs)} | ${at} | ${status} |`;
  }

  writeReport(stopReason, ctx = {}) {
    if (this._reportWritten) return this._reportWritten;
    this.finished = true;
    if (this._sampleTimer) clearInterval(this._sampleTimer);
    try {
      if (this._kaHandler) this.bot?._client?.off?.("keep_alive", this._kaHandler);
    } catch {
      /* ignore */
    }
    const bot = this.bot;
    const tEnd = Date.now();
    const wall = tEnd - this.t0;
    const elapsed = wall - (this.activeClock ? this._parkMs : 0);
    const hp = bot?.health ?? -1;
    const food = bot?.food ?? -1;
    const inv = invAll(bot).map((i) => `${i.name} x${i.count}`);
    const startDate = new Date(this.t0);
    const runId = `run_${fmtStamp(startDate)}_${stopReason}`;
    const headSha = ctx.headSha ?? this.meta?.headSha ?? "—";
    const plannerMode = ctx.plannerMode ?? this.meta?.plannerMode ?? "—";
    const legitRun = ctx.legitRun ?? this.meta?.legitRun ?? process.env.LEGIT_RUN === "1";
    const legacyFallbacks = Number(ctx.legacyFallbacks ?? this.meta?.legacyFallbacks) || 0;
    const wallMs = Number.isFinite(wall) && wall > 0 ? wall : 0;
    const simTicks = Number.isFinite(this.simTicks) ? this.simTicks : 0;
    const expectedTicks = wallMs > 0 ? Math.round((wallMs / 1000) * 20) : 0;
    const effectiveTps = wallMs > 0 ? +(simTicks / (wallMs / 1000)).toFixed(2) : 0;
    const timeDilation = expectedTicks > 0 ? +(simTicks / expectedTicks).toFixed(3) : 1;

    // time breakdown rows
    const rows = [...this.actTimes.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([k, v]) => `| ${k} | ${(v / 1000).toFixed(1)} | ${(wallMs > 0 ? ((v / wallMs) * 100).toFixed(1) : "0.0")}% |`);

    const splitRows = MILESTONES.map(([name]) => {
      const t = this.milestones.get(name);
      return `| ${name} | ${t != null ? fmtClock(t) : "—"} |`;
    });

    const lastEvents = this.events.slice(-25);
    const jevDist = Object.entries(this.jevPicks)
      .map(([k, v]) => `${k}=${v}`)
      .join(", ");
    const jevErr = Object.entries(this.jevErrors)
      .map(([k, v]) => `${k}=${v}`)
      .join(", ");

    const top = [...this.actTimes.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3);
    const autoAnalysis = [
      `- Stop reason: **${stopReason}** (${this._whyText(stopReason)})`,
      top.length
        ? `- Biggest time sinks: ${top.map(([k, v]) => `\`${k}\` ${(v / 1000).toFixed(0)}s (${(wallMs > 0 ? ((v / wallMs) * 100).toFixed(0) : "0.0")}% wall)`).join(", ")}`
        : "- No time attribution collected.",
      `- SWE root cause (engineer notes): _to be filled in after review_`,
    ];

    const targetMetricRows =
      this.runTarget === "split5"
        ? `\n| split5_preparation | ${this.targetMetrics.preparationMs != null ? fmtClock(this.targetMetrics.preparationMs) : "—"} |` +
          `\n| split5_fortress_search | ${this.targetMetrics.fortressSearchMs != null ? fmtClock(this.targetMetrics.fortressSearchMs) : "—"} |` +
          `\n| split5_first_fight_to_7_rods | ${this.targetMetrics.firstPreparedFightToSevenMs != null ? fmtClock(this.targetMetrics.firstPreparedFightToSevenMs) : "—"} |`
        : "";

    const md = `# Benchmark Run — ${runId}

## Summary
| field | value |
|---|---|
| start | ${startDate.toISOString()} |
| end | ${new Date(tEnd).toISOString()} |
| duration | ${(elapsed / 1000).toFixed(0)}s (${(elapsed / 60000).toFixed(1)} min${this.activeClock ? " active" : ""}) |
| wall_clock | ${((tEnd - this.t0) / 60000).toFixed(1)} min |
| clock_mode | ${this.activeClock ? `active — ${(this._parkMs / 60000).toFixed(1)} min host-park excluded` : "wall"} |
| stage | ${this.stage || "fresh"} |
| stop_reason | **${stopReason}** |
| start_phase | ${ctx.startPhase || "wood"} |
| final_phase | ${ctx.finalPhase || "?"} |
| clear | ${ctx.clear === true} |
| deaths | ${this.deaths} (limit ${this.maxDeaths}) |
| final_pos | ${fmtPos(bot)} |
| hp | ${Math.round(hp * 10) / 10} |
| food | ${food} |
| food_bank | ${this.bot ? this._foodPts(bot) : "?"} (cooked ${this.bot ? this._cookedPts(bot) : "?"}) |
| llmOk | ${ctx.llmOk === true} |
| head_sha | ${headSha} |
| planner_mode | ${plannerMode} |
| legit_run | ${legitRun ? 1 : 0} |
| legacy_fallbacks | ${legacyFallbacks} |
| checkpoint | ${this.checkpointInfo ? `saved -> checkpoints/${this.checkpointInfo.tag}` : "not reached"} |${targetMetricRows}

### Inventory (final)
${inv.length ? inv.map((i) => `- ${i}`).join("\n") : "_empty_"}

## Splits Timeline (first obtained)
| milestone | t+MM:SS |
|---|---|
${splitRows.join("\n")}

## Split Gates
| gate | condition | deadline | passed at | status |
|---|---|---|---|---|
${this._splitGateRow("SPLIT_1 stone tools", this.splits.split1_stone_tools, elapsed)}
${this._splitGateRow("SPLIT_2 mine ready", this.splits.split2_mine_ready, elapsed)}
${this._splitGateRow("SPLIT_3 iron kit", this.splits.split3_iron_kit, elapsed)}
${this._splitGateRow("SPLIT_4 nether entry", this.splits.split4_nether_entry, elapsed)}
${this._splitGateRow("SPLIT_5 blaze rods", this.splits.split5_blaze_rods, elapsed)}
${this._splitGateRow("SPLIT_6 stronghold ready", this.splits.split6_stronghold_ready, elapsed)}

## Time Breakdown
| action | sec | % of run |
|---|---|---|
${rows.join("\n") || "| _none_ | 0 | 0% |"}

## Diagnostic Counters
| counter | value |
|---|---|
| wet_goals_rejected | ${this.counters.wet_goals_rejected} |
| combat_zero_hit_aborts | ${this.counters.combat_zero_hit_aborts} |
| jev_calls | ${this.counters.jev_calls}${jevDist ? ` (picks: ${jevDist})` : ""}${jevErr ? ` (errors: ${jevErr})` : ""} |
| server_lag_spikes | ${this.counters.server_lag_spikes} |
| step_budget_aborts | ${this.counters.step_budget_aborts} |
| relocations | ${this.counters.relocations} |
| column_relocations | ${this.counters.column_relocations} |
| phase_changes | ${this.counters.phase_changes} |
| total_drift_ms | ${this.totalDriftMs} |
| max_drift_ms | ${this.maxDriftMs} |
| lag_spike_ms | ${this.lagSpikeMs} |
| sim_ticks | ${simTicks} |
| expected_ticks | ${expectedTicks} |
| effective_tps | ${effectiveTps} |
| time_dilation | ${timeDilation} |

## Last ${lastEvents.length} Events (blackbox)
| t+MM:SS | event | pos | detail |
|---|---|---|---|
${lastEvents.map((e) => `| ${fmtClock(e.t)} | ${e.kind} | ${e.pos} | ${String(e.detail).replace(/\|/g, "/")} |`).join("\n") || "| — | — | — | _no events_ |"}

## SWE Root Cause Analysis
${autoAnalysis.join("\n")}
`;

    fs.mkdirSync(path.join(this.reportsDir, "runs"), { recursive: true });
    const runPath = path.join(this.reportsDir, "runs", `${runId}.md`);
    fs.writeFileSync(runPath, md);
    fs.writeFileSync(path.join(this.reportsDir, "LATEST_RUN.md"), md);
    this.log?.(`[harness] report ${runPath}`);
    this._reportWritten = { runId, runPath, latestPath: path.join(this.reportsDir, "LATEST_RUN.md"), md };
    return this._reportWritten;
  }

  _whyText(reason) {
    switch (reason) {
      case "SPLIT_1_TIMEOUT":
        return `no stone pick+blade+furnace+8 cobble within ${this.split1Ms / 60000}m of start/hole-exit`;
      case "SPLIT_2_TIMEOUT":
        return `not mine-ready (hp>=16 + food>=16 + furnace) within ${this.split2Ms / 60000}m`;
      case "SPLIT_3_TIMEOUT":
        return `no shield + iron_pickaxe + bucket within ${this.split3Ms / 60000}m`;
      case "SPLIT_4_TIMEOUT":
        return `no nether entry within ${this.split4Ms / 60000}m`;
      case "SPLIT_5_TIMEOUT":
        return `fewer than 7 blaze rods within ${this.split5Ms / 60000}m of nether entry`;
      case "SPLIT_6_TIMEOUT":
        return `not stronghold-ready (blaze_rod>=7, ender_pearl>=12, overworld) within ${this.split6Ms / 60000}m of nether entry`;
      case "STALL_DETECTED":
        return `${(this._stallWinUsed || this.stallMs) / 60000}m of active time without key-item progress and <${this.stallR}m movement`;
      case "DEATH_LIMIT_REACHED":
        return `${this.deaths} deaths >= limit ${this.maxDeaths}`;
      case "TIMEBOX":
        return `hard timebox ${this.maxMs / 60000}m reached`;
      case "TIMEBOX_WALL":
        return `wall cap ${(this.wallCapMs / 60000).toFixed(0)}m reached under active-clock mode — host parks consumed the real-time budget`;
      case "CLEAR":
        return "dragon clear achieved";
      case "TARGET_REACHED":
        return `RUN_TARGET ${this.runTarget || "target"} reached with deaths=${this.deaths}`;
      case "CONNECTION_LOST":
        return "connection ended/kicked";
      default:
        return "run ended";
    }
  }
}
