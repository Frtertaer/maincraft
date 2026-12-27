/**
 * Fair survival clear attempt: spawn → ender dragon without /give boss kits.
 * Hybrid: deterministic progression + combat-reflex + Opus fallback when stuck.
 *
 *   npm run clear-run
 *   CLEAR_MAX_MS=7200000 npm run clear-run   # 2h default
 */
import child_process from "child_process";
import fs from "fs";
import net from "net";
import path from "path";
import mineflayer from "mineflayer";
import pkgPathfinder from "mineflayer-pathfinder";
import pkgCollect from "mineflayer-collectblock";
import pkgTool from "mineflayer-tool";
import minecraftData from "minecraft-data";
import { fileURLToPath } from "url";
import { loadConfig } from "./config.js";
import { setupMovements, executeAction } from "./actions.js";
import { guardNetherHarvestTool } from "./nether-safety.js";
import { CombatReflex } from "./combat-reflex.js";
import { LlmClient } from "./llm.js";
import { Brain } from "./brain.js";
import { installStepGuards, runStep, cancelSteps } from "./stepctl.js";
import { RunHarness } from "./runharness.js";
import { act, loopPaceMs } from "./runstate.js";
import { progressionStep, detectPhase, resetPhaseFloor, countItem, PHASES, burrowForNight, deathZonesSaveFile, equipAllArmor, rescuePocket, daySurfaceFoes, starvedDay, breakOutOfHole, portalPrepReady, spawnUnstick } from "./progression.js";
import {
  assessRisk,
  deathHeat,
  strategyLoad,
  strategyRecord,
  strategySave,
  siteKey,
  siteSpent,
  armorPoints,
  phaseRank,
  foodNutrition,
} from "./insurance.js";
import { createUtilityPlanner, relocatePinnedByPortalPipeline, utilityOwnsPortalPipeline, utilityOwnsUndergroundPrep } from "./planner/goal-planner.js";
import { equipArmorPreservingGold } from "./stages/nether/equipment.js";

const pathfinder = pkgPathfinder.pathfinder || pkgPathfinder.default?.pathfinder || pkgPathfinder;
const collectPlugin = pkgCollect.plugin || pkgCollect.default?.plugin || pkgCollect.default || pkgCollect;
const toolPlugin = pkgTool.plugin || pkgTool.default?.plugin || pkgTool.default || pkgTool;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const LOG_PATH = path.resolve(__dirname, "../../logs/clear-run.log");
// JEV_EARLY=1 asks Jev during wood, stone and iron. Default is off.
// Those phases are a checklist up to the iron pick and bucket.
const JEV_EARLY = process.env.JEV_EARLY === "1";

// Jev (TypeSafe System One) picks among options the code priced. It does not
// invent a move. Direct api.typesafe.ai, model jev-latest — the same call
// jevcraft used. A failed call leaves the scripted choice in place.
async function askJev(bot, log, options) {
  const key = process.env.TYPESAFE_API_KEY;
  _harness?.jevCall();
  // Degenerate option lists never reach the API. A single legal option IS
  // the pick — 173943 logged pick=none status=short_optlist 14x on exactly
  // this case while the same step re-asked every ~20s. An empty list is a
  // caller bug: a controlled null lets the governor fall through instead of
  // spinning on a consult that can never answer.
  if (options.length === 1) {
    _harness?.jevResult(options[0].id, "ok");
    return options[0].id;
  }
  if (options.length === 0) {
    _harness?.jevResult(null, "empty_optlist");
    return null;
  }
  if (!key) {
    _harness?.jevResult(null, "nokey");
    return options[0]?.id || null;
  }
  const me = bot.entity?.position;
  const body = {
    model: process.env.TYPESAFE_DEFAULT_MODEL || "jev-latest",
    state: {
      health: Math.round((bot.health ?? 0) * 10) / 10,
      food: bot.food ?? 0,
      tod: bot.time?.timeOfDay ?? 0,
      pos: me ? `${Math.floor(me.x)},${Math.floor(me.y)},${Math.floor(me.z)}` : null,
    },
    questions: {
      action: {
        type: "choice",
        instructions:
          "Which single action should this survival bot take now? The description is the real cost. Do not spend the last health on a walk.",
        criteria: Object.fromEntries(options.map((o) => [o.id, o.description])),
      },
    },
  };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    const res = await fetch("https://api.typesafe.ai/v1/systemone", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    const text = await res.text();
    if (!res.ok) {
      log(`[jev] HTTP ${res.status} ${text.replace(/apikey_[A-Za-z0-9_]+/g, "<key>").slice(0, 140)}`);
      _harness?.jevResult(null, `http_${res.status}`);
      return null;
    }
    const ans = JSON.parse(text)?.answers?.action;
    const probs = ans?.probabilities && typeof ans.probabilities === "object" ? ans.probabilities : {};
    let choice = ans?.choice;
    let top = Number(probs[choice]) || 0;
    for (const [id, p] of Object.entries(probs)) {
      if (Number(p) > top) {
        choice = id;
        top = Number(p);
      }
    }
    if (!options.some((o) => o.id === choice)) {
      log(`[jev] rejected ${String(choice).slice(0, 40)}`);
      _harness?.jevResult(null, "rejected");
      return null;
    }
    log(`[jev] pick ${choice} p=${top.toFixed(2)}`);
    _harness?.jevResult(choice, "ok");
    return choice;
  } catch (err) {
    log(`[jev] ${String(err?.message || err).slice(0, 140)}`);
    _harness?.jevResult(null, "error");
    return null;
  } finally {
    clearTimeout(timer);
  }
}
const RESULT_PATH = path.resolve(__dirname, "../../logs/CLEAR_RUN_RESULT.md");
const MAX_MS = Number(process.env.CLEAR_MAX_MS || 120 * 60 * 1000); // 120 min default

// Benchmark harness — attached in main(), tapped from log() so every line
// that mentions a counted condition lands in the diagnostic counters.
let _harness = null;

function stdoutTargetsLogFile() {
  try {
    const stdoutStat = fs.fstatSync(1);
    if (!stdoutStat.isFile()) return false;
    const logStat = fs.statSync(LOG_PATH);
    return stdoutStat.dev === logStat.dev && stdoutStat.ino === logStat.ino;
  } catch {
    return false;
  }
}

const STDOUT_IS_LOG_FILE = stdoutTargetsLogFile();

function log(...a) {
  const line = `[${new Date().toISOString()}] ${a.join(" ")}`;
  console.log(line);
  try {
    if (!STDOUT_IS_LOG_FILE) fs.appendFileSync(LOG_PATH, line + "\n");
  } catch {
    /* ignore */
  }
  try {
    _harness?.noteLog(line);
  } catch {
    /* telemetry must never break the run */
  }
}

export function pickBestPickaxe(bot) {
  const order = ["netherite_pickaxe", "diamond_pickaxe", "iron_pickaxe", "stone_pickaxe", "golden_pickaxe", "wooden_pickaxe"], items = bot?.inventory?.items?.() || [];
  return order.find((n) => items.some((i) => i?.name === n)) || null;
}
function inventorySnapshot(bot) {
  const keys = [
    "log",
    "cobblestone",
    "iron_ingot",
    "diamond",
    "obsidian",
    "blaze_rod",
    "ender_pearl",
    "ender_eye",
    "flint_and_steel",
    "crafting_table",
  ];
  const out = {};
  for (const k of keys) out[k] = countItem(bot, k);
  // iter202: pure telemetry — a MILESTONE `inv=` line should show at a glance
  // whether the bot still carries food, so a silent starvation is visible
  // without cross-referencing the harness. Sums edible stacks only; no caller
  // reads this field to make a decision.
  const foodNames = new Set([
    "cooked_porkchop",
    "cooked_beef",
    "cooked_mutton",
    "cooked_chicken",
    "bread",
    "baked_potato",
    "golden_carrot",
    "cooked_cod",
    "cooked_salmon",
    "apple",
    "porkchop",
    "beef",
    "mutton",
    "chicken",
    "rotten_flesh",
    "melon_slice",
    "sweet_berries",
    "carrot",
    "potato",
  ]);
  out.food_items = countItem(bot, (i) => foodNames.has(i?.name));
  // tools
  const pickOrder = ["netherite_pickaxe", "diamond_pickaxe", "iron_pickaxe", "stone_pickaxe", "golden_pickaxe", "wooden_pickaxe"];
  out.bestPick = pickOrder.find((n) => bot.inventory.items().some((i) => i?.name === n)) || null;
  out.bestSword = bot.inventory.items().find((i) => i.name.includes("sword"))?.name || null;
  out.dim = bot.game?.dimension || "?";
  out.hp = bot.health;
  out.food = bot.food;
  out.pos = bot.entity
    ? `${Math.floor(bot.entity.position.x)},${Math.floor(bot.entity.position.y)},${Math.floor(bot.entity.position.z)}`
    : null;
  return out;
}

// The clear runner kept a strategy ledger. clear-run did not, so 19 deaths
// in one basin never marked the site spent and the bot dug the same graves.
function seedStrategyFromLog(logPath) {
  const strat = strategyLoad(null);
  if ((strat.deaths || []).length >= 3) return strat;
  let text = "";
  try {
    text = fs.readFileSync(logPath, "utf8");
  } catch {
    return strat;
  }
  const deaths = [];
  for (const line of text.split("\n")) {
    const m = line.match(/DEATH #\d+ phase=(\S+) at=(-?\d+),(-?\d+),(-?\d+)/);
    if (!m) continue;
    deaths.push({ phase: m[1], x: Number(m[2]), y: Number(m[3]), z: Number(m[4]), t: Date.now() });
  }
  if (!deaths.length) return strat;
  strat.deaths = deaths.slice(-80);
  for (const d of strat.deaths) strategyRecord(strat, d.phase, "default", siteKey(d), "death");
  strategySave(strat);
  return strat;
}

function readRisk(bot, state) {
  const me = bot.entity?.position;
  if (!me) return null;
  const phase = detectPhase(bot);
  const worn = [5, 6, 7, 8].map((i) => bot.inventory.slots[i]).filter(Boolean);
  const items = bot.inventory.items();
  const hostiles = [];
  const todNow = bot.time?.timeOfDay ?? 0;
  if (todNow < 11600) {
    for (const e of daySurfaceFoes(bot)) {
      const d = e.position.distanceTo(me);
      if (d < 32) hostiles.push({ name: String(e.name || "").toLowerCase(), d });
    }
  } else {
    for (const e of Object.values(bot.entities || {})) {
      if (!e?.position || e === bot.entity) continue;
      const n = String(e.name || "").toLowerCase();
      if (n === "enderman" || n === "zombified_piglin") continue;
      if (
        !(
          e.kind === "Hostile mobs" ||
          /zombie|skeleton|creeper|spider|witch|drowned|pillager|phantom|blaze|ghast|hoglin|slime|stray|husk|bogged|piglin_brute/.test(n)
        )
      )
        continue;
      const d = e.position.distanceTo(me);
      if (d < 32) hostiles.push({ name: n, d });
    }
  }
  const sky = bot.blockAt(me.floored().offset(0, 1, 0))?.skyLight;
  const strat = state._strat || strategyLoad(bot);
  state._strat = strat;
  const risk = assessRisk({
    tod: bot.time?.timeOfDay,
    surface: sky == null ? me.y >= 63 : sky >= 8 || me.y >= 63,
    hostiles,
    hp: bot.health,
    food: bot.food,
    armor: armorPoints(worn),
    weapon: items.some((i) => /_(sword|axe)$/.test(i.name)),
    shield: bot.inventory.slots[45]?.name === "shield",
    heat: deathHeat(strat.deaths, me),
  });
  state.risk = risk;
  return { risk, phase, site: siteKey(me), armor: armorPoints(worn), strat, me };
}

export function shouldBlockShelterInWater(bot) {
  const e = bot?.entity, p = e?.position;
  if (!p) return false;
  if (e?.isInWater === true || Number(e?.waterDepth) > 0) return true;
  const wet = (b) => /^(?:minecraft:)?(?:water|flowing_water|bubble_column)$/.test(String(b?.name || "")) || b?.getProperties?.()?.waterlogged === true || b?._properties?.waterlogged === true;
  const at = (y) => { try { const q = typeof p.offset === "function" ? p.offset(0, 0, 0) : { x: p.x, y: p.y, z: p.z }; q.y = y; return bot?.blockAt?.(q) || null; } catch { return null; } };
  return wet(at(Math.floor(p.y))) || wet(at(Math.floor(p.y + 1.62)));
}

const LAVA_BLOCK_RE = /^(?:lava|flowing_lava)$/;
const LAVA_HALF = 0.5, LAVA_LOOK_Y = 0.6, LAVA_EYE_H = 1.62, LAVA_UP = 1;
function lavaNorm(b) { return String(b?.name || "").replace(/^minecraft:/, ""); }
function lavaHot(b) { return /^(?:lava|flowing_lava|fire|soul_fire|magma_block)$/.test(lavaNorm(b)); }
function lavaWet(b) { return /^(?:water|flowing_water|bubble_column)$/.test(lavaNorm(b)) || b?.getProperties?.()?.waterlogged === true || b?._properties?.waterlogged === true; }
function lavaSolid(b) { return !!b && b.boundingBox === "block" && !lavaHot(b) && !lavaWet(b); }
function lavaFree(b) { return !!b && b.boundingBox !== "block" && !lavaHot(b) && b.waterlogged !== true; }
function lavaVec(p, x, y, z) { return typeof p?.offset === "function" ? p.offset(x - Number(p.x), y - Number(p.y), z - Number(p.z)) : { x, y, z }; }
function lavaAt(bot, p, x, y, z) { try { return bot?.blockAt?.(lavaVec(p, x, y, z)) || null; } catch { return null; } }
function lavaAimPoint(t) { return typeof t?.offset === "function" ? t.offset(LAVA_HALF, LAVA_LOOK_Y, LAVA_HALF) : { x: Number(t.x) + LAVA_HALF, y: Number(t.y) + LAVA_LOOK_Y, z: Number(t.z) + LAVA_HALF }; }
export function lavaBodyDry(bot, p, x, y, z) { const feet = lavaAt(bot, p, x, y, z), head = lavaAt(bot, p, x, y + 1, z); return !(bot?.entity?.isInWater === true || Number(bot?.entity?.waterDepth) > 0) && lavaSolid(lavaAt(bot, p, x, y - 1, z)) && lavaFree(feet) && !lavaWet(feet) && lavaFree(head) && !lavaWet(head); }
export function isOverworldLavaContact(bot) { const dim = String(bot?.game?.dimension || "minecraft:overworld").toLowerCase(), p = bot?.entity?.position; if (!dim.includes("overworld") || !p) return false;
  const f = { x: Math.floor(Number(p.x)), y: Math.floor(Number(p.y)), z: Math.floor(Number(p.z)) }, along = (y) => LAVA_BLOCK_RE.test(lavaNorm(lavaAt(bot, p, f.x, y, f.z))); return bot.entity.isInLava === true || along(f.y) || along(f.y - 1) || along(f.y + 1); }
export function lavaColumnTop(bot, p) { const f = { x: Math.floor(Number(p.x)), y: Math.floor(Number(p.y)), z: Math.floor(Number(p.z)) }; const isLava = (y) => LAVA_BLOCK_RE.test(lavaNorm(lavaAt(bot, p, f.x, y, f.z)));
  const base = [f.y, f.y - 1, f.y + 1].find(isLava); if (base === undefined) return null; let top = base; while (top < base + 4 && isLava(top + 1)) top += 1; return { f, base, top }; }
export function lavaCorridorFree(bot, p, fx, fz, tx, tz, y) { const steps = Math.max(1, Math.ceil(Math.hypot(tx - fx, tz - fz)));
  for (let i = 0; i <= steps; i += 1) { const x = Math.round(fx + ((tx - fx) * i) / steps), z = Math.round(fz + ((tz - fz) * i) / steps); if (!lavaFree(lavaAt(bot, p, x, y, z)) || !lavaFree(lavaAt(bot, p, x, y + 1, z))) return false; } return true; }
export function pickLavaShore(bot, p, lavaTop) { if (!p || !Number.isFinite(lavaTop)) return null; const f = { x: Math.floor(Number(p.x)), y: Math.floor(Number(p.y)), z: Math.floor(Number(p.z)) }; let best = null, bs = -Infinity;
  for (let dx = -6; dx <= 6; dx += 1) for (let dz = -6; dz <= 6; dz += 1) { if (!dx && !dz) continue; const x = f.x + dx, z = f.z + dz, ty = lavaTop + 1;
    if (!lavaBodyDry(bot, p, x, ty, z) || !lavaCorridorFree(bot, p, f.x, f.z, x, z, ty)) continue; const s = 100 - Math.hypot(dx, dz) * 10 - Math.abs(ty - Number(p.y)) * 3; if (s > bs) { bs = s; best = { x, y: ty, z }; } }
  return best ? lavaVec(p, best.x, best.y, best.z) : null; }
export function lavaWaterAim(bot, p) { if (!bot?.entity?.position || !p) return null; const f = { x: Math.floor(Number(p.x)), y: Math.floor(Number(p.y)), z: Math.floor(Number(p.z)) }, eye = p.offset(0, LAVA_EYE_H, 0);
  const dirs = ["D", "E", "W", "S", "N", "U"];
  for (const ly of [f.y + 2, f.y + 1, f.y, f.y - 1]) { const lb = lavaAt(bot, p, f.x, ly, f.z); if (!LAVA_BLOCK_RE.test(lavaNorm(lb)) && !lavaFree(lb)) continue;
    for (const d of dirs) { const dx = d === "E" ? 1 : d === "W" ? -1 : 0, dy = d === "D" ? -1 : d === "U" ? 1 : 0, dz = d === "S" ? 1 : d === "N" ? -1 : 0; const rx = f.x + dx, ry = ly + dy, rz = f.z + dz; if (!lavaSolid(lavaAt(bot, p, rx, ry, rz))) continue;
      const fx = rx + LAVA_HALF - dx * LAVA_HALF, fy = ry + LAVA_HALF - dy * LAVA_HALF, fz = rz + LAVA_HALF - dz * LAVA_HALF; if (Math.hypot(eye.x - fx, eye.y - fy, eye.z - fz) > 4.5) continue; let clear = true;
      for (let t = 0.08; t < 0.92 && clear; t += 0.08) { const sx = Math.floor(eye.x + (fx - eye.x) * t), sy = Math.floor(eye.y + (fy - eye.y) * t), sz = Math.floor(eye.z + (fz - eye.z) * t); if (sx === rx && sy === ry && sz === rz) continue; const sb = lavaAt(bot, p, sx, sy, sz); if (!sb || (sb.boundingBox === "block" && !lavaHot(sb))) clear = false; }
      if (clear) return { target: lavaVec(p, f.x, ly, f.z), face: lavaVec(p, fx, fy, fz), faceCell: { x: rx, y: ry, z: rz } }; } }
  return null; }
export function createLavaReflex({ bot, combat = null, state = null, log = () => {}, now = () => Date.now(), sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) } = {}) {
  let active = null, attached = false, offEnd = null, offDeath = null, offKick = null, lifeGen = 0, disposed = false;
  const hold = async (work, ms) => { if (!work || !(ms > 0)) return null; let timer = null; try { return await Promise.race([Promise.resolve(work).catch(() => null), new Promise((resolve) => { timer = setTimeout(() => resolve(null), ms); })]); } finally { clearTimeout(timer); } };
  const invCount = (name) => { try { return (bot?.inventory?.items?.() || []).filter((i) => lavaNorm(i) === name).reduce((n, i) => n + (Number(i.count) || 0), 0); } catch { return 0; } };
  async function rescue(hadPaused, hadMode, hadLock, hadHold) {
    const t0 = now(), deadline = t0 + 600, endAt = t0 + 8000, myGen = lifeGen;
    const alive = () => myGen === lifeGen && !disposed && !!bot?.entity && bot.entity.isValid !== false && (bot.health ?? 20) > 0;
    const overworld = () => String(bot?.game?.dimension || "minecraft:overworld").toLowerCase().includes("overworld");
    let result = { ok: false, out: false, reason: "no-dry-exit" }, poured = false;
    try {
      bot._toolLock = true; bot._lavaHoldUntil = Math.max(hadHold, t0 + 1200);
      log(`[reflex] in lava — immediate water save and verified shore`);
      const startCol = bot.entity?.position ? lavaColumnTop(bot, bot.entity.position) : null;
      let lavaTop = startCol ? startCol.top : bot.entity?.position ? Math.floor(Number(bot.entity.position.y)) : null;
      if (startCol) bot._lavaTop = startCol.top;
      const wb = (() => { try { return (bot.inventory?.items?.() || []).find((i) => lavaNorm(i) === "water_bucket") || null; } catch { return null; } })();
      if (wb && alive()) {
        const wbBefore = invCount("water_bucket"), bucketBefore = invCount("bucket");
        if (alive() && now() < deadline && typeof bot.equip === "function") await hold(Promise.resolve().then(() => bot.equip(wb, "hand")), deadline - now());
        if (alive() && now() < deadline && lavaNorm(bot.heldItem) === "water_bucket") {
          const aim = lavaWaterAim(bot, bot.entity.position);
          if (aim) {
            let lookOk = false;
            if (alive() && now() < deadline && typeof bot.lookAt === "function") await hold(Promise.resolve().then(() => bot.lookAt(aim.face, true)).then(() => { lookOk = true; }), deadline - now());
            const aim2 = alive() && lookOk && overworld() && now() < deadline && lavaNorm(bot.heldItem) === "water_bucket" ? lavaWaterAim(bot, bot.entity.position) : null;
            const same = aim2 && aim2.target.x === aim.target.x && aim2.target.y === aim.target.y && aim2.target.z === aim.target.z && Math.hypot(aim2.face.x - aim.face.x, aim2.face.y - aim.face.y, aim2.face.z - aim.face.z) < 1e-6;
            if (same && alive() && overworld() && typeof bot.activateItem === "function") {
              const wBefore = invCount("water_bucket"), bBefore = invCount("bucket");
              try { bot.activateItem(); } catch { /* ignore */ }
              let confirmed = false;
              while (alive() && now() < deadline) {
                const bp = bot.entity.position, fx = Math.floor(Number(bp.x)), fy = Math.floor(Number(bp.y)), fz = Math.floor(Number(bp.z)), wetNow = (x, y, z) => /^(?:water|flowing_water)$/.test(lavaNorm(lavaAt(bot, bp, x, y, z)));
                const swapped = invCount("water_bucket") < wBefore && invCount("bucket") > bBefore;
                if ((wetNow(aim.target.x, aim.target.y, aim.target.z) || wetNow(fx, fy, fz) || wetNow(fx, fy + 1, fz)) && swapped) { confirmed = true; break; }
                await hold(sleep(40), deadline - now());
              }
              poured = confirmed; log(`[reflex] water save ${confirmed ? "confirmed" : "not confirmed"} within ${deadline - t0}ms`);
            }
          }
        }
      }
      let safelyOut = false, dryTick = false;
      const onDry = () => {
        if (dryTick) return;
        const ep = bot?.entity?.position; if (!ep || bot.entity?.onGround !== true) return;
        if (!lavaBodyDry(bot, ep, Math.floor(Number(ep.x)), Math.floor(Number(ep.y)), Math.floor(Number(ep.z)))) return;
        dryTick = true; try { bot.setControlState?.("jump", false); bot.setControlState?.("forward", false); bot.setControlState?.("sprint", false); } catch { /* ignore */ }
      };
      if (typeof bot?.on === "function") bot.on("physicsTick", onDry);
      try {
        while (alive() && now() < endAt) {
          if (dryTick) { safelyOut = true; break; }
          const pos = bot.entity.position, f = { x: Math.floor(Number(pos.x)), y: Math.floor(Number(pos.y)), z: Math.floor(Number(pos.z)) };
          if (bot.entity.onGround === true && lavaBodyDry(bot, pos, f.x, f.y, f.z)) { safelyOut = true; break; }
          const col = lavaColumnTop(bot, pos); if (col) lavaTop = col.top;
          let t = bot._lavaT;
          if (!t || t.y !== lavaTop + 1 || !lavaBodyDry(bot, pos, Math.floor(t.x), Math.floor(t.y), Math.floor(t.z)) || !lavaCorridorFree(bot, pos, f.x, f.z, Math.floor(t.x), Math.floor(t.z), t.y)) { bot._lavaT = null; t = Number.isFinite(lavaTop) ? pickLavaShore(bot, pos, lavaTop) : null; if (t) bot._lavaT = t; }
          if (t) {
            if (typeof bot.lookAt === "function") await hold(Promise.resolve().then(() => bot.lookAt(lavaAimPoint(t), true)), 120);
            const p2 = bot.entity?.position, f2 = p2 && { x: Math.floor(Number(p2.x)), y: Math.floor(Number(p2.y)), z: Math.floor(Number(p2.z)) }; if (f2 && bot.entity.onGround === true && lavaBodyDry(bot, p2, f2.x, f2.y, f2.z)) { safelyOut = true; break; }
            if (alive()) try { bot.setControlState?.("jump", true); bot.setControlState?.("sprint", false); bot.setControlState?.("forward", true); } catch { /* ignore */ }
          } else try { bot.setControlState?.("forward", false); bot.setControlState?.("sprint", false); bot.setControlState?.("jump", true); } catch { /* ignore */ }
          await hold(sleep(120), Math.max(0, endAt - now()));
          if (dryTick) { safelyOut = true; break; }
        }
      } finally { try { bot?.removeListener?.("physicsTick", onDry); } catch { /* ignore */ } }
      if (safelyOut) {
        try { bot.clearControlStates?.(); bot.setControlState?.("sneak", true); } catch { /* ignore */ }
        bot._lavaSince = 0; bot._lavaT = null; bot._lavaDryUntil = now() + 900;
        await hold(sleep(900), 1000);
        try { bot.setControlState?.("sneak", false); } catch { /* ignore */ }
        result = { ok: true, out: true, poured }; log(`[reflex] out of lava${poured ? " (water save confirmed)" : ""}`);
      } else { result = { ok: false, out: false, poured, reason: "no-dry-exit" }; log(`[reflex] lava save failed — no verified dry exit`); }
      return result;
    } finally {
      try { bot.clearControlStates?.(); bot.setControlState?.("sneak", false); } catch { /* ignore */ }
      bot._toolLock = hadLock; bot._lavaHoldUntil = hadHold; bot._lavaRescueActive = hadPaused;
      bot._lavaReflexCooldownUntil = result.ok ? 0 : now() + 1500;
      try { combat?.setMode?.(hadMode); } catch { /* ignore */ }
    }
  }
  const run = () => { if (active) return active; const had = !!bot?._lavaRescueActive, hadMode = combat?.mode ?? combat?.getStats?.().mode ?? "auto", hadLock = !!bot?._toolLock, hadHold = Number(bot?._lavaHoldUntil) || 0;
    if (bot) { bot._lavaRescueActive = true; bot._toolLock = true; } try { cancelSteps(bot); } catch { /* ignore */ } try { combat?.setMode?.("off"); } catch { /* ignore */ }
    active = Promise.resolve().then(() => rescue(had, hadMode, hadLock, hadHold)).catch((err) => ({ ok: false, out: false, reason: String(err?.message || err) })).finally(() => { active = null; }); return active; };
  const onPhysicsTick = () => { if (!attached || active || now() < (bot?._lavaReflexCooldownUntil || 0)) return;
    if (!isOverworldLavaContact(bot)) { if (bot) bot._lavaReflexLatch = false; return; }
    if (bot?._lavaReflexLatch || (bot?.health ?? 20) <= 0) return; if (bot) bot._lavaReflexLatch = true; run(); };
  const dispose = () => { lifeGen += 1; disposed = true; if (!attached) return api; attached = false; try { bot?.removeListener?.("physicsTick", onPhysicsTick); } catch { /* ignore */ }
    for (const [ev, fn] of [["end", offEnd], ["death", offDeath], ["kicked", offKick]]) try { if (fn) bot?.removeListener?.(ev, fn); } catch { /* ignore */ } offEnd = offDeath = offKick = null; return api; };
  const attach = () => { if (attached) return api; attached = true; disposed = false; lifeGen += 1;
    if (typeof bot?.on === "function") { bot.on("physicsTick", onPhysicsTick); offEnd = () => dispose(); offDeath = () => dispose(); offKick = () => dispose(); bot.on("end", offEnd); bot.on("death", offDeath); bot.on("kicked", offKick); } return api; };
  const api = { attach, dispose, onPhysicsTick, run, isActive: () => !!active, isContact: () => isOverworldLavaContact(bot) };
  return api;
}

function detectHeadSha() {
  try {
    const out = child_process.execFileSync("git", ["rev-parse", "--short", "HEAD"], {
      cwd: path.resolve(__dirname, "../.."), encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
    });
    return out.trim() || "unknown";
  } catch { return "unknown"; }
}

export function resolvePlannerMode(env = process.env) {
  const raw = env.CLEAR_PLANNER;
  if (env.LEGIT_RUN === "1") {
    if (raw === "utility") return "utility";
    throw new Error(`LEGIT_RUN=1 requires CLEAR_PLANNER=utility (got ${JSON.stringify(raw)})`);
  }
  if (raw === undefined || raw === "") return "legacy";
  if (raw === "legacy" || raw === "utility") return raw;
  throw new Error(`invalid CLEAR_PLANNER=${JSON.stringify(raw)}`);
}

export function assertLegitRunConfig(env = process.env, state = null) {
  if (env.LEGIT_RUN !== "1") return;
  resolvePlannerMode(env);
  if (env.RUN_NO_CHECKPOINT === "1") throw new Error("LEGIT_RUN=1 forbids RUN_NO_CHECKPOINT=1");
  if (Object.prototype.hasOwnProperty.call(env, "MC_SERVER_START") && env.MC_SERVER_START !== undefined) throw new Error("LEGIT_RUN=1 forbids MC_SERVER_START override");
  if (state?.boss?.allowStickTp) throw new Error("LEGIT_RUN=1 forbids state.boss.allowStickTp=true");
}

async function main() {
  const legitRun = process.env.LEGIT_RUN === "1";
  const headSha = detectHeadSha();
  assertLegitRunConfig(process.env, null);
  const plannerMode = resolvePlannerMode(process.env);
  const seeded = legitRun ? null : seedStrategyFromLog(LOG_PATH);
  try {
    fs.mkdirSync(path.dirname(LOG_PATH), { recursive: true });
    fs.writeFileSync(LOG_PATH, "");
  } catch {
    /* ignore */
  }

  const cfg = loadConfig(undefined, { requireApiKey: false });
  cfg.agent.mode = "auto";
  cfg.agent.tickMs = Math.max(cfg.agent.tickMs || 3000, 5000); // slower Opus — skills do heavy work
  cfg.combat = {
    ...cfg.combat,
    enabled: true,
    mode: "auto",
    autoEngageHostiles: true,
    allowPlayers: false,
    engageDistance: 20,
    maxDistance: 48,
  };

  log(`CLEAR_RUN start maxMs=${MAX_MS} head=${headSha} planner_mode=${plannerMode} legit_run=${legitRun ? 1 : 0}`);
  resetPhaseFloor(); // run-scoped ratchet — must not inherit a prior process's tier

  // Run state lives OUTSIDE the connection — host parks sever the Netty
  // keepalive and used to kill every run as CONNECTION_LOST. connect() can
  // re-attach a fresh bot while splits, milestones and the ledger persist.
  const state = { phase: "wood", milestones: [], boss: { allowStickTp: false }, _strat: seeded };
  assertLegitRunConfig(process.env, state);
  const useUtilityPlanner = process.env.CLEAR_PLANNER === "utility";
  log(`[planner] mode=${useUtilityPlanner ? "utility" : "legacy"} target=${process.env.RUN_TARGET || "full"}`);
  const utilityPlanner = useUtilityPlanner ? createUtilityPlanner({ progressionStep, detectPhase, log, strictUtility: true, legitRun: process.env.LEGIT_RUN === "1" }) : null;
  let connectionGeneration = 0;
  let bot = null;
  let combat = null;
  let mcData = null;
  let brain = null;
  let llmOk = false;
  let connectionDead = false;
  let reconnects = 0;
  let deaths = 0;
  let harness = null;
  let lastMilestone = null;
  let lastPhase = null;
  let samePhaseSteps = 0;

  // Step awaits raced against connLost() reject the moment the socket drops.
  // A progression/burrow call parked inside mineflayer used to hold the main
  // loop forever (22min of silence after socketClosed, zero reconnect logs)
  // because nothing released the wedged await — the rejection unwinds the
  // loop to the connectionDead branch within seconds. One shared promise
  // per socket generation — every racer subscribes to the same rejection.
  let connLostPromise = null;
  let connLostReject = null;
  const connLost = () => {
    if (connectionDead) return Promise.reject(new Error("connection lost"));
    if (!connLostPromise) connLostPromise = new Promise((_, reject) => (connLostReject = reject));
    return connLostPromise;
  };
  const fireConnLost = () => {
    connLostReject?.(new Error("connection lost"));
    connLostPromise = null;
    connLostReject = null;
  };

  function formatKickReason(reason) {
    if (reason == null) return "unknown";
    if (typeof reason === "string") return reason.slice(0, 200);
    if (reason instanceof Error) return [reason.message || reason.name, reason.code != null ? `code=${reason.code}` : "", reason.stack ? String(reason.stack).split("\n").slice(0, 3).join(" | ") : ""].filter(Boolean).join(" | ").slice(0, 300);
    const parts = [];
    for (const key of ["reason", "message", "text", "translate", "code", "status", "name", "stack"]) {
      let value;
      try { value = reason[key]; } catch { continue; }
      if (value == null || value === "") continue;
      if (typeof value === "string") parts.push(`${key}=${value.slice(0, 160)}`);
      else if (value instanceof Error) parts.push(`${key}=${value.message}${value.code != null ? ` code=${value.code}` : ""}`);
      else { try { parts.push(`${key}=${JSON.stringify(value).slice(0, 160)}`); } catch { try { parts.push(`${key}=${String(value).slice(0, 160)}`); } catch { parts.push(`${key}=[object/unserializable]`); } } }
    }
    if (parts.length) return parts.join(" | ").slice(0, 300);
    try { return JSON.stringify(reason).slice(0, 300); } catch {
      try {
        if (typeof reason === "number" || typeof reason === "boolean" || typeof reason === "bigint") return `${reason}`.slice(0, 200);
        const desc = Object.getOwnPropertyDescriptor(reason, "message") || Object.getOwnPropertyDescriptor(reason, "code") || Object.getOwnPropertyDescriptor(reason, "name") || Object.getOwnPropertyDescriptor(reason, "text") || Object.getOwnPropertyDescriptor(reason, "translate");
        if (desc && typeof desc.value === "string") return desc.value.slice(0, 200);
        return "[object/unserializable kick reason]";
      } catch {
        return "[object/unserializable kick reason]";
      }
    }
  }
  async function connect() {
    const nb = mineflayer.createBot({
      host: cfg.minecraft.host,
      port: cfg.minecraft.port,
      username: cfg.minecraft.username || "OpusBot",
      auth: cfg.minecraft.auth || "offline",
      version: cfg.minecraft.version === "auto" ? false : cfg.minecraft.version,
      // Paper has stalled ~80s on this host. The default 30s keepalive drops
      // the run and rolls the player back to the last save. Paper's own
      // watchdog is 180s, so wait almost that long before giving up.
      checkTimeoutInterval: 300000,
    });
    nb.loadPlugin(pathfinder);
    nb.loadPlugin(collectPlugin);
    nb.loadPlugin(toolPlugin);
    bot = nb;

    await new Promise((resolve, reject) => {
      // mineflayer's login/spawn wait can park forever on a dead TCP lane —
      // hard-cap it and kill the socket so a late spawn cannot attach a
      // zombie bot behind the next attempt's back
      const t = setTimeout(() => {
        try {
          nb.end("connect timeout");
        } catch {
          /* ignore */
        }
        reject(new Error("connect timeout 15s"));
      }, 15000);
      nb.once("spawn", () => {
        clearTimeout(t);
        resolve();
      });
      nb.once("error", (err) => {
        clearTimeout(t);
        reject(err);
      });
    });

    mcData = minecraftData(nb.version);
    setupMovements(nb, mcData);
    guardNetherHarvestTool(nb);
    // A starved A* on a dead connection ran for hours and the 22s goto
    // timeout never fired, because the search blocked the event loop.
    if (nb.pathfinder) nb.pathfinder.thinkTimeout = 2500;
    nb.on("end", (reason) => {
      nb._connDead = true;
      // a timed-out attempt kills its socket with nb.end() — its late end
      // event must not mark the fresh replacement dead
      if (nb !== bot) {
        log(`stale bot ended: ${reason || "end"}`);
        return;
      }
      connectionDead = true;
      fireConnLost();
      utilityPlanner?.handleDisconnect();
      try {
        cancelSteps(nb);
      } catch {
        /* ignore */
      }
      harness?.disconnect(); // parked, not stalling — freeze the stall watchdog
      log(`connection ended: ${reason || "end"}`);
    });
    nb.on("kicked", (reason) => {
      nb._connDead = true;
      if (nb !== bot) {
        log(`stale bot kicked: ${formatKickReason(reason)}`);
        return;
      }
      connectionDead = true;
      fireConnLost();
      utilityPlanner?.handleDisconnect();
      nb._lavaReflex?.dispose?.();
      try {
        cancelSteps(nb);
      } catch {
        /* ignore */
      }
      harness?.disconnect();
      log(`kicked: ${formatKickReason(reason)}`);
    });
    // a spawn on a live socket clears the parked flag if a disconnect ever
    // raced ahead of the reconnect loop (no-op while connected)
    nb.on("spawn", () => {
      // first ~15s post-spawn is the unstick window — the checkpoint spawn
      // at 122,-53,114 suffocated twice before any step ran
      state._spawnedAt = Date.now();
      nb._spawnHp = null;
      harness?.reconnected();
    });

    combat = new CombatReflex({ bot: nb, cfg, log });
    combat.setMode("auto");
    combat.start();
    state.combat = combat;
    connectionGeneration += 1;
    utilityPlanner?.attach({ bot: nb, mcData, state, combat, generation: connectionGeneration, phase: state.phase });
    installStepGuards(nb);
    nb._lavaReflex = createLavaReflex({ bot: nb, combat, state, log });
    nb._lavaReflex.attach();
    // Same drowning reflex as the other runner. A food hunt stays inside one
    // step, so the governor never sees the lake until the bot is already dead.
    // Vanilla air lasts 15s; 7s under water cancels the step and swims up.
    if (!nb._airReflex) {
      nb._airReflex = setInterval(() => {
        try {
          if (!nb.entity || nb.health <= 0) return;
          const now = Date.now();
          // zombie-socket watchdog: a lag-closed lane can leave the client
          // socket half-open — no end/kicked ever fires and the loop keeps
          // "playing" a dead world (run_20261120_002527: 11min of shelter
          // prints at frozen tod=16033 after the server's Timed out).
          // time.age advances on every time_update packet; 90s frozen =
          // the lane is dead whatever the socket says.
          const age = Number.isFinite(nb.time?.age) ? nb.time.age : nb.time?.timeOfDay;
          if (Number.isFinite(age)) {
            if (age !== nb._ageSeen) {
              nb._ageSeen = age;
              nb._ageAt = now;
            } else if (now - (nb._ageAt || now) > 90000) {
              nb._ageAt = now;
              log(`[reflex] no server ticks for 90s — closing the dead lane`);
              try {
                nb.end?.();
              } catch {
                /* ignore */
              }
            }
          }
          if (nb._lavaRescueActive) return;
          const feetNow = nb.entity.position.floored();
          const inLava = nb.entity.isInLava || nb.blockAt(feetNow)?.name === "lava";
          if (!inLava && nb._lavaDryUntil) {
            if (now < nb._lavaDryUntil) { nb.setControlState("jump", false); nb.setControlState("sprint", false); nb.setControlState("forward", false); nb.setControlState("sneak", true); return; }
            nb._lavaDryUntil = 0; nb.setControlState("sneak", false);
          }
          if (inLava) {
            if (isOverworldLavaContact(nb)) { nb._lavaReflex?.onPhysicsTick?.(); return; }
            if (now < (nb._lavaHoldUntil || 0)) return;
            if (!nb._lavaSince) {
              nb._lavaSince = now; nb._lavaT = nb._lastDry || null;
              log(`[reflex] in lava — swimming for shore`);
              if (now - (nb._lavaCancelAt || 0) > 10000) { nb._lavaCancelAt = now; cancelSteps(nb); }
            }
            const col = lavaColumnTop(nb, nb.entity.position), lavaTop = col ? col.top : Math.floor(feetNow.y);
            const fx = Math.floor(feetNow.x), fz = Math.floor(feetNow.z);
            const validT = (t) => !!t && t.y === lavaTop + 1 && lavaBodyDry(nb, nb.entity.position, Math.floor(t.x), t.y, Math.floor(t.z)) && lavaCorridorFree(nb, nb.entity.position, fx, fz, Math.floor(t.x), Math.floor(t.z), t.y);
            if (!validT(nb._lavaT)) { nb._lavaT = null; nb._lavaAimAt = 0; }
            if (!nb._lavaT && now - (nb._lavaAimAt || 0) > 600) { nb._lavaAimAt = now; nb._lavaT = pickLavaShore(nb, nb.entity.position, lavaTop); }
            const lt = nb._lavaT;
            if (lt) { nb.lookAt(lavaAimPoint(lt), true).catch(() => {}); nb.setControlState("jump", true); nb.setControlState("sprint", false); nb.setControlState("forward", true); }
            return;
          }
          if (nb._lavaSince) {
            const feetBlock = nb.blockAt(feetNow), headBlock = nb.blockAt(feetNow.offset(0, LAVA_UP, 0)), hotName = (b) => /^(lava|flowing_lava)$/.test(String(b?.name || ""));
            let overHot = hotName(feetBlock) || hotName(headBlock);
            for (let oy = 1; oy <= 3 && !overHot; oy++) { const probe = nb.blockAt(feetNow.offset(0, -oy, 0)); if (hotName(probe)) overHot = true; else if (probe && probe.boundingBox === "block") break; }
            const dryFooting = nb.entity.onGround === true && lavaBodyDry(nb, nb.entity.position, Math.floor(feetNow.x), Math.floor(feetNow.y), Math.floor(feetNow.z));
            if (!dryFooting && overHot) {
              const lt = nb._lavaT;
              if (lt) nb.lookAt(lavaAimPoint(lt), true).catch(() => {});
              nb.setControlState("jump", true);
              if (lt) { nb.setControlState("sprint", false); nb.setControlState("forward", true); }
              return;
            }
            nb._lavaSince = 0; nb._lavaT = null; nb.clearControlStates?.();
            if (dryFooting) { nb.setControlState("sneak", true); nb._lavaDryUntil = now + 900; }
            log(`[reflex] out of lava`);
          }
          // dry footing memory — the swim-back target when a lava step-in
          // has no better shore candidate
          nb._lastDry = feetNow;
          const head = nb.blockAt(nb.entity.position.offset(0, 1.62, 0).floored());
          const wet = /water|bubble_column|kelp|seagrass/.test(String(head?.name || ""));
          // a deliberate in-water scoop (fillWaterBucket) holds the reflex
          // for its ~2s aim+click — same convention as the other runner
          if (now < (nb._airHoldUntil || 0)) {
            nb._wetSince = 0;
            if (nb._airSwim) {
              nb._airSwim = false;
              nb.setControlState("jump", false);
            }
            return;
          }
          if (!wet) {
            nb._wetSince = 0;
            if (nb._airSwim) {
              nb._airSwim = false;
              // forward belongs to the shore swim. Clearing it the moment the
              // head breaks the surface pinned the bot bobbing at 125,62,-178.
              nb.setControlState("jump", false);
            }
            return;
          }
          nb._wetSince = nb._wetSince || now;
          if (now - nb._wetSince < 7000) return;
          if (!nb._airSwim) {
            nb._airSwim = true;
            log(`[reflex] submerged ${Math.round((now - nb._wetSince) / 1000)}s — swim up`);
            if (now - (nb._airCancelAt || 0) > 20000) {
              nb._airCancelAt = now;
              cancelSteps(nb);
            }
          }
          nb.setControlState("jump", true);
          nb.look(nb.entity.yaw, Math.PI / 2, true).catch(() => {});
        } catch {
          /* ignore */
        }
      }, 300);
      nb.once("end", () => clearInterval(nb._airReflex));
    }

    nb.on("death", () => {
      deaths += 1;
      harness?.notifyDeath(state.phase);
      const p = nb.entity?.position;
      log(`DEATH #${deaths} phase=${state.phase}${p ? ` at=${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}` : ""}`);
      state.justDied = true;
      // The ratchet is per-life: the empty respawn bag re-earns every split.
      // Resetting here (not waiting for detectPhase to see 0 items) keeps a
      // stale pre-death inventory read from re-ratcheting the floor first.
      resetPhaseFloor();
      // burrow/pocket loops in progression.js bail on state._diedAt — the
      // other runner sets it on death; this one never did
      state._diedAt = Date.now();
      // dead-body context ends: the shelter/burrow flags park the combat
      // reflex behind walls the respawn no longer stands inside
      nb._inShelter = false;
      nb._burrowActive = false;
      // 145455: the post-respawn night burrow re-used the pre-death strip
      // direction and ground into the same gravel face for 4min —
      // STALL_DETECTED. Fresh life, fresh dig heading and dud tally.
      state._nightStripDir = null;
      state._nightStripTries = 0;
      state._nightDudCells = 0;
      if (p) {
        const pts = (state._deathPts = (state._deathPts || []).filter((d) => Date.now() - d.t < 600000));
        pts.push({ x: p.x, y: p.y, z: p.z, t: Date.now() });
        const cluster = pts.filter((d) => Math.hypot(d.x - p.x, d.z - p.z) < 150);
        if (cluster.length >= 2) {
          state.campZone = {
            x: Math.round(cluster.reduce((a, d) => a + d.x, 0) / cluster.length),
            z: Math.round(cluster.reduce((a, d) => a + d.z, 0) / cluster.length),
          };
          log(`[camp] zone ${state.campZone.x},${state.campZone.z}`);
        }
        try {
          deathZonesSaveFile(nb, state._deathPts, state.campZone);
        } catch {
          /* best-effort */
        }
        try {
          const strat = state._strat || strategyLoad(nb);
          state._strat = strat;
          strat.deaths = strat.deaths || [];
          strat.deaths.push({
            x: p.x,
            y: p.y,
            z: p.z,
            t: Date.now(),
            phase: state.phase || "wood",
          });
          strat.deaths = strat.deaths.slice(-80);
          strategyRecord(strat, state.phase || "wood", "default", siteKey(p), "death");
          strategySave(strat);
          log(`[gov] death recorded site=${siteKey(p)} phase=${state.phase || "wood"}`);
        } catch {
          /* ledger is best-effort */
        }
      }
      // The iron step was still pathing after respawn and walked the naked bot
      // back into the zombie. Drop that step before the next loop.
      cancelSteps(nb);
    });

    nb.on("respawn", () => {
      log(`RESPAWN phase=${detectPhase(nb)}`);
      state._spawnedAt = Date.now();
      nb._spawnHp = null;
      nb._lavaReflex?.attach?.();
    });
  }

  // A dead Paper lane burned all ten reconnects in run 060849 (chunk-tick
  // freeze on the SATA disk). After the third miss, probe the game port — if
  // nothing is listening and a launcher script exists locally, setsid it so
  // the world comes back instead of dying CONNECTION_LOST. Opt-in via
  // MC_SERVER_START / a file on disk; dev machines have neither.
  const MC_SERVER_START = legitRun ? "" : process.env.MC_SERVER_START || "/tmp/start-lane1.sh";
  let lastServerSpawn = 0;

  function probeServerPort() {
    return new Promise((resolve) => {
      const s = net.connect({ host: cfg.minecraft.host, port: cfg.minecraft.port });
      s.setTimeout(3000);
      const done = (ok) => {
        s.destroy();
        resolve(ok);
      };
      s.once("connect", () => done(true));
      s.once("timeout", () => done(false));
      s.once("error", () => done(false));
    });
  }

  function respawnLocalServer() {
    if (!MC_SERVER_START || Date.now() - lastServerSpawn < 120000) return;
    if (!fs.existsSync(MC_SERVER_START)) return;
    lastServerSpawn = Date.now();
    try {
      const p = child_process.spawn("setsid", ["bash", MC_SERVER_START], { detached: true, stdio: "ignore" });
      // an unhandled 'error' event on the child (missing setsid/script)
      // throws into uncaughtException — fire-and-forget means that too
      p.on("error", (err) => log(`[harness] server respawn spawn error: ${err?.message || err}`));
      p.unref();
      log(`[harness] port ${cfg.minecraft.port} closed — spawned ${MC_SERVER_START} pid=${p.pid}`);
    } catch (err) {
      log(`[harness] server respawn failed: ${err?.message || err}`);
    }
  }

  // a park during boot must not kill the run before it starts — same
  // 3-strike rule as the mid-loop reconnect
  for (let bootTry = 1; ; bootTry += 1) {
    try {
      await connect();
      break;
    } catch (err) {
      if (bootTry >= 3) throw err;
      log(`[harness] boot connect ${bootTry}/3 failed: ${err?.message || err} — retry in 3s`);
      await sleep(3000);
    }
  }
  log(`spawn ${bot.entity.position} ver=${bot.version} dim=${bot.game?.dimension}`);
  // The first tick after spawn has no entities yet. Jev and the governor
  // were picking "empty field, hold the grave" and then the mob list arrived.
  log("spawn settle 3s — chunks and entities before the governor");
  await sleep(3000);

  // Opus as advisor / unstucker — optional if API works
  try {
    if (cfg.api.keySource === "unavailable") throw new Error("no key configured");
    const llm = new LlmClient(cfg);
    await llm.whoami();
    llmOk = true;
    brain = new Brain({ bot, llm, cfg, mcData, log });
    brain.setMode("auto");
    brain.setGoal(
      "Пройди Minecraft: железо, портал, ад, крепость, стержни, жемчуг, глаза, крепость, Энд, убей дракона. Выживай."
    );
    brain.combat = combat;
    // Don't start brain auto-loop full speed — we call step when stuck
    log("API ready — Opus assist on stuck");
  } catch (err) {
    log(`API unavailable, pure progression skills: ${err?.message || err}`);
  }

  const t0 = Date.now();
  const startPhase = bot.entity ? detectPhase(bot) : "wood";

  // ---- benchmark harness: splits, stall watchdog, counters, run report ----
  harness = new RunHarness({ t0, maxMs: MAX_MS, meta: { headSha, plannerMode, legitRun } });
  _harness = harness;
  harness.attach({ bot, state, combat, log });
  harness.start();
  log(
    `[harness] timebox=${Math.round(harness.maxMs / 60000)}m splits s1=${harness.split1Ms / 60000}m s2=${harness.split2Ms / 60000}m s3=${harness.split3Ms / 60000}m stall=${harness.stallMs / 60000}m deaths<=${harness.maxDeaths} reports=${harness.reportsDir}`
  );

  try {
    const dzPath = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../logs/death-zones.json");
    const dz = JSON.parse(fs.readFileSync(dzPath, "utf8"));
    const recent = (dz.pts || []).filter((p) => p && Date.now() - p.t < 4 * 60 * 1000);
    if (recent.length) {
      state._deathPts = recent;
      state.justDied = true;
      log(`recent death drops to recover: ${recent.map((p) => `${p.x},${p.z}`).join(" ")}`);
    }
  } catch {
    /* no death file */
  }

  log(`[gov] ledger deaths=${(seeded?.deaths || []).length}`);

  // Wounded rejoin: wall, raid the known chests, cook, heal. The staircase
  // from the previous session is not the first step.
  combat.setMode("off");
  try {
    log("[rescue] pocket check before any dig");
    const rec = await Promise.race([rescuePocket(bot, mcData, log, state), connLost()]);
    log(`[rescue] ${rec?.message || "done"}`);
  } catch (err) {
    log(`[rescue] failed ${err?.message || err}`);
  }
  combat.setMode("auto");

  // Loop until the harness says stop — the time budget lives inside tick() on
  // the ACTIVE clock. A raw `Date.now()-t0` wall check used to exit mid-park
  // and finalizeReason() then mislabeled the stop as TIMEBOX (run 204138:
  // 7.1min active, 238min wall).
  // The try/finally guarantees the run report lands on ANY exit from this
  // loop — a throw used to reach main().catch and die with no report on
  // disk. writeReport is idempotent, so the epilogue's call just reuses
  // the file written here. (Loop body keeps its indent to stay readable.)
  try {
  while (!harness.stopReason) {
    if (connectionDead) {
      // socket dropped mid-run (host park severed Netty keepalive). Re-attach
      // a fresh bot — position/inventory live server-side, all harness metrics
      // live in this process. Ten failed reconnects = CONNECTION_LOST.
      if (harness.stopReason || reconnects >= 10) break;
      reconnects += 1;
      // exponential backoff — a server keepalive spike killed three instant
      // retries inside 6s in run 182350 (CONNECTION_LOST). The 60/90/120s tail
      // stretches total patience past 11min so a long host park no longer
      // spends every shot inside one stall window.
      const backoff = [5000, 15000, 30000, 60000, 60000, 90000, 90000, 120000, 120000, 120000][reconnects - 1] || 120000;
      harness.disconnect(); // parked, not stalling — bills the gap to lag_parked
      harness.event("reconnect", `connection lost — attempt ${reconnects}/10`);
      log(`[harness] connection lost — reconnect attempt ${reconnects}/10 in ${Math.round(backoff / 1000)}s`);
      await sleep(backoff);
      try {
        combat?.stop();
        // hard cap on the whole attempt — a createBot parked on a dead lane
        // must burn one retry slot, not the rest of the run
        await Promise.race([connect(), deadline(15000, "connect attempt")]);
        state.combat = combat;
        if (brain) {
          brain.bot = bot;
          brain.combat = combat;
        }
        harness.attach({ bot, state, combat, log });
        connectionDead = false;
        reconnects = 0;
        harness.reconnected(); // resume the stall clock fresh across the gap
        log("[harness] reconnected — run continues, metrics preserved");
        continue;
      } catch (err) {
        log(`[harness] reconnect ${reconnects}/10 failed: ${err?.message || err}`);
        // after the 3rd miss, a closed port means the server is gone — bring
        // it back ourselves rather than spending the rest of the retries
        if (reconnects >= 3 && !(await probeServerPort())) respawnLocalServer();
        if (reconnects >= 10) break;
        continue;
      }
    }
    act("loopGov");
    if (harness.tick()) break; // split timeout / stall / death limit
    if (bot._lavaRescueActive) { await sleep(100); continue; }
    if (!bot.entity) {
      await sleep(1000);
      continue;
    }
    if (state.floodZone) bot._floodZone = state.floodZone;
    if (state._floodZones) bot._floodZones = state._floodZones;

    // spawn/reconnect unstick inside the first ~15s: a hp drop digs the
    // head block, sidesteps to air over ground, eats under 14hp (the
    // checkpoint spawn at 122,-53,114 suffocated twice pre-step)
    await spawnUnstick(bot, mcData, state, log).catch(() => null);

    // fair: no stick tp
    state.boss = state.boss || {};
    assertLegitRunConfig(process.env, state);
    state.boss.allowStickTp = false;

    const gov = readRisk(bot, state);
    if (gov && (gov.risk.level !== state._govLevel || Date.now() - (state._govLogT || 0) > 90000)) {
      state._govLevel = gov.risk.level;
      state._govLogT = Date.now();
      const gp = gov.me;
      log(
        `[gov] risk=${gov.risk.level} ${gov.risk.danger} [${gov.risk.reasons.join(",")}] armor=${gov.armor} phase=${gov.phase} site=${gov.site} @${Math.floor(gp.x)},${Math.floor(gp.y)},${Math.floor(gp.z)} hp=${Math.round(bot.health ?? -1)} food=${bot.food ?? -1}`
      );
    }
    if (gov && state._govPhase && phaseRank(gov.phase) > phaseRank(state._govPhase)) {
      strategyRecord(gov.strat, state._govPhase, "default", gov.site, "ok");
      strategySave(gov.strat);
      log(`[gov] phase up ${state._govPhase} -> ${gov.phase}`);
    }
    if (gov) state._govPhase = gov.phase;
    if (
      gov &&
      (gov.risk.level === "safe" || gov.risk.level === "low") &&
      Date.now() - (state._govArmorT || 0) > 30000
    ) {
      state._govArmorT = Date.now();
      await (utilityPlanner ? equipArmorPreservingGold(bot) : equipAllArmor(bot)).catch(() => {});
    }
    // justDied still has the corpse to consider. A 96-block relocate
    // here walks the naked respawn away from the drops, then back.
    // Half a heart plus a 96-block relocate is the walk into the river.
    // Shelter or a short dry trek first; the cell can wait.
    // run_052058: the relocate ran with combat OFF for up to 40s — at night
    // that is a 96-block walk through skeletons that can legally shoot the
    // whole way (shot dead at 188,-11 mid-relocate). Night relocates are
    // skipped: the shelter path hunkers the site instead, and the eviction
    // re-fires on the next loop once it's day. The same relocate fired
    // UNDERGROUND once (a 96m cave trek at y=-1 is a mob gauntlet day or
    // night) — it is a surface maneuver only.
    const todReloc = bot.time?.timeOfDay ?? 0;
    const nightReloc = todReloc >= 12541 && todReloc <= 23458;
    const relocFeet = bot.entity?.position?.floored();
    const relocOpenSky = !!relocFeet && (bot.blockAt(relocFeet.offset(0, 1, 0))?.skyLight ?? 15) >= 4;
    // Wounded with a hostile inside 10m is a defense emergency. Utility
    // ownership only suppresses peaceful night work (burrow/phaseDiamond and
    // the +96 relocate) — never the survival reflex.
    const defenseEmergency =
      (bot.health ?? 20) <= 10 ||
      Object.values(bot.entities || {}).some(
        (e) =>
          e?.position &&
          e !== bot.entity &&
          /zombie|skeleton|creeper|spider|witch|pillager|stray|husk|drowned|piglin|blaze|wither_skeleton|ghast|magma_cube|hoglin|zoglin/.test(String(e.name || "")) &&
          e.position.distanceTo(bot.entity.position) <= 10
      );
    // A live portal errand (armor/supply recovery, ascent, lava scout, cast,
    // light, entry) is pinned to its site: a +96m relocate throws away the
    // surveyed pool/shaft. Ownership expires on its own once the planner stops
    // stepping, so a genuinely dead site can still be evacuated. The relocate
    // runs with combat OFF, so defenseEmergency must never unlock it — the
    // emergency/combat-defense reflex below owns survival with combat ON.
    const utilitySurveyOwned = relocatePinnedByPortalPipeline(utilityPlanner, { useUtilityPlanner, state, phase: null, bot });
    if (!nightReloc && !utilitySurveyOwned && relocOpenSky && !state.justDied && (bot.health ?? 20) > 6 && gov && siteSpent(gov.strat, gov.phase, gov.site) && Date.now() - (state._govRelocT || 0) > 180000) {
      state._govRelocT = Date.now();
      strategyRecord(gov.strat, gov.phase, "default", gov.site, "fail");
      strategySave(gov.strat);
      const tx = Math.round(gov.me.x + 96);
      const tz = Math.round(gov.me.z);
      log(`[gov] RELOCATE site ${gov.site} spent for ${gov.phase} -> ${tx},${tz}`);
      combat.setMode("off");
      try {
        await runStep(bot, () =>
          executeAction(bot, { type: "goto", x: tx, y: gov.me.y, z: tz, range: 8, timeoutMs: 40000 }, mcData)
        );
      } catch (err) {
        log(`[gov] relocate fail ${err?.message || err}`);
      }
      combat.setMode("auto");
      continue;
    }

    const phaseBefore = detectPhase(bot);
    const tod = bot.time?.timeOfDay ?? 0;
    const night = tod >= 12541 && tod <= 23458;
    // run_20261119_145455: a finished portal kit doesn't wait the night
    // out on the surface — underground the dark is free work time. With
    // portalPrepReady the shelter branch is skipped and the loop falls
    // through to progressionStep (phaseDiamond's descent legs to -52).
    // run_20261211_164744: the portal stage's own errand (surface ladder →
    // cast) must keep the night too — its climb began in daylight, night
    // fell before the bot surfaced, and the burrow hold then starved the
    // planner for 6 minutes.
    const portalErrandNight = Date.now() < (Number(state._portalNightWorkUntil) || 0);
    const nightWork = night && (portalPrepReady(bot, state) || portalErrandNight);
    // High risk on the obsidian sheet used to enter the night burrow, which
    // hops 22 blocks and walks into the lake. The frame stays and builds.
    // Mining the poured sheet is the portal. A mob crowd used to flip this
    // into the day shelter, which sprints off the sheet (walk toward 124,164).
    // One obsidian in the bag, or a block of it underfoot, is enough.
    const sheetFrame = () => {
      if ((bot.entity?.position?.y ?? 99) > -20) return false;
      if (countItem(bot, (i) => /^(diamond|netherite)_pickaxe$/.test(i.name)) < 1) return false;
      if (countItem(bot, (i) => i.name === "flint_and_steel" || i.name === "fire_charge") < 1) return false;
      if (countItem(bot, (i) => i.name === "obsidian") >= 1) return true;
      try {
        return !!bot.findBlock?.({ matching: (b) => b?.name === "obsidian", maxDistance: 8 });
      } catch {
        return false;
      }
    };
    const netherOrEnd = () => /nether|end/i.test(String(bot.game?.dimension || ""));
    if (netherOrEnd() && state.justDied) state.justDied = false;
    const armed = bot.inventory.items().some((i) => /_sword|_axe/.test(i.name));
    const high = gov?.risk?.level === "high";
    // hp-crit + hungry + unarmed scores 0.60. High starts at 0.65, so the
    // morning at site 1,-6 kept collecting with 6 HP until the 100s budget
    // cancelled it, then did the same step again. A hostile inside 12 m
    // is the grave, not another wood scan.
    const hurt = (bot.health ?? 20) <= 6;
    let jevHold = false;
    state._skipScratch = false;
    const leaveHole = starvedDay(bot);
    const foeNear = () => {
      const me = bot.entity.position;
      if (tod < 11600) return daySurfaceFoes(bot).some((e) => e.position.distanceTo(me) < 18);
      return Object.values(bot.entities || {}).some((e) => {
        if (!e?.position || e === bot.entity) return false;
        return (
          /zombie|skeleton|creeper|spider|witch|pillager|stray|husk|drowned/.test(String(e.name || "")) &&
          e.position.distanceTo(me) < 18
        );
      });
    };
    // Half a heart in daylight with an empty bar. Code prices the moves;
    // Jev picks among the ones that are legal. hold_grave is not legal
    // while the bar is empty, the bag has no tool, and it is still day.
    // Wood, stone and iron skip Jev entirely unless JEV_EARLY=1.
    const phaseNow = detectPhase(bot);
    const jevOff = !JEV_EARLY && (phaseNow === "wood" || phaseNow === "stone" || phaseNow === "iron");
    if (jevOff && state._jevSkipPhase !== phaseNow) {
      state._jevSkipPhase = phaseNow;
      log(`[jev] off phase=${phaseNow} — governor checklist`);
    }
    // A starving bot already topside gets nothing from the consult — the
    // day-cycle food paths (portalPrep errand / stockFood / the hunt gates)
    // are the way out, and 173943 looped pick=none short_optlist x14 here
    // while the scratch gate spun on the same surface cell. Fall through to
    // the normal day-cycle logic instead of re-asking.
    const surfaceStarve =
      (bot.food ?? 20) <= 0 &&
      ((bot.entity?.position?.y ?? 0) >= 60 ||
        (() => {
          try {
            const fp = bot.entity.position.floored();
            for (let dy = 1; dy <= 4; dy++) {
              const b = bot.blockAt(fp.offset(0, dy, 0));
              if (!b) continue;
              if ((b.skyLight ?? 0) >= 4) return true;
              if (!/^(air|cave_air|void_air)$/.test(String(b.name || ""))) return false;
            }
          } catch {
            /* column unreadable — keep the consult */
          }
          return false;
        })());
    if (
      !jevOff &&
      !surfaceStarve &&
      hurt &&
      (bot.food ?? 20) <= 0 &&
      !night &&
      (leaveHole || !foeNear()) &&
      Date.now() - (state._jevAt || 0) > 20000 &&
      Date.now() >= (state._jevNoneUntil || 0)
    ) {
      state._jevAt = Date.now();
      const opts = [];
      // Sealed at an empty bar is a stall, not safety: starvation floors at
      // 1 HP on Normal, so holding the grave just waits for STALL_DETECTED
      // (run_20261117_062111 picked it 3x at hp=1, maxD=0.5m). hold_grave
      // stays legal only while the grave actually protects — a hostile
      // inside 18m topside. Underground, or no foe near and nothing to eat,
      // it is illegal: the pick falls back to scratch_food.
      const gravePointless =
        (bot.food ?? 20) <= 0 &&
        foodNutrition(bot.inventory.items()) <= 0 &&
        ((bot.entity?.position?.y ?? 999) < 55 || !foeNear());
      if (!leaveHole && !gravePointless) {
        opts.push({
          id: "hold_grave",
          description:
            "Stay in or dig a sealed dirt hole. Cost: 0 health. You do not heal until the hunger bar is nearly full. You stay alive.",
        });
      }
      opts.push({
        id: "scratch_food",
        description:
          "Leave the hole. Punch one cow, pig, sheep or chicken within 40 blocks, or take hay, berries, or an apple. A hit at this health kills you. A death respawns at full health, which beats sitting the day in the hole.",
      });
      if (leaveHole || (bot.health ?? 0) > 2) {
        opts.push({
          id: "gather_wood",
          description:
            "Leave the hole and punch a tree. Chopping wood does not cost health. Craft the log in the bag into planks and a crafting table before you walk.",
        });
      }
      act("jev");
      const pick = await askJev(bot, log, opts);
      state._jevPick = pick;
      // pick=none earns a real backoff — the emergency-food governor must not
      // re-enter jev on the next tick after an HTTP error, a rejected choice,
      // or an empty option list (the 173943 short_optlist spin). A landed
      // pick clears it.
      if (pick == null) state._jevNoneUntil = Date.now() + 60000;
      else state._jevNoneUntil = 0;
      if (pick === "hold_grave" && (leaveHole || gravePointless)) {
        // treated as scratch_food: jevHold stays false so the hunt runs
        log(
          gravePointless
            ? "[jev] hold_grave blocked — pointless seal (no food, no threat)"
            : "[jev] hold_grave blocked — day, empty bar, no tool"
        );
      } else if (pick === "hold_grave") {
        jevHold = true;
      }
      if (pick === "gather_wood") state._skipScratch = true;
    }
    // A sword used to skip the night burrow, and the food hunt then walked
    // into a zombie (death at 153,68,-299). Night is the burrow until dawn.
    // Three open sprints at the same shooter never broke line of sight and
    // never reached food. One progression step is allowed to look for it.
    const utilityPhase = detectPhase(bot);
    // Underground armor supply is already safe from the surface night: never
    // hand the tick to burrowForNight (its portal-ready branch runs legacy
    // phaseDiamond descent legs), even when portalPrepReady is false because
    // the bot is wounded. Run 180726 leaked 308.8s of phaseDiamond this way.
    const nightPackFoes = night && (bot.health ?? 20) <= 10 ? Object.values(bot.entities || {}).filter((e) => e?.position && e !== bot.entity && /zombie|skeleton|creeper|spider|witch|pillager|stray|husk|drowned/.test(String(e.name || "")) && e.position.distanceTo(bot.entity.position) <= 12) : [];
    const nightPack = nightPackFoes.length >= 2 || nightPackFoes.some((e) => /zombie|skeleton|stray|bogged|husk|drowned/.test(String(e.name || "")));
    const utilityNightPlannerWork =
      (!defenseEmergency || nightPack) &&
      (utilityOwnsUndergroundPrep(utilityPlanner, { useUtilityPlanner, state, phase: utilityPhase, bot }) ||
        utilityOwnsPortalPipeline(utilityPlanner, { useUtilityPlanner, state, phase: utilityPhase, bot }) ||
        (useUtilityPlanner && state.plannerModuleOwned === true && utilityPhase === "diamond" && nightWork));
    if (utilityNightPlannerWork && Date.now() - (state._utilityNightBypassLogAt || 0) > 60000) {
      state._utilityNightBypassLogAt = Date.now();
      log("[gov] utility planner owns portal-ready night — burrow phaseDiamond bypass suppressed");
    }
    if (leaveHole && !night) {
      const here = bot.entity.position;
      const hole = state._holePos;
      const stillIn = !state._leftHole || (hole && here.distanceTo(hole) < 12);
      if (stillIn && Date.now() - (state._breakAt || 0) > 15000) {
        state._holePos = state._holePos || here.clone();
        state._breakAt = Date.now();
        combat.setMode("off");
        log(`[gov] starved day — leaving the hole tod=${tod | 0} hp=${Math.round(bot.health ?? -1)}`);
        try {
          await Promise.race([breakOutOfHole(bot, mcData, log), connLost()]);
        } catch (err) {
          log(`[escape] failed ${err?.message || err}`);
        }
        state._leftHole = true;
        combat.setMode("auto");
      }
    } else if ((state._shooterFlees || 0) >= 3 && !night) {
      log(`[gov] shooter loop x${state._shooterFlees} — one step to look for food`);
      state._shooterFlees = 0;
    } else if (!utilityNightPlannerWork && !leaveHole && !sheetFrame() && !netherOrEnd() && !shouldBlockShelterInWater(bot) && (state.justDied || (night && !nightWork) || high || (hurt && foeNear()) || jevHold)) {
      const lastDeath = state._deathPts?.[state._deathPts.length - 1];
      if (
        state.justDied &&
        lastDeath &&
        Date.now() - lastDeath.t < 4 * 60 * 1000 &&
        state._lootedAt !== lastDeath.t
      ) {
        state._lootedAt = lastDeath.t;
        const hostileName = (e) =>
          /zombie|skeleton|creeper|spider|witch|pillager|stray|husk|drowned/.test(String(e?.name || ""));
        const bomb = Object.values(bot.entities || {}).some(
          (e) => e?.position && /creeper/.test(String(e.name || "")) && e.position.distanceTo(bot.entity.position) < 8
        );
        // The dawn loot walked the naked respawn back onto the zombie, then
        // the skeleton. Drops under a live mob stay on the ground.
        const mobOnDrops = Object.values(bot.entities || {}).some((e) => {
          if (!e?.position || !hostileName(e)) return false;
          const onBot = e.position.distanceTo(bot.entity.position) < 20;
          const onCorpse = Math.hypot(e.position.x - lastDeath.x, e.position.z - lastDeath.z) < 16;
          return onBot || onCorpse;
        });
        // A death under y=50 is the flooded cave. Walking back puts the naked
        // bot on the same zombie. Leave those drops.
        const corpseWet = (() => {
          try {
            const y = Number.isFinite(lastDeath.y) ? lastDeath.y : bot.entity.position.y;
            const Vec = bot.entity.position.constructor;
            const at = bot.blockAt(new Vec(Math.floor(lastDeath.x), Math.floor(y), Math.floor(lastDeath.z)));
            const under = bot.blockAt(new Vec(Math.floor(lastDeath.x), Math.floor(y) - 1, Math.floor(lastDeath.z)));
            return /water|kelp|seagrass|bubble/.test(String(at?.name || under?.name || ""));
          } catch {
            return false;
          }
        })();
        const tooDeep = Number.isFinite(lastDeath.y) && lastDeath.y < 64;
        if (night || bomb || mobOnDrops || tooDeep || corpseWet) {
          log(`drop written off @${Math.floor(lastDeath.x)},${Math.floor(lastDeath.y ?? 0)},${Math.floor(lastDeath.z)}`);
        } else {
          combat.setMode("off");
          act("lootDrops");
          log(`loot death drops @${Math.floor(lastDeath.x)},${Math.floor(lastDeath.y ?? bot.entity.position.y)},${Math.floor(lastDeath.z)}`);
          try {
            await runStep(bot, () =>
              executeAction(
                bot,
                {
                  type: "goto",
                  x: lastDeath.x,
                  y: lastDeath.y ?? bot.entity.position.y,
                  z: lastDeath.z,
                  range: 2,
                  timeoutMs: 60000,
                },
                mcData
              )
            );
            await sleep(900);
          } catch (err) {
            log(`drop written off @${Math.floor(lastDeath.x)},${Math.floor(lastDeath.z)} (${err?.message || err})`);
          }
          combat.setMode("auto");
        }
      }
      state.justDied = false;
      // Night never reaches ensureFed. A carried rotten_flesh or raw meat
      // has to be eaten here or the bot walks the whole night at food 0
      // and cannot sprint away from the creeper. run_044809 held a night at
      // hp=6/food=17: nothing fed it (bite floor was food<=6), natural regen
      // needs food>=18, so hp pinned at 6 until the stall watchdog killed
      // the run. Eat into the regen band whenever the hold is wounded.
      if ((bot.food ?? 20) <= 6 || ((bot.health ?? 20) < 16 && (bot.food ?? 20) < 18)) {
        const bite = bot.inventory.items().find((i) => {
          if (/poisonous|spider_eye|puffer|seeds/.test(i.name)) return false;
          if (/^(cooked_|bread|baked_potato|carrot|apple|beetroot|dried_kelp)/.test(i.name)) return true;
          if ((bot.food ?? 20) === 0 && (bot.health ?? 20) <= 6 && /beef|porkchop|mutton|rabbit|rotten_flesh/.test(i.name)) return true;
          return false;
        });
        if (bite) {
          const ate = await executeAction(bot, { type: "eat", item: bite.name, timeoutMs: 8000 }, mcData).catch(() => ({ ok: false }));
          if (ate?.ok) log(`[food] shelter bite ${bite.name} food=${bot.food}`);
        }
      }
      if (shouldBlockShelterInWater(bot)) {
        log("[gov] wet while eating — shelter aborted");
        continue;
      }
      const hostilesNear = Object.values(bot.entities || {}).filter((e) => e?.position && e !== bot.entity && /zombie|skeleton|creeper|spider|witch|pillager|stray|husk|drowned/.test(String(e.name || "")) && e.position.distanceTo(bot.entity.position) <= 10).length;
      let burrowT = null, burrowRet;
      if (hostilesNear > 0) {
        combat.setMode("auto");
        log(`[gov] shelter deferred — ${hostilesNear} hostiles within 10m; combat stays active`);
      } else {
      // Two instant burrow aborts already spent this cell. Keep walking
      // until the cooldown ends — calling burrow again puts the fuse back
      // on the same creeper.
      if (Date.now() < (state._burrowBanUntil || 0)) {
        if (night) {
          log("[gov] night — no walk, sealing on the next cell");
        } else {
          log("[gov] burrow on cooldown — walking clear");
          combat.setMode("off");
          await sprintAway(bot, 12000, state._fleeYaw ?? null);
          combat.setMode("auto");
          const banHigh = readRisk(bot, state)?.risk?.level === "high";
          if (banHigh) continue;
        }
      }
      // Combat auto-engages the zombie while the burrow tries to dig, so the
      // naked bot stands in melee. Sprint clear first, with combat off.
      // A burrow that returns in under 2s found no dirt and no path — do not
      // spin that failure under the same mob.
      if (shouldBlockShelterInWater(bot)) {
        log("[gov] wet before shelter — shelter aborted");
        continue;
      }
      combat.setMode("off");
      log(`shelter night=${night} armed=${armed} tod=${tod | 0} hp=${Math.round(bot.health ?? -1)}`);
      const packClose = Object.values(bot.entities || {}).some(
        (e) =>
          e?.position &&
          /zombie|skeleton|creeper|spider|witch|pillager|stray|husk|drowned/.test(String(e.name || "")) &&
          e.position.distanceTo(bot.entity.position) < 20
      );
      // Four seconds of sprint before the hole is how the dawn pack caught
      // the unarmed bot. Dig first when something is already in range.
      if (!packClose && !night) await sprintAway(bot, 4000);
      burrowT = Date.now();
      try {
        // Daytime burrowForNight returns instantly unless force is set, so
        // every dawn death "sheltered" by sprinting into the same zombie.
        burrowRet = await Promise.race([runStep(bot, () => burrowForNight(bot, mcData, log, !night, 0, state)), connLost()]);
      } catch (err) {
        log(`shelter fail ${err?.message || err}`);
      }
      }
      if (connectionDead) continue; // socket died mid-shelter — skip fail-recovery on a dead lane
      // run_20261120_044809: a fast TRUE return is a finished work leg
      // (portal-ready night leg / already-sealed hold), not a refused seal —
      // counting it as a fail "shifted 3 dry blocks" out of the defensive
      // pocket every ~8s until the stall watchdog killed the run at hp=6.
      if (Date.now() - burrowT < 2000 && !burrowRet) {
        state._shelterFails = (state._shelterFails || 0) + 1;
        // pickMethod's rule: a method that fails on this site is spent.
        // Two instant burrow aborts (creeper already on the hole) means
        // leave the cell instead of sprinting six seconds and digging again.
        if (night && bot.entity) {
          state._shelterFails = 0;
          const underNow = bot.blockAt(bot.entity.position.floored().offset(0, -1, 0));
          if (!underNow) {
            log("[gov] chunk not in — waiting, not shifting");
            await sleep(2000);
          } else {
          log("[gov] night seal failed — shifting 3 dry blocks");
          const me = bot.entity.position;
          const angles = [0, 60, -60, 120, -120, 180];
          for (const deg of angles) {
            const a = (deg * Math.PI) / 180;
            const tx = me.x + Math.sin(a) * 3;
            const tz = me.z + Math.cos(a) * 3;
            const feet = me.floored();
            const dest = feet.offset(Math.floor(tx) - feet.x, 0, Math.floor(tz) - feet.z);
            const under = bot.blockAt(dest.offset(0, -1, 0));
            if (!under || under.boundingBox !== "block" || /lava|fire|magma|air|water/.test(String(under.name || ""))) continue;
            const moved = await executeAction(
              bot,
              { type: "goto", x: tx, y: me.y, z: tz, range: 1, timeoutMs: 6000 },
              mcData
            ).catch(() => ({ ok: false }));
            if (moved?.ok) break;
          }
          try {
            await Promise.race([runStep(bot, () => burrowForNight(bot, mcData, log, true, 0, state)), connLost()]);
          } catch (err) {
            log(`night reseal fail ${err?.message || err}`);
          }
          await sleep(4000);
          }
        } else if (state._shelterFails >= 2 && bot.entity) {
          state._shelterFails = 0;
          const me = bot.entity.position;
          let dx = 1;
          let dz = 0;
          let best = 1e9;
          for (const e of Object.values(bot.entities || {})) {
            if (!e?.position || e === bot.entity) continue;
            if (!/zombie|skeleton|creeper|spider|witch|pillager|stray|husk|drowned/.test(String(e.name || ""))) continue;
            const d = e.position.distanceTo(me);
            if (d < best) {
              best = d;
              dx = me.x - e.position.x;
              dz = me.z - e.position.z;
            }
          }
          const n = Math.hypot(dx, dz) || 1;
          const tx = Math.round(me.x + (dx / n) * 48);
          const tz = Math.round(me.z + (dz / n) * 48);
          const strat = state._strat || strategyLoad(bot);
          state._strat = strat;
          strategyRecord(strat, detectPhase(bot), "burrow", siteKey(me), "fail");
          strategySave(strat);
          state._fleeYaw = Math.atan2(-(dx / n), -(dz / n));
          // Daytime only. At night a 48-block walk is the death spiral.
          state._burrowBanUntil = Date.now() + 25000;
          log(`[gov] method switch burrow -> walk away toward ${tx},${tz}`);
          await sprintAway(bot, 12000, state._fleeYaw);
        } else {
          log("shelter gave up immediately — sprinting clear");
          let fleeYaw = null;
          if (bot.entity) {
            const me = bot.entity.position;
            let best = 1e9;
            let dx = 0;
            let dz = 0;
            for (const e of Object.values(bot.entities || {})) {
              if (!e?.position || e === bot.entity) continue;
              if (!/zombie|skeleton|creeper|spider|witch|pillager|stray|husk|drowned/.test(String(e.name || ""))) continue;
              const d = e.position.distanceTo(me);
              if (d < best) {
                best = d;
                dx = me.x - e.position.x;
                dz = me.z - e.position.z;
              }
            }
            const n = Math.hypot(dx, dz) || 1;
            if (best < 40) fleeYaw = Math.atan2(-(dx / n), -(dz / n));
          }
          await sprintAway(bot, 6000, fleeYaw);
        }
      } else {
        state._shelterFails = 0;
      }
      combat.setMode("auto");
      const stillHigh = readRisk(bot, state)?.risk?.level === "high";
      const stillNight = (bot.time?.timeOfDay ?? 0) >= 12541 && (bot.time?.timeOfDay ?? 0) <= 23458;
      if (hostilesNear === 0 && !sheetFrame() && ((stillNight && !nightWork) || stillHigh || ((bot.health ?? 20) <= 6 && foeNear()))) {
        // hunkered for the night: the FIRST sealed-night wait is exempt from
        // the stall watchdog and restarts the split-1 clock on hole exit
        if (stillNight && !nightWork) {
          act("nightSealWait");
          // the burrow leg inside overwrote the act tag within ms — the
          // sampler can't arm the night exemption off it (run_044809
          // stalled mid-hold at active=260s). Signal it directly.
          harness?.noteNightHold();
        }
        continue;
      }
    }
    let step = { ok: false, phase: phaseBefore, message: "no step" };
    let stepTimer;
    const work = runStep(bot, () =>
      utilityPlanner ? utilityPlanner.step({ phase: phaseBefore }) : progressionStep(bot, mcData, state, log)
    );
    // pre-step anchor: the pace below compares `sp` against this to tell a
    // step that actually moved (fast-next) from an idle no-op.
    const stepFrom = bot.entity?.position ? { x: bot.entity.position.x, y: bot.entity.position.y, z: bot.entity.position.z } : null;
    try {
      // A strip or stair that never returns used to hold the whole run for
      // hours. 100s is under the burrow's dawn wait, which is not this call.
      // After the cancel, wait for that step to unwind. Starting the next
      // one immediately let the old hunt abort the new bite.
      step = await Promise.race([
        work,
        connLost(),
        new Promise((_, reject) => {
          stepTimer = setTimeout(() => {
            utilityPlanner?.control?.abort?.("step-budget");
            cancelSteps(bot);
            reject(new Error("step budget 100s"));
          }, 100000);
        }),
      ]);
    } catch (err) {
      if (err?.plannerFailFast) throw err;
      if (String(err?.message || err).includes("step budget")) {
        state._skyFails = 2;
        // The cancelled collect never incremented woodZeroGain, so the next
        // step walked back into the same 100s hang. Force the dry trek.
        if ((bot.health ?? 20) <= 6) state.woodZeroGain = Math.max(state.woodZeroGain || 0, 4);
        await Promise.race([work.catch(() => {}), sleep(3000)]);
      }
      step = { ok: false, phase: phaseBefore, message: `crash: ${err?.message || err}` };
      log(`STEP_CRASH ${step.message}`);
    } finally {
      clearTimeout(stepTimer);
    }
    const phaseAfter = detectPhase(bot);
    if (step.reason === "night-shelter-hold") {
      act("nightSealWait");
      harness?.noteNightHold?.();
    }

    if (step.milestone && step.milestone !== lastMilestone) {
      lastMilestone = step.milestone;
      state.milestones.push({ t: Date.now() - t0, milestone: step.milestone, phase: phaseAfter });
      log(`MILESTONE ${step.milestone} phase=${phaseAfter} inv=${JSON.stringify(inventorySnapshot(bot))}`);
      if (/IRON_SHIELD|IRON_SMELT|IRON_BUCKET|IRON_GEAR/.test(step.milestone)) requestSave(bot, log, step.milestone);
    }
    if (/cooked \d+|abort mine/.test(String(step.message || ""))) {
      requestSave(bot, log, step.message);
    }

    // real digging is progress even when the wander radius stays small —
    // strip legs turn and net displacement can sit <12m while the pick
    // works (run_20261120_072955 STALLed mid iron-hunt with mined>0 legs)
    if (/(?:mined|digs)=[1-9]\d*/.test(String(step.message || ""))) harness?.noteWork();
    if (phaseAfter === lastPhase) samePhaseSteps += 1;
    else {
      samePhaseSteps = 0;
      lastPhase = phaseAfter;
    }
    if (!step.ok) {
      const msg = String(step.message || "?").slice(0, 120);
      if (msg !== state._lastFailMsg || Date.now() - (state._lastFailT || 0) > 15000) {
        harness.event("step_fail", msg);
        state._lastFailMsg = msg;
        state._lastFailT = Date.now();
      }
    }

    const sp = bot.entity?.position;
    const spos = sp ? `${Math.floor(sp.x)},${Math.floor(sp.y)},${Math.floor(sp.z)}` : "?";
    const stepTelemetry = step.telemetry ? ` ${step.telemetry}` : "";
    log(
      `step=${state.steps} phase=${phaseAfter} ok=${step.ok} msg=${step.message}${stepTelemetry} hp=${Math.round(bot.health ?? -1)} food=${bot.food ?? -1} @${spos} stuck=${samePhaseSteps} deaths=${deaths}`
    );

    if (phaseAfter === "clear" || step.milestone === "CLEAR") {
      log("CLEAR ACHIEVED");
      break;
    }

    // dragon dead check
    const dim = String(bot.game?.dimension || "");
    if (/end/i.test(dim)) {
      const dragon = Object.values(bot.entities).find((e) => /dragon/i.test(String(e?.name || "")));
      const exitPortal = bot.findBlock?.({ matching: (b) => b?.name === "end_portal", maxDistance: 128 });
      // An unloaded dragon is not a kill. The fountain's portal blocks are.
      if (!dragon && exitPortal) {
        log("CLEAR — exit portal is open");
        state.milestones.push({ t: Date.now() - t0, milestone: "CLEAR", phase: "clear" });
        break;
      }
    }

    // stuck → Opus one step (rate-limit; diamond strip can legitimately take many steps)
    const stuckThresh = phaseAfter === "diamond" || phaseAfter === "portal" || phaseAfter === "nether" ? 20 : 12;
    if (samePhaseSteps >= stuckThresh && brain && llmOk && (!utilityPlanner || !state.plannerModuleOwned)) {
      log("STUCK — Opus brain.step()");
      act("brainStep");
      try {
        brain.resume();
        await Promise.race([brain.step(), connLost()]);
      } catch (err) {
        log(`Opus step fail: ${err?.message || err}`);
      }
      samePhaseSteps = 0;
      await sleep(1500);
    }

    // pace: the 500ms sampler fires only at macrotask yields — flush one
    // setImmediate so the step's own tail is billed to its tag, not to the
    // pace below. A moved step then yields ~120ms; an idle one still pays
    // the GC/pathfinder breathing room (was OOM ~4GB on thrash).
    await new Promise((r) => setImmediate(r));
    act("loopPace");
    const moved = !!(stepFrom && sp && Math.hypot(sp.x - stepFrom.x, sp.y - stepFrom.y, sp.z - stepFrom.z) >= 0.9);
    // iter22: a moved roof-highway leg pays 80ms, not the generic 120 —
    // _roofMode is armed by the nether dispatch (same `state` object via
    // memOf); the step-message regex is the fallback signal for roof legs
    // that moved while the flag was momentarily cleared. The bore's own
    // dig/place already yields the macrotask, so the extra 40ms was idle.
    const roofLeg = moved && (state._roofMode || /roof|tunnel|bore/.test(String(step?.message || "")));
    const pace = loopPaceMs({ phase: phaseAfter, message: step?.message, moved, roofLeg });
    await sleep(pace);
  }
  } finally {
    try {
      const clear = state.milestones.some((m) => m.milestone === "CLEAR");
      harness?.writeReport(harness.finalizeReason({ clear, connectionDead }), {
        clear,
        finalPhase: bot?.entity ? detectPhase(bot) : "dead",
        startPhase,
        llmOk,
        headSha,
        plannerMode,
        legitRun,
        legacyFallbacks: utilityPlanner?.legacyFallbacks ?? 0,
      });
    } catch {
      /* the report is best-effort — never let it mask the run's own error */
    }
  }

  combat?.stop();
  act("runEnd");
  const elapsed = Date.now() - t0;
  const finalPhase = bot.entity ? detectPhase(bot) : "dead";
  const inv = bot.entity ? inventorySnapshot(bot) : {};
  const clear = state.milestones.some((m) => m.milestone === "CLEAR") || finalPhase === "clear";
  const stopReason = harness.finalizeReason({ clear, connectionDead });
  log(`[harness] run over reason=${stopReason} elapsed=${(elapsed / 60000).toFixed(1)}m deaths=${deaths}`);

  const summary = {
    clear,
    stopReason,
    elapsedMs: elapsed,
    elapsedMin: Number((elapsed / 60000).toFixed(1)),
    finalPhase,
    deaths,
    milestones: state.milestones,
    inventory: inv,
    combat: combat?.getStats(),
    boss: state.boss,
    llmOk,
    phaseOrder: PHASES,
  };

  const md = `# Clear run result

- **clear**: ${clear}
- **elapsed**: ${summary.elapsedMin} min
- **finalPhase**: ${finalPhase}
- **deaths**: ${deaths}
- **llmOk**: ${llmOk}

## Milestones
${state.milestones.map((m) => `- +${(m.t / 60000).toFixed(1)}m **${m.milestone}** (${m.phase})`).join("\n") || "_none_"}

## Inventory snapshot
\`\`\`json
${JSON.stringify(inv, null, 2)}
\`\`\`

## Note
Fair run: no /give gear, no stickTp. Hybrid progression skills + combat + optional Opus unstuck.
`;

  fs.writeFileSync(RESULT_PATH, md);
  try {
    const rep = harness.writeReport(stopReason, { clear, finalPhase, startPhase, llmOk, headSha, plannerMode, legitRun, legacyFallbacks: utilityPlanner?.legacyFallbacks ?? 0 });
    log(`written ${rep.runPath}`);
  } catch (err) {
    log(`[harness] report write failed ${err?.message || err}`);
  }
  console.log("=== CLEAR_RUN_JSON ===");
  console.log(JSON.stringify(summary, null, 2));
  log(`written ${RESULT_PATH} clear=${clear}`);

  try {
    bot.quit("clear-run end");
  } catch {
    /* ignore */
  }
  process.exit(clear ? 0 : 2);
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

// Hard bound for awaits that can park forever on a dead TCP lane — the
// loser of the race keeps running as an orphan but the caller moves on.
function deadline(ms, what) {
  return new Promise((_, reject) => setTimeout(() => reject(new Error(`${what} timeout ${Math.round(ms / 1000)}s`)), ms));
}

// Pathfinder has no route out of the dug spawn crater. Walk by controls,
// away from the nearest hostiles, so a naked night respawn is not a stand-still.
function requestSave(bot, log, why) {
  const now = Date.now();
  if (now - (bot._lastSaveReq || 0) < 20000) return;
  bot._lastSaveReq = now;
  try {
    bot.chat("/save-all");
    log(`[save] save-all after ${String(why).slice(0, 80)}`);
  } catch (err) {
    log(`[save] save-all failed ${err?.message || err}`);
  }
}

async function sprintAway(bot, ms, yawOverride = null) {
  act("sprintAway");
  const me0 = bot.entity?.position;
  if (!me0) return;
  const foes = Object.values(bot.entities || {}).filter((e) => {
    if (!e?.position || e === bot.entity) return false;
    return /zombie|skeleton|creeper|spider|witch|husk|drowned|stray|slime|phantom|pillager/.test(
      String(e.name || "").toLowerCase()
    );
  });
  let dx = 1;
  let dz = 0;
  if (foes.length) {
    const cx = foes.reduce((s, e) => s + e.position.x, 0) / foes.length;
    const cz = foes.reduce((s, e) => s + e.position.z, 0) / foes.length;
    dx = me0.x - cx;
    dz = me0.z - cz;
  }
  let yaw = yawOverride == null ? Math.atan2(-dx, -dz) : yawOverride;
  try {
    bot.pathfinder?.setGoal(null);
  } catch {
    /* ignore */
  }
  bot.setControlState("sprint", true);
  bot.setControlState("forward", true);
  const t0 = Date.now();
  while (Date.now() - t0 < ms && bot.entity) {
    const pos = bot.entity.position;
    const fx = -Math.sin(yaw);
    const fz = -Math.cos(yaw);
    const at = (dy) => bot.blockAt(pos.offset(fx, dy, fz).floored());
    const name = (b) => String(b?.name || "air");
    const hole = (b) => !b || b.name === "air" || b.name === "cave_air" || b.name === "void_air";
    const lava = (b) => /lava|magma|fire/.test(name(b));
    const wet = (b) => /water|kelp|seagrass|bubble/.test(name(b));
    const f0 = at(0);
    const f1 = at(-1);
    const f2 = at(-2);
    const f3 = at(-3);
    // The last leave dug a path and dropped into lava. Don't step onto it.
    if (wet(f0) || wet(f1) || lava(f1) || lava(f2) || lava(f3) || (hole(f1) && hole(f2) && hole(f3))) {
      yaw += Math.PI / 2;
      bot.setControlState("forward", false);
      await sleep(80);
      bot.setControlState("forward", true);
    }
    bot.look(yaw, 0, true).catch(() => {});
    await sleep(120);
  }
  bot.clearControlStates?.();
}

const isMainModule = Boolean(process.argv[1]) && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMainModule) {
  main().catch((e) => {
    console.error("CLEAR_RUN_FAIL", e);
    process.exit(1);
  });
}
