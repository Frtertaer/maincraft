/**
 * Ender pearls from endermen. In: the Nether, sword, 20+ blocks. Out: pearls and eyes for the whole frame.
 * Bartering is left out: since 1.16.2 a gold ingot is worth 0.06 pearl. A warped forest is full of endermen and of
 * nothing else, so the stage looks for one, climbs a three-block post and calls them one by one.
 * Fails: no_forest, nav_*.
 */
import vec3 from "vec3";
import { Fail } from "../core/errors.js";
import { goal } from "../core/nav.js";
import { Perch } from "../end/perch.js";
import { eyesNeeded, eyeStock } from "./eyes.js";
const { Vec3 } = vec3;

const FOREST = ["warped_nylium", "warped_stem"];
const STEP = 96;
const OPEN = { digCost: 5, maxNodes: 40000 }; // netherrack is so soft that the shortest way is a tunnel, and a tunnel has no view
export const pearls = (c) => c.inv.count("ender_pearl") + eyeStock(c);

export default {
  name: "pearls",
  budget: 48000,
  attempts: 10,
  done: (c) => pearls(c) >= eyesNeeded(c),
  ready: (c) => (c.dimension !== "nether" ? "not_nether" : !c.inv.weapon() ? "no_weapon" : c.inv.countBlocks() < 12 ? "no_blocks" : true),

  async run(c) {
    notePortal(c);
    const perch = (c.perch ??= new Perch(c));
    while (!this.done(c)) {
      if (perch.targets().length && c.ticks > (perch.shy ?? 0)) await hunt(c, perch);
      else await roam(c, perch);
      await c.tick();
    }
  },
};

export function notePortal(c) {
  if (c.memory.netherPortal) return;
  const p = c.sight.look(["nether_portal"], { radius: 24 })[0];
  if (p) c.remember({ netherPortal: { x: p.x, y: p.y, z: p.z } });
}

/** Forest that was seen but not walked through yet, nearest first. */
const fresh = (c, radius) => c.sight.known(FOREST, { radius, limit: 2000 }).filter((p) => c.perch.been.every((b) => Math.hypot(p.x - b.x, p.z - b.z) > 20));

/** Squares of 96 blocks, the nearest one not seen yet first. */
async function search(c) {
  const seen = (c.memory.netherSeen ??= {});
  const f = c.nav.feet();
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
  const to = best;
  const t0 = c.ticks;
  const ok = await c.nav.go(goal.xz(to, 10), { timeout: 2400, stall: 500, soft: true, plan: OPEN, until: () => c.ticks % 20 === 0 && (!!fresh(c, 48)[0] || (c.ticks > (c.perch.shy ?? 0) && c.perch.targets(40).length > 0)) });
  if (to.k) seen[to.k] = true;
  c.journal.log("pearls", { what: "leg", to: [Math.round(to.x), Math.round(to.z)], ok, ticks: c.ticks - t0, pos: c.where(), forest: !!fresh(c)[0] });
  return true;
}

async function hunt(c, perch) {
  const site = perch.site();
  if (!site || !(await perch.climb(site))) {
    c.journal.log("pearls", { what: site ? "no_climb" : "no_site", pos: c.where() });
    perch.shy = c.ticks + 300; // walk on for a while before the next try
    return roam(c, perch);
  }
  const drops = [];
  c.survive.perched = true;
  try {
    let calls = 0;
    while (pearls(c) + drops.length / 2 < eyesNeeded(c) + 2 && calls < 24) {
      if (!perch.wild().length) {
        const t = perch.targets()[0];
        if (!t) break;
        calls++;
        if (!(await perch.provoke(t))) continue;
      }
      const r = await perch.fight();
      drops.push(...r.drops);
      c.journal.log("pearls", { what: "fight", hits: r.hits, killed: r.drops.length, kills: perch.kills, hp: +c.bot.health.toFixed(1), pos: c.where() });
      if (!perch.up()) break;
      if (!r.hits && calls > 6) break;
    }
    // nobody angry may be waiting below
    if (perch.wild(24).length) await perch.fight({ patience: 300 });
  } finally { c.survive.perched = false; }
  await perch.down();
  for (const p of drops) await c.act.collect(p, { radius: 5, names: "ender_pearl", timeout: 120 });
  c.journal.log("pearls", { what: "bag", pearls: pearls(c), kills: perch.kills, pos: c.where() });
}

/** Through the forest from one known part to another until an enderman is in sight; no forest known: look for one. */
async function roam(c, perch) {
  const f = c.nav.feet();
  perch.been.push({ x: f.x, z: f.z });
  const parts = fresh(c);
  if (!parts.length) return search(c);
  const to = parts[0];
  const t0 = c.ticks;
  const ok = await c.nav.go(goal.near(new Vec3(to.x, to.y + 1, to.z), 4), { timeout: 900, stall: 300, soft: true, plan: OPEN, until: () => c.ticks % 10 === 0 && c.ticks > (perch.shy ?? 0) && perch.targets(48).length > 0 });
  c.journal.log("pearls", { what: "roam", to: [to.x, to.y, to.z], ok, ticks: c.ticks - t0, pos: c.where(), parts: parts.length, seen: perch.targets().length });
}
