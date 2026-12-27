import { executeAction } from "../../../actions.js";
import { inventoryItems, moldBlockedUnderground, portalScaffoldName, siteRecord } from "../../../progression.js";
import { acted, blocked, done, waiting } from "../../../planner/stage.js";
import { normalizeName } from "../../../planner/snapshot.js";
import { ensurePortalPickaxe } from "../../nether/equipment.js";
import { banMoldSite, executeLavaMoldStep, installMoldScaffoldGuard, moldPadOrigins, moldPadPlan, moldSiteBanned, moldSiteKey } from "../lava-mold.js";
import { cancelSteps } from "../../../stepctl.js";
import { PLANK_RE, LOG_RE, SCOUT_POOL_APPROACH_FAILS, BEACON_HOP_BAN_RADIUS, NIGHT_WORK_MS, MOLD_CAST_BUDGET_MS, MOLD_SITE_FAIL_LIMIT, MOLD_PAD_MOVE_MIN, MOLD_PAD_MOVE_MAX, MOLD_PAD_POOL_REACH, MOLD_PAD_FILL_LIMIT, posOf, blockAt, open, exactCount, lighterName, runAction, skyExit, inventoryPickUses, withoutPathDigging, spendGotoBudget } from "./common.js";
import { approachStandable, enterLitPortal, placeCubeDirect } from "./frame.js";
// A refused/timed-out approach is not a pool verdict: count only real
// no-progress beats and ban the pool on the second one, never on the first
// timeout or a ranged-defense interrupt.
export function notePoolApproachFailure(state, pool) {
  const key = pool?.key || `${Math.round(pool?.pos?.x ?? 0)},${Math.round(pool?.pos?.y ?? 0)},${Math.round(pool?.pos?.z ?? 0)}`;
  if (!state) return { key, fails: 0, ban: false };
  state._portalPoolApproach = state._portalPoolApproach && typeof state._portalPoolApproach === "object" ? state._portalPoolApproach : {};
  const fails = (Number(state._portalPoolApproach[key]) || 0) + 1;
  state._portalPoolApproach[key] = fails;
  return { key, fails, ban: fails >= SCOUT_POOL_APPROACH_FAILS };
}
export function clearPoolApproachFailure(state, pool) {
  if (!state || !pool?.key || !state._portalPoolApproach) return;
  delete state._portalPoolApproach[pool.key];
}
// An unsafe casting stance must actually move: the old path returned waiting
// and re-read the same lip forever.
export function controlHeld(ctx) {
  if (!ctx?.control?.assertOwner || !ctx?.token) return true;
  try {
    ctx.control.assertOwner(ctx.token);
    return true;
  } catch {
    return false;
  }
}
// m1t M6: the stage budget cannot kill the cast promise. Hand it a private
// draft of state._lavaMold through a proxy and commit that draft only while
// the beat is still live; a late write after the 60s budget (or a hurt /
// ownership cancel) lands in the discarded draft, so state._lavaMold.tries and
// the frame shape cannot change after the timeout.
export function cloneMoldDraft(mold) {
  if (!mold || typeof mold !== "object") return mold;
  try {
    return JSON.parse(JSON.stringify(mold));
  } catch {
    return { ...mold };
  }
}
export function isolateMoldState(state) {
  const target = state && typeof state === "object" ? state : {};
  let draft = cloneMoldDraft(target._lavaMold);
  let deleted = !target._lavaMold;
  let open = true;
  const view = new Proxy(target, {
    get(obj, prop, recv) {
      if (prop === "_lavaMold") return deleted ? undefined : draft;
      return Reflect.get(obj, prop, recv);
    },
    set(obj, prop, value) {
      if (prop === "_lavaMold") {
        if (open) {
          draft = value;
          deleted = false;
        }
        return true;
      }
      return Reflect.set(obj, prop, value);
    },
    deleteProperty(obj, prop) {
      if (prop === "_lavaMold") {
        if (open) {
          draft = undefined;
          deleted = true;
        }
        return true;
      }
      return Reflect.deleteProperty(obj, prop);
    },
  });
  return {
    state: view,
    commit() {
      if (!open) return false;
      open = false;
      if (deleted) delete target._lavaMold;
      else target._lavaMold = draft;
      return true;
    },
    discard() {
      open = false;
    },
  };
}
export async function castWithinBudget(bot, ctx, { pool = null } = {}) {
  if (!controlHeld(ctx)) return { ok: false, cancelled: true, message: "lava mold cancelled: control ownership changed" };
  // An explicitly injected cast (tests and legacy callers) keeps the old
  // draft-isolation contract. The production path is m2m's own engine, which
  // writes every world/inventory change atomically and therefore must see the
  // real state object.
  const injected = typeof ctx.castPortalLavaMold === "function" ? ctx.castPortalLavaMold : null;
  const budgetMs = Math.max(250, Math.min(Number(ctx?.moldCastBudgetMs) || MOLD_CAST_BUDGET_MS, MOLD_CAST_BUDGET_MS));
  let timer = null;
  let hurt = false;
  const hpAtStart = Number(bot?.health ?? 20);
  const scaffoldGuard = installMoldScaffoldGuard(bot);
  const moldIsolation = injected ? isolateMoldState(ctx.state) : null;
  const castState = moldIsolation ? moldIsolation.state : ctx.state || {};
  const liveState = ctx?.state && typeof ctx.state === "object" ? ctx.state : null;
  const moldBeforeHurt = !moldIsolation && liveState?._lavaMold ? cloneMoldDraft(liveState._lavaMold) : null;
  const moldKeyBeforeHurt = moldBeforeHurt ? moldSiteKey(moldBeforeHurt) : null;
  const stepFailsBeforeHurt = moldKeyBeforeHurt && liveState?._moldStepFails ? liveState._moldStepFails[moldKeyBeforeHurt] : undefined;
  const siteBanBeforeHurt = moldKeyBeforeHurt && liveState?._moldSiteBans ? liveState._moldSiteBans[moldKeyBeforeHurt] : undefined;
  // m2j7: the mould's own executeAction goto (the final park on the recorded
  // anchor, progression.js:24906) must draw from the same stage-wide budget as
  // enterLitPortal. progression.js is frozen, so the interception sits on
  // bot.pathfinder.setGoal: the real goto helper marks bot._phaseMove before
  // it sets the goal, which distinguishes a movement goto from a reflex goal.
  // A third movement goal is not installed; the goto helper then sees a
  // superseded goal (pathfinder.goal !== its goal) on the next 250ms poll.
  const gotoBudget = ctx?.gotoBudget || null;
  const pathfinder = bot?.pathfinder;
  const originalSetGoal = gotoBudget && pathfinder && typeof pathfinder.setGoal === "function"
    ? pathfinder.setGoal
    : null;
  if (originalSetGoal) {
    pathfinder.setGoal = function moldSetGoal(goal, ...rest) {
      if (goal && bot?._phaseMove === goal && !spendGotoBudget(gotoBudget)) {
        try {
          originalSetGoal.call(pathfinder, null, ...rest);
        } catch {
          /* pathfinder torn down */
        }
        return;
      }
      return originalSetGoal.call(pathfinder, goal, ...rest);
    };
  }
  // cast.hurt is reported only if the mold notices; low HP can also arrive
  // between its actions. Watch the live health and cancel the running step.
  const healthWatch = setInterval(() => {
    if (Number(bot?.health ?? 20) < hpAtStart) {
      hurt = true;
      cancelSteps(bot);
    }
  }, 200);
  // m2m3: the mold engine moves with the stage's own live helper. The planner
  // ctx (goal-planner.js:baseCtx) carries no executeAction key, so spreading
  // it into lava-mold.js left moldGoto without an adapter and every approach
  // beat became "no goto action". runAction is the exact goto the rest of this
  // stage uses: actions.js:executeAction (GoalNear + timeout) under the step's
  // control token, with the same gotoBudget the m2j7 setGoal interceptor reads.
  const moldCtx = {
    ...ctx,
    state: castState,
    executeAction: (targetBot, action) => runAction(targetBot, ctx, action),
  };
  const run = Promise.resolve()
    .then(() => (
      injected
        ? injected(bot, ctx.mcData, castState, ctx.log)
        : executeLavaMoldStep(bot, moldCtx, { pool })
    ))
    .catch((err) => ({ ok: false, message: err?.message || String(err) }));
  const timeout = new Promise((resolve) => {
    timer = setTimeout(
      () => resolve({ ok: false, timeout: true, message: `lava mold exceeded the ${Math.round(budgetMs / 1000)}s stage budget` }),
      budgetMs
    );
  });
  let result;
  try {
    result = await Promise.race([run, timeout]);
  } finally {
    clearTimeout(timer);
    clearInterval(healthWatch);
    if (originalSetGoal) {
      try {
        pathfinder.setGoal = originalSetGoal;
      } catch {
        /* pathfinder torn down */
      }
    }
    // The adapter's inventory view is restored immediately, even when the
    // cast promise is still pending after the stage budget expired.
    scaffoldGuard.restore();
  }
  if (hurt) result = { ...(result || {}), ok: false, hurt: true, message: result?.message || "lava mold interrupted by damage" };
  if (hurt && liveState && moldBeforeHurt) {
    if (!liveState._lavaMold || typeof liveState._lavaMold !== "object") {
      liveState._lavaMold = cloneMoldDraft(moldBeforeHurt);
    }
    if (moldKeyBeforeHurt) {
      if (liveState._moldSiteBans && typeof liveState._moldSiteBans === "object") {
        if (siteBanBeforeHurt === undefined) delete liveState._moldSiteBans[moldKeyBeforeHurt];
        else liveState._moldSiteBans[moldKeyBeforeHurt] = siteBanBeforeHurt;
      }
      if (liveState._moldStepFails && typeof liveState._moldStepFails === "object") {
        if (stepFailsBeforeHurt === undefined) delete liveState._moldStepFails[moldKeyBeforeHurt];
        else liveState._moldStepFails[moldKeyBeforeHurt] = stepFailsBeforeHurt;
      }
      delete liveState._lavaMoldIdle;
    }
  }
  const live = !result?.timeout && !result?.cancelled && !hurt && controlHeld(ctx);
  if (moldIsolation) {
    if (live) moldIsolation.commit();
    else moldIsolation.discard();
  }
  if (result?.timeout || result?.cancelled || hurt || !controlHeld(ctx)) {
    try {
      bot.pathfinder?.setGoal?.(null);
    } catch {
      /* no pathfinder */
    }
    // Bump the step generation and clear controls so the orphaned cast
    // unwinds at its next bot action instead of fighting the next beat.
    cancelSteps(bot);
    if (result && !result.cancelled) result = { ...result, cancelled: !controlHeld(ctx) };
  }
  return result;
}
export function activeMoldKitMissing(bot) {
  const missing = [];
  if (inventoryPickUses(bot) <= 0) missing.push("pickaxe");
  const buckets = exactCount(bot, "bucket") + exactCount(bot, "water_bucket") + exactCount(bot, "lava_bucket");
  if (buckets < 1) missing.push("bucket");
  if (!lighterName(bot)) missing.push("flint_and_steel");
  return missing;
}
export function moldDeclineDiagnostic(bot) {
  if (moldBlockedUnderground(bot)) return "still underground";
  const missing = activeMoldKitMissing(bot);
  if (missing.length) return `kit missing: ${missing.join("+")}`;
  return "no scoopable source / water in cast reach";
}
export function moldPoolKey(mold) {
  const x = Number(mold?.px ?? mold?.ox);
  const z = Number(mold?.pz ?? mold?.oz);
  if (!Number.isFinite(x) || !Number.isFinite(z)) return null;
  return `${Math.round(x / 8)},${Math.round(z / 8)}`;
}
export function moldOrigin(mold) {
  if (!mold || typeof mold !== "object") return null;
  const ox = Math.floor(Number(mold.ox));
  const oy = Math.floor(Number(mold.oy));
  const oz = Math.floor(Number(mold.oz));
  return [ox, oy, oz].every(Number.isFinite) ? { ox, oy, oz } : null;
}
export async function groundMoldCell(bot, ctx, cell, item) {
  if (blockAt(bot, cell.x, cell.y, cell.z)?.boundingBox === "block") return true;
  const placed = await runAction(bot, ctx, { type: "place", item, x: cell.x, y: cell.y, z: cell.z, face: "top" });
  if (placed?.ok || blockAt(bot, cell.x, cell.y, cell.z)?.boundingBox === "block") return true;
  // a plant or a fluid body makes the stock action refuse the cell; the raw
  // placement replaces it, exactly like the mould's own fallback
  const direct = await placeCubeDirect(bot, ctx, item, cell);
  return direct || blockAt(bot, cell.x, cell.y, cell.z)?.boundingBox === "block";
}
// A bad plane is not a bad lake. moldSiteInit re-derives the wall from the
// bot's feet, so the only way off a refused plane is to stand elsewhere: a dry
// standable cell by the same shore whose four candidate planes are all out of
// the ban and structurally fixable.
export async function chooseMoldPad(bot, ctx, state, pool) {
  const me = posOf(bot?.entity?.position);
  if (!me) return null;
  const cells = [];
  for (let dx = -MOLD_PAD_MOVE_MAX; dx <= MOLD_PAD_MOVE_MAX; dx += 1) {
    for (let dz = -MOLD_PAD_MOVE_MAX; dz <= MOLD_PAD_MOVE_MAX; dz += 1) {
      const flat = Math.hypot(dx, dz);
      if (flat < MOLD_PAD_MOVE_MIN || flat > MOLD_PAD_MOVE_MAX) continue;
      for (const dy of [0, -1, 1]) {
        const cell = { x: Math.floor(me.x) + dx, y: Math.floor(me.y) + dy, z: Math.floor(me.z) + dz };
        if (!approachStandable(bot, cell)) continue;
        if (pool && Math.hypot(cell.x - pool.pos.x, cell.z - pool.pos.z) > MOLD_PAD_POOL_REACH) continue;
        const origins = moldPadOrigins({ x: cell.x, y: cell.y, z: cell.z });
        if (!origins.length) continue;
        if (origins.some((o) => moldSiteBanned(state, o))) continue;
        if (origins.some((o) => !moldPadPlan(bot, o).ok)) continue;
        cells.push({ ...cell, d: flat });
      }
    }
  }
  cells.sort((a, b) => a.d - b.d);
  for (const cell of cells.slice(0, 3)) {
    // m2j6: the re-site walk draws from the same two-goto stage budget. Three
    // noPath candidates in one beat were the audit's third goto.
    if (!spendGotoBudget(ctx?.gotoBudget || null)) break;
    await withoutPathDigging(bot, () => runAction(bot, ctx, {
      type: "goto", x: cell.x + 0.5, y: cell.y, z: cell.z + 0.5, range: 0.7, timeoutMs: 6000,
    }));
    const after = posOf(bot?.entity?.position);
    if (after && Math.hypot(after.x - me.x, after.z - me.z) >= 2) return cell;
  }
  return null;
}
// The mould only picks a site when state._lavaMold is empty, and its own scan
// never checks whether the bottom corners have a face to place against. Ground
// those two corners first — the frame floor row is a cell the mould already
// fills for its ring pours, so nothing about the lit shape changes.
export async function ensureMoldPad(bot, ctx, mold, pool) {
  const state = ctx.state || {};
  const origin = moldOrigin(mold);
  if (mold && (!origin || (Number(mold.i) || 0) > 1)) return null;
  const scaffold = portalScaffoldName(inventoryItems(bot), bot?.registry?.blocksByName || ctx.mcData?.blocksByName || {});
  if (!scaffold) return null;
  if (mold) {
    const plan = moldPadPlan(bot, origin);
    if (!plan.ok) {
      const key = banMoldSite(state, origin);
      delete state._lavaMold;
      state._moldScaffoldFail = null;
      const moved = await chooseMoldPad(bot, ctx, state, pool);
      if (moved) {
        return acted(`lava portal cast: site ${key} cannot hold its scaffold (${plan.bad[0]?.why || "no face"}) — banned 5 min, moved to ${moved.x},${moved.y},${moved.z}`, {
          phase: "portal",
          reason: "cast-lava-portal-resite",
        });
      }
      return blocked(`lava portal cast: site ${key} cannot hold its scaffold (${plan.bad[0]?.why || "no face"}) — banned, no dry pad in reach`, {
        phase: "portal",
        reason: "cast-lava-portal-resite",
      });
    }
    if (!plan.fills.length) return null;
    let grounded = 0;
    for (const cell of plan.fills) {
      if (!(await groundMoldCell(bot, ctx, cell, scaffold))) {
        return blocked(`lava portal cast: cannot ground the mould corner above ${cell.x},${cell.y},${cell.z}`, {
          phase: "portal",
          reason: "cast-lava-portal-resite",
        });
      }
      grounded += 1;
    }
    return acted(`lava portal cast: grounded ${grounded} mould corner(s) at ${origin.ox},${origin.oy},${origin.oz}`, {
      phase: "portal",
      reason: "cast-lava-portal-prep",
    });
  }
  const origins = moldPadOrigins(bot).filter((o) => !moldSiteBanned(state, o));
  if (!origins.length) {
    const moved = await chooseMoldPad(bot, ctx, state, pool);
    if (moved) {
      return acted(`lava portal cast: every mould plane off this stance is banned — moved to ${moved.x},${moved.y},${moved.z}`, {
        phase: "portal",
        reason: "cast-lava-portal-resite",
      });
    }
    return blocked("lava portal cast: every mould plane off this stance is banned and no dry pad is in reach", {
      phase: "portal",
      reason: "cast-lava-portal-resite",
    });
  }
  let grounded = 0;
  for (const originOffer of origins) {
    const plan = moldPadPlan(bot, originOffer);
    if (!plan.ok) continue;
    for (const cell of plan.fills.slice(0, MOLD_PAD_FILL_LIMIT)) {
      if (!(await groundMoldCell(bot, ctx, cell, scaffold))) continue;
      grounded += 1;
    }
  }
  if (!grounded) return null;
  return acted(`lava portal cast: grounded ${grounded} mould corner(s) for the shore pad`, {
    phase: "portal",
    reason: "cast-lava-portal-prep",
  });
}
// A scaffold refusal that changes nothing is dead-site evidence, not progress.
// Count it per plane and hand back the origin once the limit is reached.
export function noteMoldScaffoldFailure(state, moldBefore, cast, afterMold) {
  const beforeI = Number(moldBefore?.i) || 0;
  const afterI = Number(afterMold?.i) || 0;
  // "scaffold X,Y failed" is the corner place refusal; the mould's own
  // re-site after six tries names the same cell and counts the same way.
  const refused = /scaffold \d+,\d+ failed|re-siting \(cell \d+,\d+ resisted\)/.test(String(cast?.message || ""));
  const origin = moldOrigin(moldBefore);
  if (!origin || !refused || beforeI > 1 || afterI > 1) {
    state._moldScaffoldFail = null;
    return null;
  }
  const key = moldSiteKey(origin);
  const prev = state._moldScaffoldFail;
  // a re-site means the mould itself already spent six tries on this plane
  const resite = /re-siting \(cell \d+,\d+ resisted\)/.test(String(cast?.message || ""));
  const n = resite ? MOLD_SITE_FAIL_LIMIT : prev?.key === key ? Number(prev.n) + 1 : 1;
  state._moldScaffoldFail = { key, n };
  return n >= MOLD_SITE_FAIL_LIMIT ? origin : null;
}
export function holdNightWork(ctx) {
  if (ctx?.state && typeof ctx.state === "object") ctx.state._portalNightWorkUntil = Date.now() + NIGHT_WORK_MS;
}
export function clearNightWork(ctx) {
  if (ctx?.state && typeof ctx.state === "object") ctx.state._portalNightWorkUntil = 0;
}
export function plankSource(bot) {
  const pools = {};
  for (const it of inventoryItems(bot)) {
    const name = normalizeName(it.name);
    const n = Number(it.count) || 0;
    if (PLANK_RE.test(name)) pools[name] = (pools[name] || 0) + n;
    else if (LOG_RE.test(name)) {
      const planks = `${name.replace(LOG_RE, "")}_planks`;
      pools[planks] = (pools[planks] || 0) + n * 4;
    }
  }
  return Object.entries(pools).sort((a, b) => b[1] - a[1])[0] || null;
}
// Nether entry with no bench strands every nugget→ingot and golden_helmet craft.
export async function ensureNetherCraftingTable(bot, ctx) {
  if (exactCount(bot, "crafting_table") > 0) return null;
  const source = plankSource(bot);
  if (!source) return null;
  const [plankName, available] = source;
  if (available < 4) return null;
  const have = exactCount(bot, plankName);
  if (have < 4) {
    const planks = await runAction(bot, ctx, { type: "craft", item: plankName, count: 4 - have });
    if (!planks?.ok && exactCount(bot, plankName) < 4) return null;
  }
  if (exactCount(bot, plankName) < 4) return null;
  const table = await runAction(bot, ctx, { type: "craft", item: "crafting_table", count: 1 });
  return table?.ok ? "crafted crafting_table for the nether" : null;
}
export async function enterAfterLight(bot, ctx, lit, reason) {
  const p = posOf(lit);
  if (p) {
    try {
      siteRecord(bot, ctx.state, "portal", p, { dim: "overworld" });
    } catch {
      /* memory is best-effort */
    }
  }
  const pick = await ensurePortalPickaxe(bot, ctx, {
    onSurface: skyExit(bot, posOf(bot?.entity?.position)),
    require: true,
  });
  if (pick) return pick;
  const tableNote = await ensureNetherCraftingTable(bot, ctx);
  const entered = await enterLitPortal(bot, ctx);
  if (entered.ok) {
    clearNightWork(ctx);
    return done(`entered the_nether${tableNote ? `; ${tableNote}` : ""}`, { phase: "portal", milestone: "PORTAL", reason });
  }
  if (entered.reason === "supply-shortage") {
    return blocked(`portal lit but entry refused: ${entered.message || "supply shortage"}`, {
      phase: "portal",
      reason: "portal-entry-supply",
    });
  }
  return waiting(`portal lit; entry pending: ${entered.message || "still overworld"}`, { phase: "portal", reason });
}
export function activeMold(state) {
  return state?._lavaMold && typeof state._lavaMold === "object" ? state._lavaMold : null;
}
// Value snapshot: the cast mutates state._lavaMold in place, so holding the
// live reference made every real i: 0 -> 4 beat look like "no progress".
// The frame geometry (ox/oy/oz/ax/az/front/k/px/pz and any future field)
// must survive too: moldPortalInsideFrame reads the snapshot's ox/oy/oz, and
// without them a portal lit inside this very frame read as unverified.
export function moldSnapshot(mold) {
  if (!mold || typeof mold !== "object") return null;
  const wet = Array.isArray(mold.wet) ? mold.wet.length : Number(mold.wet);
  const pit = Array.isArray(mold.pit) ? mold.pit.length : Number(mold.pit);
  return {
    ...mold,
    i: Number(mold.i) || 0,
    tries: Number(mold.tries) || 0,
    wet: Number.isFinite(wet) ? wet : 0,
    pit: Number.isFinite(pit) ? pit : 0,
  };
}
export function noteSurfaceAnchor(state, feet) {
  const p = state && typeof state === "object" && feet ? posOf(feet) : null;
  if (p) state._lastSurfaceAnchor = { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z), at: Date.now() };
}
// m2b12: a beach point that refused 3 descent hops is closed for the TTL.
export function shorePointBanned(state, cell, now = Date.now()) {
  const bans = state?._portalShoreBans;
  if (!bans || !cell) return false;
  return Object.entries(bans).some(([key, until]) => {
    const [x, z] = String(key).split(",").map(Number);
    return Number(until) > now && Math.hypot(x - Number(cell.x), z - Number(cell.z)) <= BEACON_HOP_BAN_RADIUS;
  });
}
