import { Vec3 } from "vec3";
import { MotionControl } from "./control.js";
import { LegacyAdapter } from "./legacy.js";
import { collectSnapshot, FireResistanceTracker } from "./snapshot.js";
import { normalizeStageResult, stageResult, toProgressionResult, STAGE_STATUS, acted, yielded } from "./stage.js";
import { createNetherExpeditionStage } from "../stages/nether/expedition.js";
import { createOverworldPortalStage } from "../stages/overworld/portal.js";
import { lavaEscape } from "../progression.js";

const SOLO_ROUTE_BACKOFF_MS = 5000;

const WATER_BLOCK_RE = /water|bubble_column|kelp|seagrass/;
const AIR_BLOCK_RE = /^(air|cave_air|void_air)$/;
const EMERGENCY_NO_DIG_RE = /^(bedrock|barrier|command_block|chain_command_block|repeating_command_block|structure_block|structure_void|jigsaw|end_portal|end_portal_frame|spawner|trial_spawner|vault|chest|trapped_chest|ender_chest|furnace|blast_furnace|smoker|obsidian|infested_[a-z0-9_]+)$/;

function emergencySleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function emergencyFloorPoint(pos) {
  if (!pos) return null;
  const x = Math.floor(Number(pos.x));
  const y = Math.floor(Number(pos.y));
  const z = Math.floor(Number(pos.z));
  return [x, y, z].every(Number.isFinite) ? { x, y, z } : null;
}

function emergencyBlockAt(bot, x, y, z) {
  try {
    return bot?.blockAt?.(new Vec3(Math.floor(x), Math.floor(y), Math.floor(z))) || null;
  } catch {
    return null;
  }
}

function emergencyWater(block) {
  return WATER_BLOCK_RE.test(String(block?.name || ""));
}

function emergencyAir(block) {
  return !!block && AIR_BLOCK_RE.test(String(block.name || ""));
}

function emergencySolid(block) {
  const name = String(block?.name || "");
  return !!block && block.boundingBox === "block" && !emergencyWater(block) && !/lava|fire|magma/.test(name);
}

function pointDistance(a, b) {
  if (!a || !b) return 0;
  return Math.hypot(Number(a.x) - Number(b.x), Number(a.y) - Number(b.y), Number(a.z) - Number(b.z));
}

function dryEscapeCell(bot, cell) {
  const foot = emergencyBlockAt(bot, cell.x, cell.y, cell.z);
  const head = emergencyBlockAt(bot, cell.x, cell.y + 1, cell.z);
  const floor = emergencyBlockAt(bot, cell.x, cell.y - 1, cell.z);
  return emergencyAir(foot) && emergencyAir(head) && emergencySolid(floor);
}

function findDryEscapeCell(bot) {
  const feet = emergencyFloorPoint(bot?.entity?.position);
  if (!feet) return null;
  const candidates = [];
  for (let dx = -4; dx <= 4; dx += 1) {
    for (let dz = -4; dz <= 4; dz += 1) {
      if (!dx && !dz) continue;
      if (Math.hypot(dx, dz) > 4) continue;
      for (const dy of [0, 1, 2, -1]) {
        const cell = { x: feet.x + dx, y: feet.y + dy, z: feet.z + dz };
        if (!dryEscapeCell(bot, cell)) continue;
        candidates.push({ ...cell, score: Math.hypot(dx, dz) + Math.abs(dy) * 0.7 - dy * 0.15 });
      }
    }
  }
  candidates.sort((a, b) => a.score - b.score);
  return candidates[0] || null;
}

function openWaterColumn(bot) {
  const feet = emergencyFloorPoint(bot?.entity?.position);
  if (!feet) return false;
  for (let dy = 1; dy <= 8; dy += 1) {
    const block = emergencyBlockAt(bot, feet.x, feet.y + dy, feet.z);
    if (!block) return false;
    if (emergencyWater(block)) continue;
    if (emergencyAir(block)) return true;
    return false;
  }
  return false;
}

function emergencyDiggable(block) {
  const name = String(block?.name || "");
  return !!block && block.boundingBox === "block" && !emergencyWater(block) && !/lava|fire|magma/.test(name) && !EMERGENCY_NO_DIG_RE.test(name);
}

function emergencyDigCandidates(bot) {
  const feet = emergencyFloorPoint(bot?.entity?.position);
  if (!feet) return [];
  const out = [];
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    for (const dy of [1, 2, 0]) {
      const first = { x: feet.x + dx, y: feet.y + dy, z: feet.z + dz };
      const block = emergencyBlockAt(bot, first.x, first.y, first.z);
      if (!emergencyDiggable(block)) continue;
      const behind = emergencyBlockAt(bot, first.x + dx, first.y, first.z + dz);
      if (emergencyWater(behind) || /lava/.test(String(behind?.name || ""))) continue;
      out.push({ ...first, dx, dz, score: (dy === 1 ? 0 : dy === 2 ? 0.4 : 1) });
    }
  }
  return out.sort((a, b) => a.score - b.score);
}

function boundedEmergencyPromise(promise, timeoutMs, message) {
  const wrapped = Promise.resolve(promise);
  wrapped.catch(() => {});
  let timer = null;
  return Promise.race([
    wrapped,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), timeoutMs);
    }),
  ]).finally(() => clearTimeout(timer));
}

function normalizeEstimate(raw) {
  if (Number.isFinite(raw)) return { deficit: raw, cost: 1, utility: raw, goal: null };
  const r = raw && typeof raw === "object" ? raw : {};
  const deficit = Number.isFinite(Number(r.deficit)) ? Number(r.deficit) : 0;
  const cost = Math.max(0.001, Number.isFinite(Number(r.cost)) ? Number(r.cost) : 1);
  const utility = Number.isFinite(Number(r.utility)) ? Number(r.utility) : deficit / cost;
  return { ...r, deficit, cost, utility };
}

/**
 * Small utility/goal planner. It scores deficit reduction per unit time,
 * keeps the incumbent on close scores (hysteresis), cool downs repeatedly
 * rejected routes, and treats the legacy progression ladder as exactly one
 * fallback candidate — never as a second concurrent owner.
 */
export class UtilityGoalPlanner {
  constructor({
    modules = [],
    legacyAdapter = null,
    control = null,
    fireTracker = null,
    detectPhase = null,
    log = () => {},
    hysteresis = 0.12,
    cooldownMs = 45000,
    now = Date.now,
  } = {}) {
    this.modules = [];
    for (const module of modules) this.register(module);
    this.legacyAdapter = legacyAdapter;
    this.control = control || new MotionControl({ now });
    this.fireTracker = fireTracker || new FireResistanceTracker({ now });
    this.detectPhase = detectPhase;
    this.log = log;
    this.hysteresis = Math.max(0, Number(hysteresis) || 0);
    this.cooldownMs = Math.max(1000, Number(cooldownMs) || 45000);
    this.now = now;
    this.bot = null;
    this.mcData = null;
    this.state = null;
    this.combat = null;
    this.lastModuleId = null;
    this.lastModuleAt = 0;
    this.lastEstimate = null;
    this._routeFailures = new Map();
    this._routeCooldowns = new Map();
    this._routeCooldownMeta = new Map();
    this._plannerLogKey = null;
    this._plannerLogAt = null;
  }

  register(module) {
    if (!module?.id || typeof module.step !== "function") throw new Error("planner module needs id and step()");
    this.modules.push(module);
    return module;
  }

  attach({ bot, mcData, state, combat, generation = null, log = null } = {}) {
    if (bot) this.bot = bot;
    if (mcData) this.mcData = mcData;
    if (state) this.state = state;
    if (combat) this.combat = combat;
    if (log) this.log = log;
    if (generation != null) this.control.setGeneration(Number(generation));
    if (mcData && typeof this.fireTracker.setMcData === "function") this.fireTracker.setMcData(mcData);
    if (this.bot) this.fireTracker.attach(this.bot);
    if (this.combat && typeof this.combat.setOwnershipControl === "function") {
      this.combat.setOwnershipControl(this.control);
    }
    return this;
  }

  handleDisconnect() {
    this.control.abort("connection-lost");
    this.fireTracker.reconnect();
    this._lastSnapshotHp = null;
    if (this.combat && typeof this.combat.releaseFight === "function") {
      try {
        this.combat.releaseFight();
      } catch {
        /* combat may already be down with the socket */
      }
    }
  }

  snapshot(bot = this.bot, state = this.state) {
    return collectSnapshot(bot, state, { fireTracker: this.fireTracker, mcData: this.mcData });
  }

  _phase(bot, state) {
    try {
      if (typeof this.detectPhase === "function") return this.detectPhase(bot);
    } catch {
      /* fall back to state below */
    }
    return state?.phase || bot?._plannerPhase || "wood";
  }

  _headSubmerged(bot = this.bot) {
    const pos = bot?.entity?.position;
    if (!pos) return false;
    const eye = emergencyBlockAt(bot, pos.x, pos.y + 1.62, pos.z);
    return emergencyWater(eye);
  }

  _emergencyReason(snapshot, bot = this.bot) {
    if (!snapshot) return null;
    if (snapshot.lava?.feet || snapshot.lava?.head) return "lava-contact";
    if ((snapshot.oxygenLevel != null && snapshot.oxygenLevel <= 4) || this._headSubmerged(bot)) return "low-air";
    if (this._lastSnapshotHp != null && snapshot.hp > 0 && this._lastSnapshotHp - snapshot.hp >= 2) return "damage-taken";
    if (snapshot.hp > 0 && snapshot.hp <= 4.5) return "critical-hp";
    const contact = snapshot.criticalContact;
    const calmPiglin =
      contact?.name === "piglin" &&
      snapshot.armor?.hasGoldHelmet === true &&
      contact.angry !== true &&
      contact.hostile !== true &&
      contact.aggressive !== true &&
      contact.targeted !== true;
    if (contact && !calmPiglin && (contact.distance <= 1.2 || contact.name !== "blaze")) return `critical-contact:${contact.name}`;
    return null;
  }

  async _steerEmergencyEscape(bot, token, target, ms = 720) {
    const pos = bot?.entity?.position;
    if (!pos || !target) return { moved: 0, close: false };
    const start = { x: pos.x, y: pos.y, z: pos.z };
    const center = { x: target.x + 0.5, y: target.y, z: target.z + 0.5 };
    const closeEnough = () => {
      const now = bot?.entity?.position;
      return !!now && Math.hypot(now.x - center.x, now.z - center.z) <= 0.85 && Math.abs(now.y - center.y) <= 1.35;
    };
    if (!closeEnough()) {
      const dx = center.x - pos.x;
      const dz = center.z - pos.z;
      const yaw = Math.atan2(-dx, -dz);
      try {
        await bot.look?.(yaw, 0, false);
      } catch {
        /* best-effort steering */
      }
      try {
        bot.setControlState?.("jump", true);
        bot.setControlState?.("forward", true);
        bot.setControlState?.("sprint", true);
        const end = Date.now() + ms;
        while (!closeEnough() && Date.now() < end) {
          this.control.assertOwner(token);
          await emergencySleep(60);
        }
      } finally {
        try {
          bot.setControlState?.("forward", false);
          bot.setControlState?.("sprint", false);
          bot.setControlState?.("jump", false);
        } catch {
          /* controls may be absent in a mock */
        }
      }
    }
    const endPos = bot?.entity?.position;
    this.control.assertOwner(token);
    return { moved: pointDistance(start, endPos), close: closeEnough() };
  }

  async _swimUpEmergency(bot, token, ms = 620) {
    const startPos = bot?.entity?.position;
    const start = startPos ? { x: startPos.x, y: startPos.y, z: startPos.z } : null;
    try {
      if (bot.entity?.yaw != null) await bot.look?.(bot.entity.yaw, Math.PI / 2, true).catch(() => {});
      bot.setControlState?.("jump", true);
      const end = Date.now() + ms;
      while (Date.now() < end) {
        this.control.assertOwner(token);
        if (!this._headSubmerged(bot)) break;
        await emergencySleep(60);
      }
    } finally {
      try {
        bot.setControlState?.("jump", false);
      } catch {
        /* controls may be absent in a mock */
      }
    }
    const endPos = bot?.entity?.position;
    this.control.assertOwner(token);
    return pointDistance(start, endPos);
  }

  async _digEmergencyAirPocket(bot, token) {
    if (typeof bot?.dig !== "function") return null;
    for (const candidate of emergencyDigCandidates(bot).slice(0, 4)) {
      let dug = 0;
      for (let depth = 1; depth <= 2; depth += 1) {
        const cell = {
          x: candidate.x + candidate.dx * (depth - 1),
          y: candidate.y,
          z: candidate.z + candidate.dz * (depth - 1),
        };
        const block = emergencyBlockAt(bot, cell.x, cell.y, cell.z);
        if (emergencyAir(block) && !emergencyWater(block)) {
          return { ok: true, x: cell.x, y: cell.y, z: cell.z, dug, connected: true };
        }
        if (!emergencyDiggable(block)) break;
        try {
          this.control.assertOwner(token);
          await bot.lookAt?.(new Vec3(cell.x + 0.5, cell.y + 0.5, cell.z + 0.5), true).catch(() => {});
          await boundedEmergencyPromise(bot.dig(block), 6500, "emergency air dig timeout");
          dug += 1;
        } catch {
          try {
            bot.stopDigging?.();
          } catch {
            /* no dig in flight */
          }
          break;
        } finally {
          try {
            bot.stopDigging?.();
          } catch {
            /* no dig in flight */
          }
        }
        const opened = emergencyBlockAt(bot, cell.x, cell.y, cell.z);
        if (emergencyAir(opened) && !emergencyWater(opened)) {
          this.control.assertOwner(token);
          return { ok: true, x: cell.x, y: cell.y, z: cell.z, dug };
        }
        const beyond = emergencyBlockAt(bot, cell.x + candidate.dx, cell.y, cell.z + candidate.dz);
        if (emergencyAir(beyond) && !emergencyWater(beyond)) {
          this.control.assertOwner(token);
          return { ok: true, x: cell.x, y: cell.y, z: cell.z, dug, connected: true };
        }
      }
    }
    return null;
  }

  async _activeLowAirEscape(bot, token) {
    const startPos = bot?.entity?.position;
    const start = startPos ? { x: startPos.x, y: startPos.y, z: startPos.z } : null;
    const target = findDryEscapeCell(bot);
    if (target) {
      const steered = await this._steerEmergencyEscape(bot, token, target);
      if (steered.close || steered.moved >= 0.2) {
        return { ok: true, message: `swimming toward dry air ${target.x},${target.y},${target.z}`, shifted: steered.moved };
      }
    }

    if (openWaterColumn(bot)) {
      const risen = await this._swimUpEmergency(bot, token);
      if (risen >= 0.1 || !this._headSubmerged(bot)) return { ok: true, message: "swimming up toward air", shifted: risen };
    }

    const dug = await this._digEmergencyAirPocket(bot, token);
    if (dug?.ok) {
      const shift = pointDistance(start, bot?.entity?.position);
      return { ok: true, message: `dug emergency air pocket at ${dug.x},${dug.y},${dug.z} dug=${dug.dug || 1}`, shifted: shift };
    }

    const risen = await this._swimUpEmergency(bot, token, 420);
    const shifted = Math.max(risen, pointDistance(start, bot?.entity?.position));
    if (shifted >= 0.1 || !this._headSubmerged(bot)) return { ok: true, message: "forcing upward swim for air", shifted };
    return { ok: false, message: "no dry air route; continuing upward swim", shifted };
  }

  async _emergencyStep(bot, reason) {
    const token = this.control.acquire("planner:emergency");
    if (!token) return yielded(`emergency ${reason} — owner busy`, { phase: this._phase(bot, this.state) });
    try {
      this.control.assertOwner(token);
      try {
        bot.pathfinder?.setGoal?.(null);
      } catch {
        /* pathfinder may not be ready */
      }
      try {
        bot.clearControlStates?.();
      } catch {
        /* controls may be absent in a mock */
      }
      if (reason === "low-air") {
        const escape = await this._activeLowAirEscape(bot, token);
        const moved = Number.isFinite(escape?.shifted) ? ` moved=${escape.shifted.toFixed(1)}` : "";
        return acted(`emergency low-air — ${escape?.message || "active water escape"}${moved}`, {
          phase: this._phase(bot, this.state),
          reason: "low-air-escape",
        });
      }
      if (reason === "lava-contact") {
        const escaped = await lavaEscape(bot, this.mcData, this.log, this.state).catch((err) => ({ ok: false, message: err?.message || String(err) }));
        return acted(`emergency lava-contact — ${escaped?.message || (escaped?.ok ? "out of lava" : "still in lava")}`, {
          phase: this._phase(bot, this.state),
          reason: "lava-escape",
        });
      }
      if (/air/.test(reason)) {
        try {
          bot.setControlState?.("jump", true);
        } catch {
          /* best-effort swim reflex */
        }
      }
      return yielded(`emergency ${reason}`, { phase: this._phase(bot, this.state) });
    } finally {
      this.control.release(token);
    }
  }

  _routeKey(module, result) {
    const reason = result?.reason || result?.route || result?.message || "blocked";
    return `${module.id}:${String(reason).slice(0, 80)}`;
  }

  _cooldownActive(module, now) {
    for (const [key, until] of this._routeCooldowns.entries()) {
      if (until <= now) {
        this._routeCooldowns.delete(key);
        this._routeFailures.delete(key);
        this._routeCooldownMeta.delete(key);
      }
    }
    const prefix = `${module.id}:`;
    for (const [key, until] of this._routeCooldowns.entries()) {
      if (key.startsWith(prefix) && until > now) return key;
    }
    return null;
  }

  _noteResult(module, result, now, { alternativeCount = 0, state = null } = {}) {
    if (result?.status !== STAGE_STATUS.BLOCKED) {
      for (const key of [...this._routeFailures.keys()]) if (key.startsWith(`${module.id}:`)) this._routeFailures.delete(key);
      return;
    }
    const key = this._routeKey(module, result);
    const n = (this._routeFailures.get(key) || 0) + 1;
    this._routeFailures.set(key, n);
    if (n >= 2) {
      const soloBackoff = alternativeCount === 0;
      const cooldownMs = soloBackoff ? Math.min(this.cooldownMs, SOLO_ROUTE_BACKOFF_MS) : this.cooldownMs;
      this._routeCooldowns.set(key, now + cooldownMs);
      this._routeCooldownMeta.set(key, { since: now, ms: cooldownMs, solo: soloBackoff });
      if (soloBackoff && state && typeof state === "object") {
        state.memory = state.memory && typeof state.memory === "object" ? state.memory : {};
        state.memory.routeStrategyHint = {
          module: module.id,
          reason: result?.reason || result?.route || "blocked",
          action: "change-strategy-or-level",
          changeLevel: true,
          at: now,
          backoffMs: cooldownMs,
        };
      }
      this.log?.(`[planner] route cooldown ${key} after ${n} refusals backoff=${cooldownMs}ms`);
    }
  }

  _moduleRunnable(module, ctx) {
    try {
      return module.isDone(ctx) !== true && module.canRun(ctx) === true;
    } catch {
      return false;
    }
  }

  _estimate(module, ctx) {
    try {
      if (typeof module.estimate === "function") return normalizeEstimate(module.estimate(ctx.snapshot, ctx));
      if (typeof module.utility === "function") return normalizeEstimate(module.utility(ctx.snapshot, ctx));
    } catch (err) {
      return { deficit: 0, cost: 1, utility: 0, goal: null, error: err?.message || String(err) };
    }
    return { deficit: 1, cost: 1, utility: 1, goal: null };
  }

  _choose(candidates) {
    if (!candidates.length) return null;
    const sorted = [...candidates].sort((a, b) => b.estimate.utility - a.estimate.utility);
    const best = sorted[0];
    const incumbent = candidates.find((c) => c.module.id === this.lastModuleId);
    if (incumbent && incumbent.module.id !== best.module.id && incumbent.estimate.utility + this.hysteresis >= best.estimate.utility) {
      return incumbent;
    }
    return best;
  }

  _compactPlannerField(value, fallback = "none") {
    const text = String(value ?? fallback).trim().replace(/\s+/g, "_");
    return (text || fallback).slice(0, 80);
  }

  _plannerResultReason(result) {
    if (result?.reason) return result.reason;
    if (result?.route) return result.route;
    if (result?.milestone) return result.milestone;
    if (result?.status === STAGE_STATUS.ACTED) return result?.message || "acted";
    return "none";
  }

  _logPlannerTransition({ goal, stage, status, reason }, now = this.now()) {
    const compact = {
      goal: this._compactPlannerField(goal, "unlabeled"),
      stage: this._compactPlannerField(stage, "unknown"),
      status: this._compactPlannerField(status, "unknown"),
      reason: this._compactPlannerField(reason, "none"),
    };
    const key = `${compact.goal}|${compact.stage}|${compact.status}|${compact.reason}`;
    const due = this._plannerLogAt == null || now - this._plannerLogAt >= 10000;
    if (key === this._plannerLogKey && !due) return;
    this._plannerLogKey = key;
    this._plannerLogAt = now;
    this.log?.(`[planner] goal=${compact.goal} stage=${compact.stage} status=${compact.status} reason=${compact.reason}`);
  }

  async _legacyStep(bot, mcData, state, log) {
    if (!this.legacyAdapter) return { ok: false, phase: this._phase(bot, state), message: "no legacy adapter" };
    return await this.legacyAdapter.step(bot, mcData, state, log);
  }

  async step(bot = this.bot, mcData = this.mcData, state = this.state, log = this.log) {
    // Integrations may call step() after attach(), or pass a small options
    // object such as { phase }. Treat that object as a hint, never as a bot.
    if (bot && !bot.entity && !bot.inventory && this.bot) {
      bot = this.bot;
      mcData = this.mcData;
      state = this.state;
      log = this.log;
    }
    if (!bot?.entity) return { ok: false, phase: state?.phase || "wood", message: "planner has no entity" };
    if (this.bot !== bot || this.state !== state || this.mcData !== mcData) {
      this.attach({ bot, mcData, state, combat: state?.combat || this.combat, log });
    }
    const phase = this._phase(bot, state);
    const snapshot = collectSnapshot(bot, state, { fireTracker: this.fireTracker, mcData });
    const baseCtx = {
      planner: this,
      bot,
      control: this.control,
      fireTracker: this.fireTracker,
      legacyAdapter: this.legacyAdapter,
      combat: state?.combat || this.combat,
      mcData,
      state,
      log,
      phase,
      snapshot,
      refreshSnapshot: () => collectSnapshot(bot, state, { fireTracker: this.fireTracker, mcData }),
      now: this.now(),
    };

    // Ownership is a property of the migrated goal scope, not of a finished
    // module await. Compute it before emergency handling and before the module
    // await so the first emergency/timeout cannot fall through to brain.step().
    if (state) state.plannerModuleOwned = this.modules.some((module) => this._moduleRunnable(module, baseCtx));

    const emergency = this._emergencyReason(snapshot, bot);
    this._lastSnapshotHp = snapshot.hp;
    if (emergency) {
      const result = await this._emergencyStep(bot, emergency);
      this._logPlannerTransition({ goal: "emergency", stage: "planner.emergency", status: result.status, reason: emergency });
      const emergencyResult = toProgressionResult(result, phase);
      if (result.reason != null) emergencyResult.reason = result.reason;
      return emergencyResult;
    }

    const now = this.now();
    const candidates = [];
    const coolingDown = [];
    for (const module of this.modules) {
      if (!this._moduleRunnable(module, baseCtx)) continue;
      const activeRouteKey = this._cooldownActive(module, now);
      if (activeRouteKey) {
        coolingDown.push({ module, key: activeRouteKey });
        continue;
      }
      candidates.push({ module, estimate: this._estimate(module, baseCtx) });
    }

    const chosen = this._choose(candidates.filter((c) => c.estimate.utility > 0 || c.estimate.deficit > 0));
    if (!chosen && coolingDown.length) {
      // A migrated module owns its goal even while one route is cooling down.
      // Cooling down must never reopen the old naked progression.js farm path.
      const first = coolingDown[0];
      const until = this._routeCooldowns.get(first.key);
      const meta = this._routeCooldownMeta.get(first.key);
      if (Number.isFinite(until) && meta?.solo !== true) {
        const since = Number.isFinite(meta?.since) ? meta.since : now;
        const soloUntil = since + Math.min(this.cooldownMs, SOLO_ROUTE_BACKOFF_MS);
        if (until > soloUntil) this._routeCooldowns.set(first.key, soloUntil);
      }
      const result = yielded(`${first.module.id} route cooldown — holding migrated scope`, { phase });
      if (state) state.plannerModuleOwned = true;
      this.lastModuleId = first.module.id;
      this.lastModuleAt = now;
      this._logPlannerTransition({ goal: "route-cooldown", stage: first.module.id, status: result.status, reason: "route-cooldown" }, now);
      return toProgressionResult(result, phase);
    }
    if (!chosen) {
      const legacy = await this._legacyStep(bot, mcData, state, log);
      if (state) state.plannerModuleOwned = false;
      this.lastModuleId = null;
      this.lastEstimate = null;
      this._logPlannerTransition({ goal: "legacy", stage: "legacy", status: legacy?.ok === false ? "blocked" : "acted", reason: "fallback" }, now);
      return legacy;
    }

    const owner = `planner:${chosen.module.id}`;
    const token = this.control.acquire(owner);
    if (!token) {
      return toProgressionResult(yielded(`${chosen.module.id} waiting for movement owner`, { phase }), phase);
    }
    let result;
    try {
      this.control.assertOwner(token);
      if (state) state.plannerModuleOwned = true;
      const stepCtx = { ...baseCtx, token, module: chosen.module, estimate: chosen.estimate };
      result = normalizeStageResult(await chosen.module.step(bot, stepCtx), `${chosen.module.id} empty step`);
      this.control.assertOwner(token);
    } catch (err) {
      result = stageResult(STAGE_STATUS.BLOCKED, `${chosen.module.id} crash: ${err?.message || err}`, {
        phase,
        reason: "crash",
      });
    } finally {
      this.control.release(token);
    }

    const positiveAlternativeCount = candidates.filter(
      (candidate) => candidate.module.id !== chosen.module.id && (candidate.estimate.utility > 0 || candidate.estimate.deficit > 0)
    ).length;
    this._noteResult(chosen.module, result, now, { alternativeCount: positiveAlternativeCount, state });
    this._logPlannerTransition(
      {
        goal: chosen.estimate?.goal || chosen.module.goals?.[0] || "unlabeled",
        stage: chosen.module.id,
        status: result.status,
        reason: this._plannerResultReason(result),
      },
      now
    );
    if (state) state.plannerModuleOwned = true;
    this.lastModuleId = chosen.module.id;
    this.lastModuleAt = now;
    this.lastEstimate = chosen.estimate;
    const progressionResult = toProgressionResult({ phase, ...result }, phase);
    if (result.reason != null) progressionResult.reason = result.reason;
    return progressionResult;
  }

  /** True while a migrated module is the incumbent; used to keep the old LLM brain out of its body window. */
  shouldSuppressBrain(maxAgeMs = 30000) {
    return !!this.lastModuleId && this.now() - this.lastModuleAt <= maxAgeMs;
  }
}

/**
 * True when the utility planner owns the underground armor_shield_food stage.
 * The bot is already below the surface working the iron band, so the legacy
 * night burrow (and its phaseDiamond descent legs) has nothing to protect.
 * Run 180726 sealed at hp=13 because clear-run's bypass was gated on
 * portalPrepReady (hp>=16); burrowForNight's own looser portalReady gate then
 * ran four phaseDiamond legs, 308.8s of the run, while the bot was mining at
 * Y=-7..-27.
 */
export function utilityOwnsUndergroundPrep(planner, { useUtilityPlanner = false, state = null, phase = null, bot = null } = {}) {
  if (!useUtilityPlanner) return false;
  if (state?.plannerModuleOwned !== true) return false;
  if (String(phase || "") !== "diamond") return false;
  if (planner?.lastModuleId !== "nether.expedition") return false;
  const goal = String(planner?.lastEstimate?.goal || "");
  if (goal && goal !== "armor_shield_food") return false;
  const y = Number(bot?.entity?.position?.y);
  return Number.isFinite(y) && y < 55;
}

export function createUtilityPlanner({ progressionStep, detectPhase = null, log = () => {}, modules = null, ...opts } = {}) {
  const legacyAdapter = new LegacyAdapter(progressionStep);
  const plannerModules = modules || [createOverworldPortalStage(), createNetherExpeditionStage()];
  return new UtilityGoalPlanner({
    modules: plannerModules,
    legacyAdapter,
    detectPhase,
    log,
    ...opts,
  });
}
