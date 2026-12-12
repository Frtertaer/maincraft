// Pure helpers for the bounded portal ascent. The staircase refuses a 1x2 step
// when the destination column is capped by water/lava or a falling block; those
// refusals are safe, but without a plan B the bot spins forever on the same
// cell. These helpers only read the world: the stage decides which recovery
// (horizontal escape, gravel dig, pillar-up) to run and keeps the action budget.
export const ASCENT_DIRS = [[1, 0], [0, 1], [-1, 0], [0, -1]];

const ASCENT_FALLING_RE = /^(gravel|sand|red_sand|suspicious_sand|suspicious_gravel)$/;
const ASCENT_HARD_RE = /^(lava|flowing_lava|water|flowing_water|bubble_column|fire|soul_fire|magma_block|bedrock|barrier|command_block|chain_command_block|repeating_command_block|structure_block|structure_void|jigsaw|end_portal|end_portal_frame|spawner|trial_spawner|vault|chest|trapped_chest|ender_chest|obsidian)$/;
const ASCENT_FLUID_RE = /^(lava|flowing_lava|water|flowing_water|bubble_column)$/;
const ASCENT_PICK_MAX_USES = { wooden_pickaxe: 59, golden_pickaxe: 32, stone_pickaxe: 131, iron_pickaxe: 250, diamond_pickaxe: 1561, netherite_pickaxe: 2031 };
const ASCENT_PICK_RE = /^(wooden|golden|stone|iron|diamond|netherite)_pickaxe$/;
// Blocks a bare fist can clear inside a 4s ascent dig budget. Stone and the
// deepslate family are deliberately absent: the y=49 dead-end spent the whole
// batch on 4s bare-handed stone digs and reported "pillar-up refused" forever.
const ASCENT_HAND_DIG_RE = /^(dirt|coarse_dirt|rooted_dirt|podzol|mycelium|grass_block|sand|red_sand|gravel|clay|soul_sand|soul_soil|snow|snow_block|moss_block|mud|farmland|dirt_path|short_grass|tall_grass|fern|large_fern|dead_bush|oak_leaves|spruce_leaves|birch_leaves|jungle_leaves|acacia_leaves|dark_oak_leaves|mangrove_leaves|cherry_leaves|azalea_leaves|flowering_azalea_leaves|water|flowing_water|bubble_column|kelp|kelp_plant|seagrass|tall_seagrass)$/;

export function ascentClass(name) {
  const n = String(name || "").replace(/^minecraft:/, "");
  if (ASCENT_HARD_RE.test(n)) return "hard";
  if (ASCENT_FALLING_RE.test(n)) return "falling";
  return "plain";
}

export function isAscentFluid(name) {
  return ASCENT_FLUID_RE.test(String(name || "").replace(/^minecraft:/, ""));
}

export function ascentHandDiggable(name) {
  return ASCENT_HAND_DIG_RE.test(String(name || "").replace(/^minecraft:/, ""));
}

// True when a cell is plain solid rock that a 4s bare-hand dig cannot clear.
// Water/gravel keep their own hard/falling branches and return false here.
export function ascentDigNeedsPick(name) {
  const n = String(name || "").replace(/^minecraft:/, "");
  if (!n || /^(air|cave_air|void_air)$/.test(n)) return false;
  if (ascentClass(n) !== "plain") return false;
  return !ASCENT_HAND_DIG_RE.test(n);
}

export function ascentPickUses(items) {
  let best = 0;
  for (const item of Array.isArray(items) ? items : []) {
    const name = String(item?.name || "").replace(/^minecraft:/, "");
    if (!ASCENT_PICK_RE.test(name)) continue;
    const max = Number(item?.maxDurability) || ASCENT_PICK_MAX_USES[name] || 131;
    let remaining = max;
    if (item?.durabilityUsed != null) remaining = Math.max(0, max - Number(item.durabilityUsed));
    else if (item?.durability != null) remaining = Number(item.durability);
    if (Number.isFinite(remaining) && remaining > best) best = remaining;
  }
  return best;
}

// A water cell is a legal pillar cap only while the same column reaches open
// sky without another solid layer. At @135,49,109 the cap is a 1-deep sheet
// (stone y51..58, dirt y59..61, water y62, air y63+); a real lake 10+ deep
// still has no stone ceiling, so up to maxWater cells are allowed to swim.
export function waterColumnOpenToSky(read, x, y, z, maxWater = 14) {
  let water = 0;
  for (let k = 0; k <= maxWater; k += 1) {
    const block = read(Math.floor(x), Math.floor(y) + k, Math.floor(z));
    const name = block.name;
    if (isAscentFluid(name)) {
      if (/lava/.test(name)) return false;
      water += 1;
      continue;
    }
    if (water < 1) return false;
    if (!/^(air|cave_air|void_air)$/.test(name)) return false;
    const sky = Number(block.block?.skyLight);
    return !Number.isFinite(sky) || sky >= 15;
  }
  return false;
}

// Soft blocks (dirt/sand/gravel) followed by a sky-open water sheet are a
// hand-diggable ascent route. Returns the soft cells to clear and the water
// depth, or null when stone would be needed.
export function waterRouteAbove(read, start, maxHeight = 16, maxWater = 14) {
  const x = Math.floor(start.x);
  const y = Math.floor(start.y);
  const z = Math.floor(start.z);
  const soft = [];
  let water = 0;
  for (let k = 1; k <= maxHeight; k += 1) {
    const block = read(x, y + k, z);
    const name = block.name;
    if (isAscentFluid(name)) {
      if (/lava/.test(name)) return null;
      water += 1;
      if (water > maxWater) return null;
      continue;
    }
    if (/^(air|cave_air|void_air)$/.test(name)) {
      if (water > 0) {
        const sky = Number(block.block?.skyLight);
        if (!Number.isFinite(sky) || sky >= 15) return { water, soft, top: { x, y: y + k, z } };
      }
      continue;
    }
    if (ascentHandDiggable(name)) {
      soft.push({ x, y: y + k, z, name });
      if (soft.length > 8) return null;
      continue;
    }
    return null;
  }
  return null;
}

// A stair/tunnel face can be dry itself while the block behind its side wall
// is an aquifer. `skip` excludes the column the bot already occupies so its
// own wet feet cannot veto the only way out.
export function ascentLateralFluid(read, x, y, z, skip = null) {
  const bx = Math.floor(x);
  const by = Math.floor(y);
  const bz = Math.floor(z);
  const sx = skip && Number.isFinite(Number(skip.x)) ? Math.floor(skip.x) : null;
  const sz = skip && Number.isFinite(Number(skip.z)) ? Math.floor(skip.z) : null;
  for (const [dx, dz] of ASCENT_DIRS) {
    const nx = bx + dx;
    const nz = bz + dz;
    if (sx != null && sz != null && nx === sx && nz === sz) continue;
    if (isAscentFluid(read(nx, by, nz).name) || isAscentFluid(read(nx, by + 1, nz).name)) return true;
  }
  return false;
}

// A 1x2 horizontal tunnel is usable when every cell keeps a dry, solid floor,
// has no fluid in the body or in the block above the head, and the ceiling
// itself is neither fluid nor a falling block. An open ceiling (existing
// corridor/cave) is allowed. `read` returns { name, solid }. Without a pick,
// the run stops before any stone cell so the caller never spends its whole
// batch on 4s bare-hand digs.
export function scanEscapeRun(read, start, [dx, dz], maxLen = 8, opts = {}) {
  const x0 = Math.floor(start.x);
  const y = Math.floor(start.y);
  const z0 = Math.floor(start.z);
  const hasPick = opts.hasPick !== false;
  const cells = [];
  for (let i = 1; i <= maxLen; i += 1) {
    const x = x0 + dx * i;
    const z = z0 + dz * i;
    const foot = read(x, y, z);
    const head = read(x, y + 1, z);
    const ceiling = read(x, y + 2, z);
    const floor = read(x, y - 1, z);
    if (ascentClass(foot.name) === "hard" || ascentClass(head.name) === "hard") break;
    if (ascentClass(ceiling.name) === "hard" || ascentClass(ceiling.name) === "falling") break;
    if (ascentClass(floor.name) === "hard" || !floor.solid) break;
    if (!hasPick && (ascentDigNeedsPick(foot.name) || ascentDigNeedsPick(head.name))) break;
    // Do not tunnel alongside a hidden aquifer: the adjacent side wall may be
    // the only thing holding the water out of this 1x2 run.
    if (ascentLateralFluid(read, x, y, z, start)) break;
    cells.push({ x, y, z });
  }
  return cells;
}

function approachCost(read, start, x, z, y) {
  const sx = Math.floor(start.x);
  const sz = Math.floor(start.z);
  const dx = x - sx;
  const dz = z - sz;
  const steps = Math.max(Math.abs(dx), Math.abs(dz));
  let cost = 0;
  let prevX = sx;
  let prevZ = sz;
  for (let i = 1; i <= steps; i += 1) {
    const nx = sx + Math.round((dx * i) / steps);
    const nz = sz + Math.round((dz * i) / steps);
    if (nx === prevX && nz === prevZ) continue;
    prevX = nx;
    prevZ = nz;
    const foot = read(nx, y, nz);
    const head = read(nx, y + 1, nz);
    const floor = read(nx, y - 1, nz);
    if (!foot.name || !head.name || !floor.name) return null;
    if (isAscentFluid(foot.name) || isAscentFluid(head.name) || isAscentFluid(floor.name)) return null;
    if (!floor.solid) return null;
    if (foot.solid) cost += 1;
    if (head.solid) cost += 1;
  }
  return cost;
}

function surfaceColumnCandidate(read, start, x, y, z, opts) {
  const sx = Math.floor(start.x);
  const sz = Math.floor(start.z);
  const dist = Math.hypot(x - sx, z - sz);
  if (dist > opts.radius) return null;
  const foot = read(x, y, z);
  const head = read(x, y + 1, z);
  const floor = read(x, y - 1, z);
  if (!foot.name || !head.name || !floor.name) return null;
  if (!floor.solid || isAscentFluid(floor.name)) return null;
  if (isAscentFluid(foot.name) || isAscentFluid(head.name)) return null;
  if (ascentClass(foot.name) === "hard" || ascentClass(head.name) === "hard") return null;
  let hard = (foot.solid ? 1 : 0) + (head.solid ? 1 : 0);
  let height = 0;
  let sky = false;
  for (let dy = 2; dy <= opts.maxHeight; dy += 1) {
    const cell = read(x, y + dy, z);
    if (!cell.name) return null;
    if (isAscentFluid(cell.name)) return null;
    if (ascentClass(cell.name) === "falling") return null;
    if (ascentClass(cell.name) === "hard") return null;
    for (const [dx, dz] of ASCENT_DIRS) {
      const side = read(x + dx, y + dy, z + dz);
      if (!side.name) return null;
      if (isAscentFluid(side.name)) return null;
    }
    if (cell.solid) {
      hard += 1;
      if (hard > opts.maxHard) return null;
    } else {
      height = dy;
      const light = Number(cell.block?.skyLight);
      if (Number.isFinite(light) && light >= 15) {
        sky = true;
        break;
      }
    }
  }
  if (!sky) return null;
  const approach = approachCost(read, start, x, z, y);
  if (approach == null) return null;
  return { x, y, z, dist, hard, approach, height, cost: hard * 2 + approach * 3 + dist * 0.4 };
}

// Scan neighboring columns for a verified dry exit instead of digging blindly
// into the nearest ceiling: every head cell up to real sky must be loaded, free
// of fluid/falling/hard blocks, and must not hide water or lava behind a side
// wall; the base needs a solid dry floor and a dry approach line. The lowest
// dig/approach estimate wins.
export function surfaceColumnPlan(read, start, opts = {}) {
  if (!read || !start) return null;
  const radius = Math.max(1, Math.min(12, Number(opts.radius) || 8));
  const maxHeight = Math.max(12, Math.min(128, Number(opts.maxHeight) || 64));
  const maxHard = Math.max(1, Number(opts.maxHard) || 48);
  const sx = Math.floor(start.x);
  const sy = Math.floor(start.y);
  const sz = Math.floor(start.z);
  const settings = { radius, maxHeight, maxHard };
  let best = null;
  for (let dx = -radius; dx <= radius; dx += 1) {
    for (let dz = -radius; dz <= radius; dz += 1) {
      if (Math.hypot(dx, dz) > radius) continue;
      const column = surfaceColumnCandidate(read, start, sx + dx, sy, sz + dz, settings);
      if (!column) continue;
      if (!best || column.cost < best.cost || (column.cost === best.cost && column.dist < best.dist)) best = column;
    }
  }
  return best;
}

// Pillar-up opens the head cell of each lift. A lift is only safe when the
// cell directly above that head cell cannot pour lava or drop gravel into the
// new space. A water cap is allowed only while that water column reaches open
// sky within maxWater (the @135,49,109 lake shore is a 1-deep sheet at y=62).
// Without a pick, a plain stone ceiling stops the plan instead of timing out.
export function pillarPlan(read, start, height, opts = {}) {
  const x = Math.floor(start.x);
  const y = Math.floor(start.y);
  const z = Math.floor(start.z);
  const hasPick = opts.hasPick !== false;
  const allowWater = opts.allowWater === true;
  const maxWater = Number.isFinite(Number(opts.maxWater)) ? Number(opts.maxWater) : 14;
  let safe = 0;
  for (let k = 1; k <= height; k += 1) {
    const head = read(x, y + k + 1, z);
    const above = read(x, y + k + 2, z);
    if (isAscentFluid(head.name)) {
      if (!allowWater || !waterColumnOpenToSky(read, x, y + k + 1, z, maxWater)) break;
    } else if (ascentClass(head.name) === "hard" || ascentClass(head.name) === "falling") {
      break;
    }
    if (isAscentFluid(above.name)) {
      if (!allowWater || !waterColumnOpenToSky(read, x, y + k + 2, z, maxWater)) break;
    } else if (ascentClass(above.name) !== "plain") {
      break;
    }
    if (!hasPick && head.solid && ascentDigNeedsPick(head.name)) break;
    safe = k;
  }
  return safe;
}
