/**
 * Ender pearls from endermen. In: the Nether, sword, 20+ blocks. Out: pearls and eyes for the whole frame.
 * Bartering is left out: since 1.16.2 a gold ingot is worth 0.06 pearl. A warped forest is full of endermen and of
 * nothing else, so the stage looks for one, builds a hut there and calls them one by one.
 * Fails: no_forest, no_site, nav_*.
 */
import vec3 from "vec3";
import { Fail } from "../core/errors.js";
import { goal } from "../core/nav.js";
import { Hut } from "../end/hut.js";
import { eyesNeeded, eyeStock } from "./eyes.js";
const { Vec3 } = vec3;

const FOREST = ["warped_nylium", "warped_stem"];
const STEP = 72;
export const pearls = (c) => c.inv.count("ender_pearl") + eyeStock(c);

export default {
  name: "pearls",
  budget: 48000,
  attempts: 10,
  done: (c) => pearls(c) >= eyesNeeded(c),
  ready: (c) => (c.dimension !== "nether" ? "not_nether" : !c.inv.weapon() ? "no_weapon" : c.inv.countBlocks() < 12 ? "no_blocks" : true),

  async run(c) {
    notePortal(c);
    const hut = (c.hut ??= new Hut(c));
    while (!this.done(c)) {
      const near = c.sight.known(FOREST, { radius: 40, limit: 1 })[0];
      if (!near && !hut.targets(40).length) await search(c);
      else await hunt(c, hut);
    }
  },
};

export function notePortal(c) {
  if (c.memory.netherPortal) return;
  const p = c.sight.look(["nether_portal"], { radius: 24 })[0];
  if (p) c.remember({ netherPortal: { x: p.x, y: p.y, z: p.z } });
}

/** Squares of 72 blocks, the nearest one not seen yet first. */
async function search(c) {
  const seen = (c.memory.netherSeen ??= {});
  const f = c.nav.feet();
  const known = c.sight.known(FOREST, { limit: 1 })[0];
  let to;
  if (known) to = { x: known.x, z: known.z };
  else {
    const home = c.memory.netherPortal ?? (c.netherHome ??= { x: f.x, z: f.z }); // the squares must not move with the bot
    let best = null;
    const gx = Math.round((f.x - home.x) / STEP), gz = Math.round((f.z - home.z) / STEP);
    seen[`${gx},${gz}`] = true;
    for (let a = -3; a <= 3; a++) for (let b = -3; b <= 3; b++) {
      const k = `${gx + a},${gz + b}`;
      if (seen[k]) continue;
      const x = home.x + (gx + a) * STEP, z = home.z + (gz + b) * STEP;
      const s = Math.hypot(x - f.x, z - f.z) + 0.35 * Math.hypot(x - home.x, z - home.z);
      if (!best || s < best.s) best = { s, x, z, k };
    }
    if (!best) throw new Fail("no_forest");
    to = best;
  }
  const t0 = c.ticks;
  const ok = await c.nav.go(goal.xz(to, 10), { timeout: 2400, stall: 500, soft: true, until: () => c.ticks % 20 === 0 && (!!c.sight.known(FOREST, { radius: 36, limit: 1 })[0] || (c.hut.targets(32).length > 0 && c.ticks - (c.hut.left ?? -1e9) > 600)) });
  if (to.k) seen[to.k] = true;
  c.journal.log("pearls", { what: "leg", to: [Math.round(to.x), Math.round(to.z)], ok, ticks: c.ticks - t0, pos: c.where(), forest: !!c.sight.known(FOREST, { limit: 1 })[0] });
  return true;
}

async function hunt(c, hut) {
  // the hut stands inside the forest, not at its edge
  if (!hut.whole() || hut.mid.distanceTo(c.bot.entity.position) > 24) {
    const heart = c.sight.known(FOREST, { radius: 40, limit: 40 }).at(-1);
    const inside = c.sight.known(FOREST, { radius: 10, limit: 12 }).length;
    if (heart && inside < 12) await c.nav.go(goal.near(new Vec3(heart.x, heart.y + 1, heart.z), 4), { timeout: 1200, stall: 400, soft: true });
    const site = hut.site();
    if (!site || !(await hut.build(site))) {
      hut.left = c.ticks;
      const f = c.nav.feet();
      const a = Math.random() * 6.28;
      await c.nav.go(goal.xz({ x: Math.round(f.x + Math.cos(a) * 14), z: Math.round(f.z + Math.sin(a) * 14) }, 3), { timeout: 400, stall: 200, soft: true });
      throw new Fail("no_site");
    }
    c.journal.log("pearls", { what: "hut", pos: c.where() });
  }
  let idle = 0;
  while (pearls(c) < eyesNeeded(c) + 2) {
    await hut.centre();
    const t = hut.targets()[0];
    if (!t && !hut.near(4).length) {
      if ((idle += 10) > 900) break;
      await c.tick(10);
      continue;
    }
    if (!hut.near(4).length && !(await hut.provoke(t))) { idle += 40; continue; }
    const r = await hut.fight();
    if (!r.hits && !r.drop) { idle += 60; continue; }
    idle = 0;
    if (r.drop) {
      await c.act.collect(r.drop, { radius: 7, names: "ender_pearl", timeout: 160 });
      c.journal.log("pearls", { what: "kill", kills: hut.kills, pearls: pearls(c), hits: r.hits, hp: c.bot.health });
    }
  }
  if (pearls(c) >= eyesNeeded(c)) return;
  // nobody comes any more: another place, the farthest known part of the forest
  const far = c.sight.known(FOREST, { radius: 90, limit: 400 }).at(-1);
  hut.mid = null;
  hut.left = c.ticks;
  if (far) await c.nav.go(goal.near(new Vec3(far.x, far.y + 1, far.z), 5), { timeout: 1800, stall: 500, soft: true });
  return true;
}
