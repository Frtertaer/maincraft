/**
 * Find a fortress with the eyes and a blaze spawner in it. Start: in the Nether with a pickaxe and blocks.
 * Result: c.memory.spawner, a spawner block that the bot has seen among nether bricks.
 */
import vec3 from "vec3";
import { Fail } from "../core/errors.js";
import { goal } from "../core/nav.js";
import { install, leg, peek, picks, window } from "../nether/roam.js";
import { rodsLike, RODS } from "./rods.js";
const { Vec3 } = vec3;

const BRICK = ["nether_bricks", "nether_brick_fence", "nether_brick_stairs"];
const STEP = 208; // the bot sees about 80 blocks to each side of its way, a fortress is wider than that

export default {
  name: "fortress",
  budget: 48000,
  attempts: 12,
  done: (c) => !!c.memory.spawner || rodsLike(c) >= RODS || !!c.memory.eyesPlaced,
  ready: (c) => (c.dimension !== "nether" ? "not_in_nether" : !c.inv.has(/_pickaxe$/) ? "no_pickaxe" : true),

  async run(c) {
    install(c);
    const m = c.memory;
    const here = c.nav.feet();
    if (!m.netherHome) c.remember({ netherHome: { x: here.x, y: here.y, z: here.z } });
    await picks(c);
    look(c);
    if (spawner(c)) return true;
    const bricks = c.sight.known(BRICK, { limit: 4000, filter: (p) => !(m.emptyForts ?? []).some((f) => Math.hypot(f.x - p.x, f.z - p.z) < 130) });
    if (bricks.length >= 6) return inspect(c, bricks);
    return explore(c);
  },
};

/** A wide look around: the common scan sees 64 blocks and runs once a second. */
function look(c) { c.sight.scan({ range: 96, rays: 400 }); }

function spawner(c) {
  const list = c.sight.known("spawner").filter((p) => bricksAround(c, p) >= 12 && !(c.memory.badSpawners ?? []).some((b) => b.x === p.x && b.y === p.y && b.z === p.z));
  if (!list.length) return false;
  // two spawners side by side feed on each other's blazes: take a lonely one if there is a choice
  const near = (p) => list.some((q) => q !== p && Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z) < 16);
  const best = list.find((p) => !near(p)) ?? list[0];
  c.remember({ spawner: { x: best.x, y: best.y, z: best.z } });
  c.journal.log("fortress", { what: "spawner", at: [best.x, best.y, best.z], from: c.where() });
  return true;
}
function bricksAround(c, p) {
  const C = c.cells.refresh();
  let n = 0;
  for (let dx = -4; dx <= 4; dx++) for (let dz = -4; dz <= 4; dz++) for (let dy = -1; dy <= 1; dy++) if (/^nether_brick/.test(C.name(p.x + dx, p.y + dy, p.z + dz))) n++;
  return n;
}

/** Walk along the fortress: always to the seen bricks that are farthest from every place already looked from. */
async function inspect(c, bricks) {
  const m = c.memory;
  if (!m.fort) { c.remember({ fort: { x: bricks[0].x, z: bricks[0].z, from: [] } }); c.journal.log("fortress", { what: "seen", at: [bricks[0].x, bricks[0].y, bricks[0].z], from: c.where() }); }
  const from = m.fort.from;
  const me = c.nav.feet();
  from.push({ x: me.x, y: me.y, z: me.z });
  c.remember({ fort: m.fort });
  const fresh = (p) => Math.min(...from.map((q) => Math.hypot(p.x - q.x, (p.y - q.y) * 1.5, p.z - q.z)));
  let best = null;
  for (const p of bricks) {
    const f = fresh(p);
    if (f < 18) continue;
    const s = f - Math.hypot(p.x - me.x, p.z - me.z) * 0.6;
    if (!best || s > best.s) best = { p, s };
  }
  if (!best) {
    // nothing new in sight: go round the seen part, near ring first
    const mx = bricks.reduce((q, b) => q + b.x, 0) / bricks.length, mz = bricks.reduce((q, b) => q + b.z, 0) / bricks.length;
    const ring = [];
    for (const r of [34, 68]) for (let k = 0; k < 8; k++) ring.push({ x: Math.round(mx + r * Math.cos((k * Math.PI) / 4)), y: bricks[0].y, z: Math.round(mz + r * Math.sin((k * Math.PI) / 4)), r });
    const next = ring.filter((p) => from.every((q) => Math.hypot(p.x - q.x, p.z - q.z) > 18)).sort((a, b) => a.r - b.r || Math.hypot(a.x - me.x, a.z - me.z) - Math.hypot(b.x - me.x, b.z - me.z))[0];
    if (next) best = { p: next };
  }
  if (!best || from.length > 45) {
    c.journal.log("fortress", { what: "empty", looks: from.length });
    c.remember({ emptyForts: [...(m.emptyForts ?? []), { x: m.fort.x, z: m.fort.z }], fort: null });
    return true;
  }
  const { p } = best;
  const t0 = c.ticks;
  let lastLook = 0;
  const found = () => { if (c.ticks - lastLook >= 15) { lastLook = c.ticks; look(c); } return c.sight.known("spawner").some((q) => bricksAround(c, q) >= 12); };
  // beside the bricks, a little lower or level, never on the floors
  const ok = await leg(c, goal.near(new Vec3(p.x, p.y, p.z), 9), { timeout: 1500, until: found });
  look(c);
  if (!found()) await peek(c, () => { lastLook = -99; return found(); });
  if (!ok && c.ticks - t0 < 40) from.push({ x: p.x, y: p.y, z: p.z }); // cannot get there: do not ask again
  return true;
}

/** No bricks in sight: go round the place of arrival in a widening square. */
async function explore(c) {
  const m = c.memory;
  const legs = m.legs ?? 0;
  if (legs > 60) throw new Fail("no_fortress");
  const w = corner(legs);
  const to = { x: m.netherHome.x + w.x * STEP, z: m.netherHome.z + w.z * STEP };
  const me = c.nav.feet();
  let last = 0;
  const seen = () => { if (c.ticks - last >= 20) { last = c.ticks; look(c); } return c.sight.known(BRICK, { limit: 12, filter: (p) => !(m.emptyForts ?? []).some((f) => Math.hypot(f.x - p.x, f.z - p.z) < 130) }).length >= 6; };
  // out of the tunnel a window every 20 blocks or so, wherever there is something to look at
  const lookout = () => {
    const p = c.nav.feet();
    if (Math.hypot(p.x - (c.looked?.x ?? 1e9), p.z - (c.looked?.z ?? 1e9)) < 18 || !c.bot.entity.onGround) return false;
    return !!window(c, { rock: 3, min: 20 });
  };
  const ok = await leg(c, goal.xz(to, 24), { timeout: 1800, until: () => seen() || lookout() });
  const now = c.nav.feet();
  if (!seen() && lookout()) {
    await peek(c, () => { last = -99; return seen(); }, window(c, { rock: 3, min: 20 }));
    c.looked = { x: now.x, z: now.z };
    if (Math.hypot(now.x - to.x, now.z - to.z) > 26) return true;
  }
  c.legTicks = (c.legTicks ?? 0) + (Math.hypot(now.x - me.x, now.z - me.z) < 24 ? 1 : 0);
  if (seen() || Math.hypot(now.x - to.x, now.z - to.z) <= 26 || c.legTicks >= 4) {
    if (!seen()) c.remember({ legs: legs + 1 });
    c.legTicks = 0;
  }
  if (!ok) c.journal.log("fortress", { what: "leg", n: legs, to: [to.x, to.z], left: Math.round(Math.hypot(now.x - to.x, now.z - to.z)) });
  return true;
}
/** n-th corner of a square spiral around zero. */
export function corner(n) {
  let x = 0, z = 0, dx = 1, dz = 0, run = 1, done = 0, turns = 0;
  for (let i = 0; i <= n; i++) {
    x += dx; z += dz;
    if (++done === run) { done = 0; [dx, dz] = [-dz, dx]; if (++turns % 2 === 0) run++; }
  }
  return { x, z };
}
