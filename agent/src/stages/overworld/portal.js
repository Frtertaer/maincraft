import { Vec3 } from "vec3";
import { executeAction, isLavaSource, isWaterSource } from "../../actions.js";
import { castPortalLavaMold as progressionCastPortalLavaMold, fillWaterBucket, inventoryItems, moldBlockedUnderground, portalFrameCells, portalScaffoldName, siteRecord } from "../../progression.js";
import { controlled } from "../../planner/control.js";
import { acted, blocked, defineStage, done, waiting } from "../../planner/stage.js";
import { countExact, isNetherDimension, normalizeName } from "../../planner/snapshot.js";
import { equipmentDeficits } from "../nether/equipment.js";
const AIR_RE = /^(air|cave_air|void_air)$/;
const FLUID_RE = /^(water|flowing_water|lava|flowing_lava|bubble_column)$/;
const HOT_RE = /^(lava|flowing_lava|fire|soul_fire|magma_block)$/;
const UNBREAKABLE_RE = /^(bedrock|barrier|command_block|chain_command_block|repeating_command_block|structure_block|structure_void|jigsaw|end_portal|end_portal_frame|spawner|trial_spawner|vault|chest|trapped_chest|ender_chest)$/;
const COBBLE_RE = /^(cobblestone|cobbled_deepslate|blackstone)$/;
const PLANK_RE = /_planks$/;
const LOG_RE = /(?:_log|_wood)$/;
const ASCENT_DIRS = [[1, 0], [0, 1], [-1, 0], [0, -1]];
const ASCENT_BATCH = 8;
const ASCENT_BUDGET_MS = 20000;
const ASCENT_MOVE_MS = 3000;
const ASCENT_DIG_MS = 4000;
const ASCENT_HAZARD_RE = /^(lava|flowing_lava|water|flowing_water|bubble_column|fire|soul_fire|magma_block|gravel|sand|suspicious_sand|suspicious_gravel)$/;
const NIGHT_WORK_MS = 6 * 60 * 1000;
const FRAME = portalFrameCells();
const RING_SET = new Set(FRAME.ring);
const INTERIOR_SET = new Set(FRAME.interior);
function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }
function posOf(value) {
  if (!value) return null;
  const raw = value.position || value.pos || value;
  const x = Number(raw.x);
  const y = Number(raw.y);
  const z = Number(raw.z);
  return [x, y, z].every(Number.isFinite) ? { x, y, z } : null;
}
function dist(a, b) {
  if (!a || !b) return Infinity;
  if (typeof a.distanceTo === "function") { try { return a.distanceTo(b); } catch { /* numeric fallback */ } }
  return Math.hypot(Number(a.x) - Number(b.x), Number(a.y) - Number(b.y), Number(a.z) - Number(b.z));
}
function blockAt(bot, x, y, z) {
  try { return bot?.blockAt?.(new Vec3(Math.floor(x), Math.floor(y), Math.floor(z))) || null; } catch { return null; }
}
function open(block) { return !block || AIR_RE.test(normalizeName(block.name)); }
function exactCount(bot, name) {
  const wanted = normalizeName(name);
  return inventoryItems(bot).reduce((sum, it) => sum + (normalizeName(it?.name) === wanted ? Number(it.count) || 0 : 0), 0);
}
function countAny(bot, re) { return inventoryItems(bot).reduce((sum, it) => sum + (re.test(normalizeName(it?.name)) ? Number(it.count) || 0 : 0), 0); }
function lighterName(bot) {
  return exactCount(bot, "flint_and_steel") > 0 ? "flint_and_steel" : exactCount(bot, "fire_charge") > 0 ? "fire_charge" : null;
}
async function runAction(bot, ctx, action) {
  const exec = ctx.executeAction || executeAction;
  return await controlled(ctx.control, ctx.token, async () => exec(bot, action, ctx.mcData).catch((err) => ({ ok: false, message: err?.message || String(err) })));
}
function findPortalBlock(bot, maxDistance = 48) {
  try {
    const hit = bot?.findBlock?.({ matching: (b) => normalizeName(b?.name) === "nether_portal", maxDistance });
    if (hit) return hit;
  } catch {
    /* scan fallback below */
  }
  try {
    const hits = bot?.findBlocks?.({ matching: (b) => normalizeName(b?.name) === "nether_portal", maxDistance, count: 1 }) || [];
    const p = posOf(hits[0]);
    if (p) return blockAt(bot, p.x, p.y, p.z) || { name: "nether_portal", position: new Vec3(p.x, p.y, p.z) };
  } catch {
    /* no scan available */
  }
  return null;
}
function portalPositions(bot, maxDistance = 48) {
  let raw = [];
  try { raw = bot?.findBlocks?.({ matching: (b) => normalizeName(b?.name) === "nether_portal", maxDistance, count: 32 }) || []; } catch { raw = []; }
  const out = raw.map(posOf).filter(Boolean);
  if (out.length) return out;
  const one = posOf(findPortalBlock(bot, maxDistance));
  return one ? [one] : [];
}
function insidePortalColumn(bot) {
  const me = posOf(bot?.entity?.position);
  return !!me && [0, 1, -1].some((dy) => normalizeName(blockAt(bot, me.x, me.y + dy, me.z)?.name) === "nether_portal");
}
async function waitForNether(bot, timeoutMs, { requireColumn = false } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (isNetherDimension(bot)) return true;
    if (requireColumn && !insidePortalColumn(bot)) return false;
    await sleep(150);
  }
  return isNetherDimension(bot);
}
async function driveIntoPortal(bot, ctx, center, dx, dz, close) {
  const approach = { x: center.x + dx * 2.3, y: center.y - 1, z: center.z + dz * 2.3 };
  await runAction(bot, ctx, { type: "goto", x: approach.x, y: approach.y, z: approach.z, range: 0.8, timeoutMs: close ? 5000 : 14000 });
  try {
    await bot.lookAt?.(new Vec3(center.x, center.y + 0.4, center.z), true);
  } catch {
    /* steering is best-effort */
  }
  try {
    bot.setControlState?.("jump", true);
    bot.setControlState?.("forward", true);
    const deadline = Date.now() + 1800;
    while (Date.now() < deadline) {
      const me = posOf(bot?.entity?.position);
      if (!me || insidePortalColumn(bot) || dist(me, center) < 0.75) break;
      await sleep(120);
    }
  } finally {
    try {
      bot.setControlState?.("jump", false);
      bot.setControlState?.("forward", false);
    } catch {
      /* controls may be absent in a mock */
    }
  }
}
/** Enter the nearest lit portal and confirm the real dimension flip. */
export async function enterLitPortal(bot, ctx) {
  if (isNetherDimension(bot)) return { ok: true, message: "already in the_nether" };
  const me0 = posOf(bot?.entity?.position);
  const portals = portalPositions(bot, 48);
  if (!me0 || !portals.length) return { ok: false, message: "no lit portal" };
  const nearest = portals.reduce((a, b) => (dist(me0, a) <= dist(me0, b) ? a : b));
  const frame = portals.filter((p) => Math.hypot(p.x - nearest.x, p.z - nearest.z) <= 3);
  const floor = (frame.length ? frame : [nearest]).reduce((a, b) => (b.y < a.y ? b : a));
  try {
    siteRecord(bot, ctx.state, "portal", floor, { dim: "overworld" });
  } catch {
    /* memory is best-effort */
  }
  const center = { x: floor.x + 0.5, y: floor.y, z: floor.z + 0.5 };
  if (dist(me0, center) > 2.2) {
    await runAction(bot, ctx, { type: "goto", x: center.x, y: center.y, z: center.z, range: 0.8, timeoutMs: 12000 });
  }
  if (insidePortalColumn(bot)) await waitForNether(bot, 7000, { requireColumn: true });
  const close = dist(posOf(bot?.entity?.position), center) <= 8;
  for (const [dx, dz] of [[0, 1], [0, -1], [1, 0], [-1, 0]]) {
    if (isNetherDimension(bot)) break;
    await driveIntoPortal(bot, ctx, center, dx, dz, close);
    await waitForNether(bot, 6200);
  }
  const crossed = isNetherDimension(bot);
  if (crossed) {
    await bot.waitForChunksToLoad?.().catch(() => {});
    await sleep(250);
    // Materializing inside the twin can bounce the bot back on the teleport
    // cooldown. Take one short step away from the portal column when possible.
    const ret = findPortalBlock(bot, 3);
    const me = posOf(bot?.entity?.position);
    if (ret && me && insidePortalColumn(bot)) {
      const rp = posOf(ret) || center;
      let ax = me.x - (rp.x + 0.5);
      let az = me.z - (rp.z + 0.5);
      if (Math.hypot(ax, az) < 0.05) ax = 1;
      const n = Math.hypot(ax, az) || 1;
      ax /= n;
      az /= n;
      const ahead = blockAt(bot, me.x + Math.sign(ax), me.y, me.z + Math.sign(az));
      const below = blockAt(bot, me.x + Math.sign(ax), me.y - 1, me.z + Math.sign(az));
      if (!HOT_RE.test(normalizeName(ahead?.name)) && below?.boundingBox === "block") {
        try {
          await bot.lookAt?.(new Vec3(me.x + ax * 2, me.y, me.z + az * 2), true);
          bot.setControlState?.("forward", true);
          await sleep(350);
        } catch {
          /* exit nudge is best-effort */
        } finally {
          try {
            bot.setControlState?.("forward", false);
          } catch {
            /* controls may be absent */
          }
        }
      }
    }
  }
  return { ok: crossed, message: crossed ? "portal crossed" : "portal entry: still overworld" };
}
function frameCell(origin, orient, x, y) {
  return orient === "z" ? { x: origin.x, y: origin.y + y, z: origin.z + x } : { x: origin.x + x, y: origin.y + y, z: origin.z };
}
function evaluateFrameSite(bot, origin, orient, me = null) {
  let ringHave = 0;
  let ringOpen = 0;
  let floorOpen = 0;
  const blockers = [];
  const floorGaps = [];
  let fatal = 0;
  for (const [x, y, , kind] of FRAME.cells) {
    const p = frameCell(origin, orient, x, y);
    const b = blockAt(bot, p.x, p.y, p.z);
    const key = `${x},${y}`;
    const name = normalizeName(b?.name);
    if (RING_SET.has(key)) {
      if (name === "obsidian") ringHave += 1;
      else if (open(b)) ringOpen += 1;
      else if (FLUID_RE.test(name) || UNBREAKABLE_RE.test(name) || name === "obsidian") fatal += 1;
      else blockers.push(p);
    } else if (INTERIOR_SET.has(key)) {
      if (!open(b) && name !== "nether_portal") {
        if (FLUID_RE.test(name) || UNBREAKABLE_RE.test(name)) fatal += 1;
        else blockers.push(p);
      }
    } else if (kind === "corner" && FLUID_RE.test(name)) fatal += 1;
  }
  for (let x = 0; x <= 3; x += 1) {
    const p = frameCell(origin, orient, x, -1);
    const floor = blockAt(bot, p.x, p.y, p.z);
    const name = normalizeName(floor?.name);
    if (floor?.boundingBox === "block" && !FLUID_RE.test(name) && !HOT_RE.test(name)) continue;
    const below = blockAt(bot, p.x, p.y - 1, p.z);
    if (open(floor) && below?.boundingBox === "block" && !HOT_RE.test(normalizeName(below.name))) {
      floorOpen += 1;
      floorGaps.push(p);
    } else fatal += 1;
  }
  let botInside = false;
  if (me) {
    const fx = Math.floor(me.x);
    const fy = Math.floor(me.y);
    const fz = Math.floor(me.z);
    for (const key of [...RING_SET, ...INTERIOR_SET]) {
      const [x, y] = key.split(",").map(Number);
      const p = frameCell(origin, orient, x, y);
      if (fx === p.x && fz === p.z && (fy === p.y || fy + 1 === p.y)) botInside = true;
    }
  }
  const missing = Math.max(0, 10 - ringHave);
  const viable = fatal === 0 && blockers.length <= 10;
  return { origin, orient, ringHave, ringOpen, missing, blockers, floorGaps, fatal, viable, botInside, complete: ringHave >= 10 };
}
function scanObsidianFrame(bot, maxDistance = 24) {
  let hits = [];
  try {
    hits = bot?.findBlocks?.({ matching: (b) => normalizeName(b?.name) === "obsidian", maxDistance, count: 64 }) || [];
  } catch {
    hits = [];
  }
  const positions = hits.map(posOf).filter(Boolean);
  if (!positions.length) return null;
  const me = posOf(bot?.entity?.position);
  let best = null;
  for (const p of positions) {
    for (const orient of ["x", "z"]) {
      for (const key of FRAME.ring) {
        const [x, y] = key.split(",").map(Number);
        const origin = orient === "z" ? { x: p.x, y: p.y - y, z: p.z - x } : { x: p.x - x, y: p.y - y, z: p.z };
        const ev = evaluateFrameSite(bot, origin, orient, me);
        if (!ev.viable || ev.ringHave < 4) continue;
        const score = ev.ringHave * 100 - ev.blockers.length * 15 - ev.floorGaps.length * 4 - dist(me, origin);
        if (!best || score > best.score) best = { ...ev, score };
      }
    }
  }
  return best;
}
function newPortalSites(bot) {
  const me = posOf(bot?.entity?.position);
  if (!me) return [];
  const bx = Math.floor(me.x);
  const by = Math.floor(me.y);
  const bz = Math.floor(me.z);
  const offsets = [
    ["x", 2, 0], ["x", -5, 1], ["x", 2, 2], ["x", 2, -2],
    ["z", 2, 2], ["z", -2, 2], ["z", 1, -5], ["z", 1, 2],
  ];
  return offsets
    .map(([orient, dx, dz]) => evaluateFrameSite(bot, { x: bx + dx, y: by, z: bz + dz }, orient, me))
    .filter((site) => site.viable && !site.botInside)
    .sort((a, b) => a.blockers.length + a.floorGaps.length - (b.blockers.length + b.floorGaps.length));
}
function faceFor(frameFace, orient) {
  return orient !== "z" ? frameFace : frameFace === "east" ? "south" : frameFace === "west" ? "north" : frameFace;
}
async function digFrameBlockers(bot, ctx, site) {
  const unique = [];
  const seen = new Set();
  for (const p of site.blockers) {
    const key = `${p.x},${p.y},${p.z}`;
    if (!seen.has(key)) { seen.add(key); unique.push(p); }
  }
  for (const p of unique.slice(0, 8)) {
    const b = blockAt(bot, p.x, p.y, p.z);
    if (open(b)) continue;
    if (!b || FLUID_RE.test(normalizeName(b.name)) || UNBREAKABLE_RE.test(normalizeName(b.name))) return false;
    const dug = await runAction(bot, ctx, { type: "dig", x: p.x, y: p.y, z: p.z, timeoutMs: 9000 });
    if (!dug?.ok && !open(blockAt(bot, p.x, p.y, p.z))) return false;
  }
  return true;
}
async function placeFrameBlock(bot, ctx, item, p, face) {
  const placed = await runAction(bot, ctx, { type: "place", item, x: p.x, y: p.y, z: p.z, face });
  return placed?.ok === true || normalizeName(blockAt(bot, p.x, p.y, p.z)?.name) === normalizeName(item);
}
async function lightFrame(bot, ctx, site) {
  const lighter = lighterName(bot);
  if (!lighter) return null;
  const me = () => bot?.entity?.position?.floored?.() || posOf(bot?.entity?.position);
  const insideDoor = () => {
    const f = me();
    if (!f) return true;
    for (const key of INTERIOR_SET) {
      const [x, y] = key.split(",").map(Number);
      const p = frameCell(site.origin, site.orient, x, y);
      const plane = site.orient === "z" ? f.x === p.x : f.z === p.z;
      if (plane && f.x === p.x && f.z === p.z && (f.y === p.y || f.y + 1 === p.y)) return true;
    }
    return false;
  };
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (insideDoor()) {
      const f = me();
      const sideways = site.orient === "z" ? { x: (f?.x ?? site.origin.x) >= site.origin.x ? 3 : -2, z: 0 } : { x: 0, z: (f?.z ?? site.origin.z) >= site.origin.z ? 3 : -2 };
      await runAction(bot, ctx, {
        type: "goto",
        x: site.origin.x + (site.orient === "z" ? sideways.x : 1.5),
        y: site.origin.y,
        z: site.origin.z + (site.orient === "x" ? sideways.z : 1.5),
        range: 1,
        timeoutMs: 7000,
      });
    }
    const rim = FRAME.rim.map(([x, y]) => frameCell(site.origin, site.orient, x, y)).find((p) => normalizeName(blockAt(bot, p.x, p.y, p.z)?.name) === "obsidian");
    if (!rim) return null;
    await runAction(bot, ctx, { type: "use_block", block: "obsidian", item: lighter, x: rim.x, y: rim.y, z: rim.z, face: "top" });
    await sleep(500);
    const lit = findPortalBlock(bot, 24);
    if (lit) return lit;
  }
  return null;
}
async function buildObsidianPortal(bot, ctx, preferred = null) {
  if (!lighterName(bot)) return null;
  const sites = preferred ? [preferred] : newPortalSites(bot);
  const scaffold = portalScaffoldName(inventoryItems(bot), bot?.registry?.blocksByName || ctx.mcData?.blocksByName || {});
  for (const site of sites) {
    if (!site?.viable) continue;
    const neededObsidian = Math.max(0, 10 - site.ringHave);
    if (exactCount(bot, "obsidian") < neededObsidian) continue;
    if (!(await digFrameBlockers(bot, ctx, site))) continue;
    for (const gap of site.floorGaps) {
      if (!scaffold) break;
      await placeFrameBlock(bot, ctx, scaffold, gap, "top");
    }
    let ringDone = 0;
    for (const [x, y, face, kind] of FRAME.cells) {
      const key = `${x},${y}`;
      const isRing = RING_SET.has(key);
      const p = frameCell(site.origin, site.orient, x, y);
      const before = blockAt(bot, p.x, p.y, p.z);
      if (isRing && normalizeName(before?.name) === "obsidian") {
        ringDone += 1;
        continue;
      }
      if (!isRing && before?.boundingBox === "block") continue;
      let item = isRing ? "obsidian" : scaffold;
      if (!isRing && !item) {
        if (exactCount(bot, "obsidian") < 14) continue;
        item = "obsidian";
      }
      if (!item) continue;
      await placeFrameBlock(bot, ctx, item, p, faceFor(face, site.orient));
      if (isRing && normalizeName(blockAt(bot, p.x, p.y, p.z)?.name) === "obsidian") ringDone += 1;
    }
    if (ringDone < 10) continue;
    const lit = await lightFrame(bot, ctx, site);
    if (lit) return lit;
  }
  return null;
}
async function ensureLighter(bot, ctx) {
  if (lighterName(bot)) return { ready: true };
  if (exactCount(bot, "flint") >= 1 && exactCount(bot, "iron_ingot") >= 1 && ctx.mcData?.itemsByName?.flint_and_steel) {
    const crafted = await runAction(bot, ctx, { type: "craft", item: "flint_and_steel", count: 1 });
    if (crafted?.ok) return { ready: true, result: acted("crafted flint_and_steel for the portal", { reason: "craft-flint-and-steel" }) };
  }
  return { ready: false, missing: "flint_and_steel" };
}
function findWaterSource(bot, maxDistance = 24) {
  try { return posOf((bot?.findBlocks?.({ matching: (b) => b && isWaterSource(b), maxDistance, count: 4 }) || [])[0]); } catch { return null; }
}
async function prepareCastKit(bot, ctx) {
  const light = await ensureLighter(bot, ctx);
  if (light.result) return { ready: false, result: light.result };
  const missing = [];
  if (!light.ready) missing.push(light.missing);
  const cobble = countAny(bot, COBBLE_RE);
  if (cobble < 24) {
    const state = ctx.state || {};
    const now = Date.now();
    if (now >= (state._portalCobbleRetryAt || 0)) {
      state._portalCobbleRetryAt = now + 20000;
      await runAction(bot, ctx, { type: "collect", block: "stone", count: Math.min(32, 24 - cobble + 4), maxDistance: 24, timeoutMs: 26000 });
      return { ready: false, result: acted(`gathering cobblestone for the portal mold ${cobble}/24`, { reason: "collect-cobblestone" }) };
    }
    missing.push("cobblestone");
  }
  if (exactCount(bot, "water_bucket") < 1) {
    if (exactCount(bot, "bucket") < 1 && exactCount(bot, "iron_ingot") >= 3 && ctx.mcData?.itemsByName?.bucket) {
      const crafted = await runAction(bot, ctx, { type: "craft", item: "bucket", count: 1 });
      if (crafted?.ok) return { ready: false, result: acted("crafted a bucket for portal casting", { reason: "craft-bucket" }) };
    }
    if (exactCount(bot, "bucket") >= 1) {
      const source = findWaterSource(bot, 24);
      if (source) {
        const filled = await runAction(bot, ctx, { type: "use_block", block: "water", item: "bucket", x: source.x, y: source.y, z: source.z, maxDistance: 24 });
        if (filled?.ok || exactCount(bot, "water_bucket") > 0) return { ready: false, result: acted("filled water_bucket for portal casting", { reason: "fill-water-bucket" }) };
      }
      if (!moldBlockedUnderground(bot)) {
        const filled = await fillWaterBucket(bot, ctx.mcData, ctx.state, ctx.log).catch(() => false);
        if (filled || exactCount(bot, "water_bucket") > 0) return { ready: false, result: acted("filled water_bucket for portal casting", { reason: "fill-water-bucket" }) };
      }
    }
    if (exactCount(bot, "water_bucket") < 1) missing.push("water_bucket");
  }
  return { ready: missing.length === 0, missing };
}
function lavaPoolNear(bot, state, maxDistance = 48) {
  let hits = [];
  try {
    hits = bot?.findBlocks?.({ matching: (b) => b && isLavaSource(b), maxDistance, count: 64 }) || [];
  } catch {
    hits = [];
  }
  const positions = hits.map(posOf).filter(Boolean);
  const bans = state?._portalPoolBans && typeof state._portalPoolBans === "object" ? state._portalPoolBans : {};
  const now = Date.now();
  let best = null;
  for (const p of positions) {
    const key = `${Math.round(p.x / 8)},${Math.round(p.z / 8)}`;
    if ((bans[key] || 0) > now) continue;
    const count = positions.filter((q) => dist(p, q) <= 6).length;
    if (!best || count > best.count) best = { pos: p, count, key };
  }
  return best && best.count >= 10 ? best : null;
}
function footingSafe(bot) {
  const me = posOf(bot?.entity?.position);
  if (!me) return false;
  const feet = blockAt(bot, me.x, me.y, me.z);
  const head = blockAt(bot, me.x, me.y + 1, me.z);
  const below = blockAt(bot, me.x, me.y - 1, me.z);
  return !HOT_RE.test(normalizeName(feet?.name)) && !HOT_RE.test(normalizeName(head?.name)) && below?.boundingBox === "block" && !HOT_RE.test(normalizeName(below.name));
}
function banPool(state, pool, ms = 60000) {
  if (!state || !pool?.key) return;
  state._portalPoolBans = state._portalPoolBans && typeof state._portalPoolBans === "object" ? state._portalPoolBans : {};
  state._portalPoolBans[pool.key] = Date.now() + ms;
}
function holdNightWork(ctx) {
  if (ctx?.state && typeof ctx.state === "object") ctx.state._portalNightWorkUntil = Date.now() + NIGHT_WORK_MS;
}
function clearNightWork(ctx) {
  if (ctx?.state && typeof ctx.state === "object") ctx.state._portalNightWorkUntil = 0;
}
function skyExit(bot, feet) {
  const above = blockAt(bot, feet.x, feet.y + 2, feet.z);
  if (Number(above?.skyLight) >= 15) return true;
  if (feet.y < 62) return false;
  for (let dy = 2; dy <= 5; dy += 1) {
    if (!open(blockAt(bot, feet.x, feet.y + dy, feet.z))) return false;
  }
  return true;
}
// Lava-cast surfacing used to call the 35s stairwayUp once per planner beat and
// gain 2-4 blocks: five beats burned 200s and the night still caught the bot
// underground. This is a bounded 1x2 staircase instead: one batch of ASCENT_BATCH
// steps, a hard ASCENT_BUDGET_MS wall, a short pathfinder budget per step, 90deg
// turns on fluid/gravel/blocked faces and cobble supports over voids.
async function ascendToSurface(bot, ctx, maxSteps = ASCENT_BATCH) {
  const t0 = Date.now();
  const start = posOf(bot?.entity?.position);
  if (!start) return { ok: false, message: "no position" };
  const scaffold = portalScaffoldName(inventoryItems(bot), bot?.registry?.blocksByName || ctx.mcData?.blocksByName || {});
  const guard = () => ctx.control?.assertOwner?.(ctx.token);
  const within = () => Date.now() - t0 <= ASCENT_BUDGET_MS;
  let dir = Math.max(0, Number(ctx.state?._portalAscentDir) || 0);
  let rise = 0;
  let last = "stair blocked";
  for (let step = 0; step < maxSteps && within(); step += 1) {
    guard();
    const feet = posOf(bot?.entity?.position);
    if (!feet) return { ok: false, rise, message: "no position" };
    if (skyExit(bot, feet)) {
      if (ctx.state) ctx.state._portalAscentDir = dir % 4;
      return { ok: true, rise, message: `surface y=${Math.floor(feet.y)}` };
    }
    const bx = Math.floor(feet.x);
    const bz = Math.floor(feet.z);
    let moved = false;
    for (let turn = 0; turn < 4 && !moved && within(); turn += 1) {
      const [dx, dz] = ASCENT_DIRS[dir % 4];
      const cell = (dy) => blockAt(bot, bx + dx, feet.y + dy, bz + dz);
      const foot = cell(1);
      const head = cell(2);
      const above = cell(3);
      const floor = cell(0);
      const under = cell(-1);
      const badCell = [above, floor, foot, head].some((b) => {
        const name = normalizeName(b?.name);
        return ASCENT_HAZARD_RE.test(name) || UNBREAKABLE_RE.test(name) || name === "obsidian";
      });
      const turnAway = () => { dir += 1; };
      if (badCell) { turnAway(); continue; }
      let opened = true;
      for (const target of [head, foot]) {
        if (!within()) { opened = false; break; }
        guard();
        if (open(target)) continue;
        const dug = await runAction(bot, ctx, { type: "dig", x: target.position.x, y: target.position.y, z: target.position.z, timeoutMs: ASCENT_DIG_MS });
        if (!dug?.ok && !open(blockAt(bot, target.position.x, target.position.y, target.position.z))) { opened = false; break; }
      }
      if (!opened) { turnAway(); continue; }
      if (open(floor)) {
        const item = scaffold || (countAny(bot, COBBLE_RE) > 0 ? "cobblestone" : null);
        if (!item || open(under) || FLUID_RE.test(normalizeName(under?.name))) { turnAway(); continue; }
        if (!within()) break;
        guard();
        const placed = await runAction(bot, ctx, { type: "place", item, x: bx + dx, y: feet.y, z: bz + dz, face: "top" });
        if (!placed?.ok && open(blockAt(bot, bx + dx, feet.y, bz + dz))) { turnAway(); continue; }
      }
      if (!within()) break;
      guard();
      const walked = await runAction(bot, ctx, {
        type: "goto", x: bx + dx + 0.5, y: feet.y + 1, z: bz + dz + 0.5, range: 0.75, timeoutMs: ASCENT_MOVE_MS,
      });
      const after = posOf(bot?.entity?.position);
      if (after && after.y >= feet.y + 0.8) rise += 1;
      else { last = walked?.message || "stair move failed"; turnAway(); continue; }
      moved = true;
    }
    if (!moved) break;
  }
  if (ctx.state) ctx.state._portalAscentDir = dir % 4;
  const y = Math.floor(posOf(bot?.entity?.position)?.y ?? start.y);
  return { ok: rise > 0, rise, message: rise > 0 ? `climbed ${rise}m to y=${y}` : last };
}
function plankSource(bot) {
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
async function ensureNetherCraftingTable(bot, ctx) {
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
async function enterAfterLight(bot, ctx, lit, reason) {
  const p = posOf(lit);
  if (p) {
    try {
      siteRecord(bot, ctx.state, "portal", p, { dim: "overworld" });
    } catch {
      /* memory is best-effort */
    }
  }
  const tableNote = await ensureNetherCraftingTable(bot, ctx);
  const entered = await enterLitPortal(bot, ctx);
  if (entered.ok) {
    clearNightWork(ctx);
    return done(`entered the_nether${tableNote ? `; ${tableNote}` : ""}`, { phase: "portal", milestone: "PORTAL", reason });
  }
  return acted(`portal lit; entry pending: ${entered.message || "still overworld"}`, { phase: "portal", reason });
}
async function tryLavaCast(bot, ctx, pool) {
  const prep = await prepareCastKit(bot, ctx);
  if (prep.result) return prep.result;
  if (!prep.ready) return blocked(`portal casting kit missing: ${prep.missing.join("+")}`, { reason: "cast-kit-missing" });
  if (!footingSafe(bot)) return waiting("moving off unsafe footing before lava casting", { reason: "cast-unsafe-footing" });
  const me = posOf(bot?.entity?.position);
  if (dist(me, pool.pos) > 28) {
    await runAction(bot, ctx, { type: "goto", x: pool.pos.x, y: pool.pos.y, z: pool.pos.z, range: 8, timeoutMs: 24000 });
    return acted(`approaching lava pool ${Math.round(pool.pos.x)},${Math.round(pool.pos.y)},${Math.round(pool.pos.z)} (${pool.count} sources)`, { reason: "seek-lava-pool" });
  }
  if (moldBlockedUnderground(bot)) {
    // Casting needs a 24m pool and the mold's own site init declines this tick
    // below y=50. Re-probe inside the 32m casting radius before spending a
    // climb on a pool the frame can no longer scoop.
    const near = lavaPoolNear(bot, ctx.state, 32);
    const approachKey = near ? `${Math.round(near.pos.x)},${Math.round(near.pos.z)}` : null;
    if (near && dist(me, near.pos) > 24 && ctx.state?._portalPoolApproachKey !== approachKey) {
      if (ctx.state) ctx.state._portalPoolApproachKey = approachKey;
      await runAction(bot, ctx, { type: "goto", x: near.pos.x, y: near.pos.y, z: near.pos.z, range: 6, timeoutMs: 12000 });
      return acted(`holding the ${near.count}-source pool inside casting range`, { reason: "seek-lava-pool" });
    }
    holdNightWork(ctx);
    const up = await ascendToSurface(bot, ctx, ASCENT_BATCH);
    const after = Math.floor(posOf(bot?.entity?.position)?.y ?? me.y);
    return acted(`surfacing for lava cast y=${Math.floor(me.y)}->${after}: ${up.message}`, { reason: "surface-for-lava-cast" });
  }
  holdNightWork(ctx);
  const cast = await (ctx.castPortalLavaMold || progressionCastPortalLavaMold)(bot, ctx.mcData, ctx.state, ctx.log).catch((err) => ({ ok: false, message: err?.message || String(err) }));
  if (!cast) {
    banPool(ctx.state, pool);
    return null;
  }
  const lit = cast.lit || cast.portal || (normalizeName(cast.name) === "nether_portal" ? cast : null);
  if (lit) return await enterAfterLight(bot, ctx, lit, "cast-lava-portal");
  return acted(`lava portal cast: ${cast.message || "working"}`, { phase: "portal", reason: "cast-lava-portal" });
}
function portalCourse(state, me) {
  state._portalLavaCourse = state._portalLavaCourse && typeof state._portalLavaCourse === "object" ? state._portalLavaCourse : { anchor: null, ring: 0, slot: 0, visited: Object.create(null) };
  const course = state._portalLavaCourse;
  course.visited = course.visited && typeof course.visited === "object" ? course.visited : Object.create(null);
  if (!course.anchor || dist(course.anchor, me) > 180) course.anchor = { x: Math.round(me.x), y: Math.round(me.y), z: Math.round(me.z) };
  return course;
}
function nextScoutTarget(bot, state) {
  const me = posOf(bot?.entity?.position);
  if (!me) return null;
  const course = portalCourse(state, me);
  for (let tries = 0; tries < 32; tries += 1) {
    const radius = 24 + (course.ring % 4) * 16;
    const angle = (course.slot % 8) * (Math.PI / 4) + (course.ring % 2) * (Math.PI / 8);
    const target = {
      x: Math.round(course.anchor.x + Math.cos(angle) * radius),
      y: Math.round(me.y),
      z: Math.round(course.anchor.z + Math.sin(angle) * radius),
      slot: course.slot,
      ring: course.ring,
    };
    course.slot += 1;
    if (course.slot % 8 === 0) course.ring += 1;
    const key = `${Math.floor(target.x / 16)},${Math.floor(target.z / 16)}`;
    if (course.visited[key]) continue;
    course.visited[key] = Date.now();
    return target;
  }
  course.anchor = { x: Math.round(me.x), y: Math.round(me.y), z: Math.round(me.z) };
  course.visited = Object.create(null);
  course.ring = 0;
  course.slot = 1;
  return { x: Math.round(me.x + 24), y: Math.round(me.y), z: Math.round(me.z), slot: 0, ring: 0 };
}
async function seekLavaStep(bot, ctx) {
  const state = ctx.state || {};
  const me = posOf(bot?.entity?.position);
  if (!me) return blocked("no position for lava scouting", { reason: "no-position" });
  if (moldBlockedUnderground(bot)) {
    holdNightWork(ctx);
    const before = Math.floor(me.y);
    const up = await ascendToSurface(bot, ctx, ASCENT_BATCH);
    const after = Math.floor(posOf(bot?.entity?.position)?.y ?? before);
    return acted(`surfacing for lava reconnaissance y=${before}->${after}: ${up.message}`, { reason: "surface-for-lava-cast" });
  }
  const target = nextScoutTarget(bot, state);
  const result = await runAction(bot, ctx, { type: "goto", x: target.x, y: target.y, z: target.z, range: 4, timeoutMs: 22000 });
  const suffix = result?.ok ? "" : ` route=${result?.message || "no route"}`;
  return acted(`seeking lava pool bearing=${target.slot} ring=${target.ring} target=${target.x},${target.z}${suffix}`, { reason: "seek-lava-pool" });
}
/** Direct overworld Nether-entry stage: reuse, relight/build, or lava-cast a portal. */
export function createOverworldPortalStage(deps = {}) {
  const castPortal = deps.castPortalLavaMold || progressionCastPortalLavaMold;
  return defineStage({
    id: "overworld.portal",
    goals: ["enter_nether"],
    canRun(ctx) {
      if (isNetherDimension(ctx?.snapshot?.dimension)) return false;
      if (!normalizeName(ctx?.snapshot?.dimension).includes("overworld")) return false;
      return equipmentDeficits(ctx?.snapshot).coreReady === true;
    },
    estimate(snapshot) {
      if (isNetherDimension(snapshot?.dimension)) return { deficit: 0, cost: 1, utility: 0, goal: "done" };
      if (!equipmentDeficits(snapshot).coreReady) return { deficit: 0, cost: 1, utility: 0, goal: "enter_nether" };
      return { deficit: 6, cost: 60, utility: 0.1, goal: "enter_nether" };
    },
    isDone(ctx) {
      return isNetherDimension(ctx?.snapshot?.dimension);
    },
    async step(bot, ctx) {
      if (isNetherDimension(bot)) return done("already in the_nether", { phase: "nether", milestone: "PORTAL" });
      const stepCtx = { ...ctx, castPortalLavaMold: castPortal };
      const litAlready = findPortalBlock(bot, 48);
      if (litAlready) {
        const tableNote = await ensureNetherCraftingTable(bot, stepCtx);
        const entered = await enterLitPortal(bot, stepCtx);
        if (entered.ok) clearNightWork(stepCtx);
        return entered.ok
          ? done(`entered the_nether${tableNote ? `; ${tableNote}` : ""}`, { phase: "portal", milestone: "PORTAL", reason: "enter-nether-portal" })
          : acted(`entering lit portal: ${entered.message || "still overworld"}`, { phase: "portal", reason: "enter-nether-portal" });
      }
      const frame = scanObsidianFrame(bot, 24);
      const obsidian = exactCount(bot, "obsidian");
      if (frame && (frame.complete || obsidian >= frame.missing)) {
        const light = await ensureLighter(bot, stepCtx);
        if (light.result) return light.result;
        if (!light.ready) return blocked("standing portal frame needs flint_and_steel", { reason: "lighter-missing" });
        const lit = await buildObsidianPortal(bot, stepCtx, frame);
        if (lit) return await enterAfterLight(bot, stepCtx, lit, "light-portal");
        return acted(`standing portal frame resisted completion ${frame.ringHave}/10`, { phase: "portal", reason: "light-portal" });
      }
      if (obsidian >= 10) {
        const light = await ensureLighter(bot, stepCtx);
        if (light.result) return light.result;
        if (!light.ready) return blocked("obsidian portal build needs flint_and_steel", { reason: "lighter-missing" });
        const lit = await buildObsidianPortal(bot, stepCtx);
        if (lit) return await enterAfterLight(bot, stepCtx, lit, "build-obsidian-portal");
        return acted("obsidian portal site blocked; rotating build site", { phase: "portal", reason: "build-obsidian-portal" });
      }
      const pool = lavaPoolNear(bot, ctx.state, 48);
      if (pool) {
        const casted = await tryLavaCast(bot, stepCtx, pool);
        if (casted) return casted;
      }
      const prep = await prepareCastKit(bot, stepCtx);
      if (prep.result) return prep.result;
      return await seekLavaStep(bot, stepCtx);
    },
  });
}
export class OverworldPortalStage {
  constructor(deps = {}) {
    return createOverworldPortalStage(deps);
  }
}
