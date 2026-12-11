// Pure helpers for the bounded portal ascent. The staircase refuses a 1x2 step
// when the destination column is capped by water/lava or a falling block; those
// refusals are safe, but without a plan B the bot spins forever on the same
// cell. These helpers only read the world: the stage decides which recovery
// (horizontal escape, gravel dig, pillar-up) to run and keeps the action budget.
export const ASCENT_DIRS = [[1, 0], [0, 1], [-1, 0], [0, -1]];

const ASCENT_FALLING_RE = /^(gravel|sand|red_sand|suspicious_sand|suspicious_gravel)$/;
const ASCENT_HARD_RE = /^(lava|flowing_lava|water|flowing_water|bubble_column|fire|soul_fire|magma_block|bedrock|barrier|command_block|chain_command_block|repeating_command_block|structure_block|structure_void|jigsaw|end_portal|end_portal_frame|spawner|trial_spawner|vault|chest|trapped_chest|ender_chest|obsidian)$/;
const ASCENT_FLUID_RE = /^(lava|flowing_lava|water|flowing_water|bubble_column)$/;

export function ascentClass(name) {
  const n = String(name || "").replace(/^minecraft:/, "");
  if (ASCENT_HARD_RE.test(n)) return "hard";
  if (ASCENT_FALLING_RE.test(n)) return "falling";
  return "plain";
}

export function isAscentFluid(name) {
  return ASCENT_FLUID_RE.test(String(name || "").replace(/^minecraft:/, ""));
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
// corridor/cave) is allowed. `read` returns { name, solid }.
export function scanEscapeRun(read, start, [dx, dz], maxLen = 8) {
  const x0 = Math.floor(start.x);
  const y = Math.floor(start.y);
  const z0 = Math.floor(start.z);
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
    // Do not tunnel alongside a hidden aquifer: the adjacent side wall may be
    // the only thing holding the water out of this 1x2 run.
    if (ascentLateralFluid(read, x, y, z, start)) break;
    cells.push({ x, y, z });
  }
  return cells;
}

// Pillar-up opens the head cell of each lift. A lift is only safe when the
// cell directly above that head cell cannot pour water/lava or drop gravel
// into the new space, so the plan stops at the first fluid or falling cap.
export function pillarPlan(read, start, height) {
  const x = Math.floor(start.x);
  const y = Math.floor(start.y);
  const z = Math.floor(start.z);
  let safe = 0;
  for (let k = 1; k <= height; k += 1) {
    const head = read(x, y + k + 1, z);
    const above = read(x, y + k + 2, z);
    if (ascentClass(head.name) === "hard" || ascentClass(head.name) === "falling") break;
    if (ascentClass(above.name) !== "plain") break;
    safe = k;
  }
  return safe;
}
