/**
 * From an iron kit to the first safe minute in the Nether, without a diamond pickaxe.
 *
 *   lighter   flint from one block of gravel, dug again and again
 *   water     a bucket of water
 *   lava      walk down to the lava level and look into caves until a lake is in sight
 *   portal    cast the frame inside solid rock: carve the shape, let water run over it, empty lava into each niche.
 *             Lava that touches water beside or above it turns to obsidian at once, so it never flows and never burns.
 *   nether    step in
 *   foothold  leave the portal, wall in beside it, heal
 *
 * Why inside rock and not on the shore: the rock is the mould (nothing to build), no mob can come from the sides,
 * and the lake is only visited for a few seconds per bucket.
 *
 * Local coordinates of the frame: u along the frame (0..3), v up (-1..3), w towards the entrance (+1).
 */
import vec3 from "vec3";
import { install } from "../nether/roam.js";
import { Fail } from "../core/errors.js";
import { goal } from "../core/nav.js";
import { F } from "../core/cells.js";
import { isSource, pour, scoop, scoopGoal, sources } from "../core/bucket.js";
import { Explorer } from "../core/explore.js";
import { Brace } from "../core/brace.js";
import { lavaLevel } from "../core/versions.js";
import { ascend, openSky } from "../core/camp.js";
import { daylight } from "./hunt.js";
import stone from "./stone.js";
import wood, { logs } from "./wood.js";
import { leg } from "../core/outlook.js";
const { Vec3 } = vec3;

const LIGHTER = ["flint_and_steel", "fire_charge"];
const inNether = (c) => c.dimension === "nether";
/** The way into the Nether is behind us: used, or standing lit in the overworld. */
const lit = (c) => !!c.memory.portal && (c.dimension !== "overworld" || c.cells.nameAt(new Vec3(...c.memory.portal)) !== "air");
/** Later stages say `c.remember({ netherDone: true })` when nothing is needed from there any more; until then the bot comes back. */
const past = (c) => c.dimension !== "overworld" || !!c.memory.netherDone;

// ---- frame geometry ------------------------------------------------------------------------------------------------
export const INSIDE = [[1, 0], [2, 0], [1, 1], [2, 1], [1, 2], [2, 2]];
/** Where the source stands. Every niche touches the source itself or the column falling from it: which way water spreads on
 *  a floor depends on holes four blocks away, so nothing here relies on that (two worlds of twelve were lost to it). */
export const WATER_AT = { l2: [2, 0], l1: [1, 0], h1: [1, 2], h2: [2, 2], top: [2, 4] };
/** Order matters. `from`: where the bot stands. */
export const NICHES = [
  { at: [2, -1], water: "l2", from: 1 }, { at: [3, 0], water: "l2", from: 1 }, { at: [1, -1], water: "l1", from: 2 }, { at: [0, 0], water: "l1", from: 2 },
  { at: [0, 1], water: "h1", from: 2 }, { at: [0, 2], water: "h1", from: 2 }, { at: [3, 1], water: "h2", from: 1 }, { at: [3, 2], water: "h2", from: 1 },
  { at: [1, 3], water: "top", from: 1 }, { at: [2, 3], water: "top", from: 2 },
];

export class Frame {
  constructor(s) { this.s = s; }
  /** local -> world */
  at(u, v, w = 0) {
    const { x, y, z, ux, uz, wx, wz } = this.s;
    return new Vec3(x + (u - 1) * ux + w * wx, y + v, z + (u - 1) * uz + w * wz);
  }
  local(x, y, z) {
    const { s } = this;
    const dx = x - s.x, dz = z - s.z;
    return [dx * s.ux + dz * s.uz + 1, y - s.y, dx * s.wx + dz * s.wz];
  }
  /** Rock that must stay: everything around the frame except the doorway. */
  keep = (x, y, z) => {
    const [u, v, w] = this.local(x, y, z);
    if (u < -1 || u > 4 || v < -2 || v > 5 || w < -1 || w > 1) return false;
    return !(w === 1 && u === 1 && (v === 0 || v === 1));
  };
}

function rockAt(C, p, dig) {
  const f = C.at(p.x, p.y, p.z);
  return !!(f & F.STAND) && !(f & (F.FALL | F.WATER | F.LAVA | F.HURT | F.INFEST | F.VOID)) && (!dig || !!(f & F.DIG));
}

/** Closest place in solid rock where the whole shape fits, a few steps away from the lake. */
function pickSite(c, near, lake, wide = false) {
  const C = c.cells.refresh();
  const cand = [];
  // a lake on a mountain side has caves and air all around: then the rock deeper down and farther off will do
  const R = wide ? 34 : 16, low = wide ? -32 : -3, step = wide ? 2 : 1;
  for (let dx = -R; dx <= R; dx += step) for (let dz = -R; dz <= R; dz += step) for (let dy = low; dy <= 10; dy += step) {
    const d = Math.hypot(dx, dz) + Math.abs(dy) * (wide ? 1 : 1.5);
    if (d < 4 || d > (wide ? 44 : 20)) continue;
    cand.push([d, near.x + dx, near.y + dy, near.z + dz]);
  }
  cand.sort((a, b) => a[0] - b[0]);
  let tested = 0;
  for (const [, x, y, z] of cand) {
    if (!rockAt(C, { x, y, z }, true) || lake.some((p) => Math.hypot(p.x - x, p.y - y, p.z - z) < 6)) continue;
    for (const [ux, uz, wx, wz] of [[1, 0, 0, 1], [1, 0, 0, -1], [0, 1, 1, 0], [0, 1, -1, 0]]) {
      tested++;
      const fr = new Frame({ x, y, z, ux, uz, wx, wz });
      let ok = true;
      for (let v = -2; v <= 5 && ok; v++) for (let u = -1; u <= 4 && ok; u++) for (let w = -1; w <= 1 && ok; w++) ok = rockAt(C, fr.at(u, v, w), w === 0);
      if (ok) return fr.s;
    }
  }
  c.journal.log("note", { text: `no solid rock for the frame, ${tested} places looked at` });
  return wide ? null : pickSite(c, near, lake, true);
}

const isObsidian = (c, p) => c.cells.nameAt(p) === "obsidian";
const missing = (c, fr) => NICHES.filter((n) => !isObsidian(c, fr.at(...n.at)));

/** Digs left in all the pickaxes that take stone. */
const digsLeft = (c) => c.inv.items.reduce((n, i) => n + (/^(stone|iron|diamond|netherite)_pickaxe$/.test(i.name) ? Math.max(0, c.inv.usesLeft(i) - 1) : 0), 0);
const STONES = ["cobblestone", "cobbled_deepslate", "blackstone"];
const WOOD = /_log$|_planks$|^(crimson|warped)_stem$/;
const canMakePick = (c) => STONES.some((n) => c.inv.has(n, 3)) && (c.inv.has("stick", 2) || c.inv.has(WOOD)) && (c.inv.has("crafting_table") || c.inv.has(WOOD));

// ---- stages --------------------------------------------------------------------------------------------------------
/** The way down, the tunnel and the frame wear out an iron pickaxe: spare stone ones come from the rubble on the way. */
export const picks = {
  name: "picks",
  budget: 3000,
  done: (c) => past(c) || lit(c) || digsLeft(c) >= 70 || !canMakePick(c),
  async run(c) {
    if (c.inv.freeSlots() < 3) await c.inv.tidy();
    if (!c.inv.freeSlots()) c.journal.note(`bag full: ${Object.keys(c.inv.summary()).join(" ")}`);
    if (!(await c.act.make("stone_pickaxe", c.inv.count("stone_pickaxe") + 1))) throw new Fail(c.act.why ?? "craft", "pickaxe");
  },
};

export const lighter = {
  name: "lighter",
  budget: 16000,
  attempts: 12,
  done: (c) => past(c) || lit(c) || c.inv.has(LIGHTER),
  async run(c) {
    if (!c.inv.has("iron_ingot")) return ingot(c);
    if (c.inv.has("flint")) { if (!(await c.act.make("flint_and_steel"))) throw new Fail(c.act.why ?? "craft", "flint_and_steel"); return; }
    if (c.inv.has("gravel")) return knock(c);
    const wet = (p) => [[0, 1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, -1, 0]].some(([x, y, z]) => c.cells.at(p.x + x, p.y + y, p.z + z) & F.WATER);
    const known = () => c.sight.known(["gravel"], { limit: 1, radius: 60, filter: (p) => !c.badGravel?.has(`${p.x},${p.y},${p.z}`) && !wet(p) })[0];
    const g = known();
    if (!g) return delve(c, () => !!known(), "gravel");
    const p = new Vec3(g.x, g.y, g.z);
    try {
      await c.nav.go(goal.reach(p), { timeout: 1500 });
      // a few at once: each has its own chance of one in ten
      for (let k = 0; k < 3; k++) {
        const next = k ? known() : p;
        if (!next || c.act.eye().distanceTo(new Vec3(next.x + 0.5, next.y + 0.5, next.z + 0.5)) > 4.4) break;
        if (!(await c.act.dig(new Vec3(next.x, next.y, next.z), { mustHarvest: true }))) { if (!k) throw new Fail("gravel_out_of_reach"); break; }
        if (c.inv.has("flint")) return;
      }
    } catch (e) { if (e instanceof Fail) (c.badGravel ??= new Set()).add(`${g.x},${g.y},${g.z}`); throw e; }
    await c.act.collect(p, { radius: 4, names: ["gravel", "flint"], timeout: 100 });
  },
};

/** Put the gravel down and take it up again until it gives a flint. */
async function knock(c) {
  await c.nav.settle();
  await c.nav.center();
  const f = c.nav.feet();
  const C = c.cells.refresh();
  const sides = (x, y, z) => [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([dx, dz]) => new Vec3(x + dx, y, z + dz))
    .filter((p) => C.at(p.x, p.y - 1, p.z) & F.STAND && !(C.at(p.x, p.y, p.z) & (F.WATER | F.LAVA)) && C.at(p.x, p.y, p.z) & (F.REPL | F.DIG));
  let put = 0;
  for (const spot of sides(f.x, f.y, f.z)) {
    if (!(C.at(spot.x, spot.y, spot.z) & F.PASS) && !(await c.act.dig(spot))) continue;
    for (let k = 0; k < 90 && c.inv.has("gravel") && !c.inv.has("flint"); k++) {
      if (!(await c.act.place(spot, { item: "gravel" }))) break;
      put++;
      await c.act.dig(spot, { mustHarvest: true });
      const had = c.inv.count("gravel");
      for (let t = 0; t < 14 && c.inv.count("gravel") <= had && !c.inv.has("flint"); t++) await c.tick();
      if (c.inv.count("gravel") <= had && !c.inv.has("flint")) await c.act.collect(spot, { radius: 3, names: ["gravel", "flint"], timeout: 40 });
    }
    if (put) return;
  }
  // nowhere to put it here (a pond, a ledge): the nearest dry place with room beside it, away from those already tried
  const tried = (c._knocked ??= []);
  tried.push(f);
  const dry = (x, y, z) => !(C.at(x, y, z) & (F.WATER | F.LAVA)) && !(C.at(x, y - 1, z) & (F.WATER | F.LAVA)) && sides(x, y, z).length > 1 && tried.every((q) => Math.hypot(q.x - x, q.y - y, q.z - z) > 3);
  c.journal.note(`no room for the gravel at ${f.x},${f.y},${f.z}: ${[[1, 0], [-1, 0], [0, 1], [0, -1]].map(([dx, dz]) => c.cells.nameAt(f.offset(dx, 0, dz))).join(", ")}`);
  if (!(await c.nav.go({ h: () => 0, done: dry }, { timeout: 600, soft: true, plan: { maxNodes: 12000 } }))) throw new Fail("no_room_for_gravel");
}

/** One ingot for the lighter, when none was left over from the armour. */
async function ingot(c) {
  const raw = c.inv.find(["raw_iron", "iron_ore", "deepslate_iron_ore"]);
  if (raw) {
    let fuel = ["coal", "charcoal"];
    if (!c.inv.has(fuel)) { const p = await c.act.planks(1); if (!p) throw new Fail("no_fuel"); fuel = [p]; }
    if (!c.nav.sealed()) await c.nav.bunker();
    if (!(await c.act.smelt(raw.name, "iron_ingot", 1, { fuel }))) throw new Fail("smelt");
    return;
  }
  const o = c.mine.next(["iron"], 60);
  if (o) { await c.mine.take(o); return; }
  await delve(c, () => !!c.mine.next(["iron"], 60), "iron");
}

export const water = {
  name: "water",
  budget: 28000,
  attempts: 12,
  done: (c) => past(c) || lit(c) || c.inv.has("water_bucket") || (c.memory.site && waterInside(c, new Frame(c.memory.site))),
  ready: (c) => c.inv.has("bucket") || "no_bucket",
  async run(c) {
    let at = -99, last = [];
    const known = () => {
      if (c.ticks - at >= 20) { at = c.ticks; last = waterSeen(c); }
      return last;
    };
    const src = known();
    if (!src.length) {
      // the pond above is a sure thing, the cave below a lottery: up again while the way is not too long
      const w = c.memory.water, f = c.nav.feet();
      if (w && (c._pondTries ??= 0) < 3 && f.y > -25 && Math.hypot(w[0] - f.x, w[2] - f.z) < 180) {
        c.journal.note(`water: back to the one seen at ${w}`);
        // to the shore, not under it: from inside the rock below the pond no water is seen
        const g = goal.near(new Vec3(...w), 3);
        await c.nav.go({ done: (x, y, z) => y >= w[1] && y <= w[1] + 2 && Math.hypot(x - w[0], z - w[2]) <= 3.5, h: g.h }, { timeout: 6000, soft: true, until: () => known().length > 0 });
        c._pondTries++; // a fight on the way does not count
        return;
      }
      // a river or a lake by daylight costs a walk, a wet cave costs lives
      if ((c._shoreLegs = (c._shoreLegs ?? 0) + 1) <= 10) {
        if (!daylight(c)) {
          if (!c.nav.sealed()) await c.nav.bunker();
          while (!daylight(c)) await c.tick(20);
        }
        if (!openSky(c) && !(await ascend(c))) return;
        c.journal.note("water: looking around on the surface");
        await leg(c, "water", 50, { timeout: 900, stall: 400, until: () => known().length > 0 });
        return true;
      }
      return delve(c, () => known().length > 0, "water");
    }
    const goalCells = src.slice(0, 40);
    try { await c.nav.go(scoopGoal(c, goalCells), { timeout: 1600 }); } catch (e) { if (e instanceof Fail) for (const p of goalCells) (c.badWater ??= new Set()).add(`${p.x >> 2},${p.z >> 2}`); throw e; }
    for (const p of near(c, src, 5)) if (await scoop(c, p)) return;
    for (const p of near(c, src, 5)) (c.badWater ??= new Set()).add(`${p.x >> 2},${p.z >> 2}`);
    throw new Fail("water_out_of_reach");
  },
};

/** Still water with nothing on top, in sight right now. */
function waterSeen(c) {
  const C = c.cells;
  return c.sight.look(["water"], { radius: 40, limit: 40, tries: 300, filter: (p) => isSource(C, p.x, p.y, p.z) && !(C.at(p.x, p.y + 1, p.z) & (F.WATER | F.LAVA)) && !c.badWater?.has(`${p.x >> 2},${p.z >> 2}`) });
}

export const lava = {
  name: "lava",
  budget: 30000,
  attempts: 12,
  done: (c) => past(c) || lit(c) || (c.memory.site && !missing(c, new Frame(c.memory.site)).length) || !!lakeNow(c),
  async run(c) {
    const seen = () => !!lakeNow(c);
    const l = c.memory.lake; // a lake known from before: go and look at it again
    if (l && (c._lakeTries ??= 0) < 4) {
      await c.nav.go(goal.near(new Vec3(...l).offset(0, 2, 0), 4), { mode: "mole", timeout: 4000, until: seen, soft: true, plan: c.memory.site ? { keep: new Frame(c.memory.site).keep } : {} });
      c._lakeTries++;
      if (seen()) return;
    }
    await delve(c, seen, "lava");
  },
};

/**
 * One leg of a search underground, always on the way to the lava level. Below y=-54 every cave is filled with lava, and most
 * caves lead down there. So: dig down until a cave opens, then walk it, lower and lower; dig on only when it has nothing
 * deeper to offer. The rest (gravel, water, iron) shows up on the walls meanwhile.
 */
async function delve(c, seen, what) {
  const level = lavaLevel(c.bot.registry) + 2;
  const eyes = (c.eyes ??= new Explorer(c));
  const low = (c.memory.lavaLow = Math.min(c.memory.lavaLow ?? 999, c.nav.feet().y));
  // higher caves hold more teeth than lava: through the rock past them, and only down there by eye
  const deep = level + 14;
  const price = (q) => (q.y > Math.max(low - 3, level + 12) ? Infinity : 2.5 * Math.max(0, q.y - level));
  // a cave that costs a fight every few steps is left for good: back into the rock and on along the lava level
  if ((c._caveOff ?? -1) < c.ticks && c.survive.toll() >= 4) {
    c._caveOff = c.ticks + 6000;
    eyes.open.clear();
    c.journal.note(`${what}: too many mobs in this cave, on through the rock`);
  }
  const off = (c._caveOff ?? -1) > c.ticks;
  const cave = () => { if (off) return false; if (c.ticks - eyes.at >= 15) eyes.look(); return !!eyes.best(price); };
  if (c.nav.feet().y <= deep && cave()) {
    c.journal.note(`${what}: walking the cave from ${c.where()}, ${eyes.open.size} places`);
    const r = await eyes.walk({ until: seen, budget: 5000, price: (q) => (q.y > Math.max(c.nav.feet().y + 8, level + 16) ? Infinity : 2.5 * Math.max(0, q.y - level)) });
    c.journal.note(`${what}: ${r} at ${c.where()}`);
    c.memory.lavaLow = Math.min(c.memory.lavaLow, c.nav.feet().y);
    if (seen()) return;
    if (r === "budget") eyes.open.clear();
  }
  const stop = () => seen() || (c.nav.feet().y <= deep && cave());
  const f = c.nav.feet();
  if (f.y > level + 1) {
    // inside the rock the navigator keeps away from water by itself; from a shore or a sea floor it would dig a well
    const C = c.cells.refresh();
    if (C.at(f.x, f.y, f.z) & F.WATER || (f.y > 50 && !dryAt(C, f.x, f.y, f.z))) return ashore(c);
    c.journal.note(`${what}: digging down from ${f.y}`);
    await c.nav.go(goal.y(level), { mode: "mole", timeout: 12000, until: stop, plan: { cave: 25, openAir: 30 } });
    return;
  }
  if (off && c._caveOff !== c._turned) { c._turned = c._caveOff; c.memory.lavaDir = away(c, f); }
  const h = (c.memory.lavaDir ??= Math.floor(Math.random() * 4));
  const [dx, dz] = [[1, 0], [0, 1], [-1, 0], [0, -1]][h];
  c.journal.note(`${what}: tunnel ${dx},${dz} at ${f.y}`);
  // short legs and a strong pull forward: in solid rock every step is a dig, a plain search would drown in choices
  let ok = true;
  for (let k = 1; k <= 4 && ok && !stop(); k++) {
    ok = await c.nav.go(goal.xz({ x: f.x + dx * 14 * k, z: f.z + dz * 14 * k }, 2), { timeout: 2400, until: stop, soft: true, sprint: false, plan: { minY: level - 1, maxY: level + 4, weight: 10, ...(off ? { cave: 40, openAir: 70 } : {}) } });
  }
  if (!ok && digsLeft(c) > 5) c.memory.lavaDir = (h + 1) % 4;
}

/** The side of the world with the fewest places of trouble in it: 0 to 3 as in lavaDir. */
function away(c, f) {
  const spots = (c.survive.spots ?? []).filter((s) => s.until > c.ticks && Math.hypot(s.x - f.x, s.z - f.z) < 80);
  const met = spots.length ? spots : c.survive.hostiles(24).map((x) => x.e.position);
  const pull = ([dx, dz]) => met.reduce((n, s) => { const d = Math.max(4, Math.hypot(s.x - f.x, s.z - f.z)); return n + ((s.x - f.x) * dx + (s.z - f.z) * dz) / d / d; }, 0);
  return [[1, 0], [0, 1], [-1, 0], [0, -1]].map((d, i) => ({ i, p: pull(d) })).sort((a, b) => a.p - b.p)[0].i;
}

export const portal = {
  name: "portal",
  budget: 40000,
  attempts: 10,
  done: (c) => past(c) || lit(c),
  ready: (c) => (c.inv.has(["bucket", "lava_bucket"]) ? (c.inv.has(LIGHTER) ? true : "no_lighter") : "no_bucket"),
  async run(c) {
    let fr = c.memory.site ? new Frame(c.memory.site) : null;
    if (!fr) {
      const lake = lakeNow(c);
      if (!lake) throw new Fail("lake_lost");
      // from the shore the rock around is known and the walk for the next bucket is short
      // a lake seen across a sea of lava may have no shore on this side: another one then
      if (!(await c.nav.go(scoopGoal(c, lake), { timeout: 4000, soft: true })) && !(await c.nav.go(scoopGoal(c, lake), { mode: "mole", timeout: 4000, soft: true }))) { giveUp(c, lake); throw new Fail("no_way_to_lake"); }
      await fill(c, lake, null);
      const s = pickSite(c, c.nav.feet(), lake);
      if (!s) throw new Fail("no_rock_for_frame");
      c.remember({ site: s, lake: lake.slice(0, 1).map((p) => [p.x, p.y, p.z])[0] });
      fr = new Frame(s);
      c.journal.log("note", { text: `frame site ${s.x},${s.y},${s.z}` });
    }
    const left = missing(c, fr);
    try {
      if (left.length) {
        // the lake is in sight now and will not be from inside the frame: remember it, and take the lava along at once
        const lake = lakeNow(c);
        if (lake) {
          c.remember({ lake: [lake[0].x, lake[0].y, lake[0].z] });
          if (!inside(c, fr) && c.inv.has("bucket") && c.inv.count("lava_bucket") < Math.min(left.length, 2) && (c.inv.has("water_bucket") || waterInside(c, fr))) await fill(c, lake, fr, left.length);
        }
        try { await enter(c, fr); } catch (e) {
          // no way to the door from here, three times over: a new place is cheaper, unless the frame is nearly done
          if (e instanceof Fail && /^nav_/.test(e.reason) && (c._noDoor = (c._noDoor ?? 0) + 1) % 3 === 0 && left.length > 5) c.remember({ site: null });
          throw e;
        }
        c._noDoor = 0;
        await carve(c, fr);
        for (const n of left) await cast1(c, fr, n);
      }
      await light(c, fr);
    } finally { c.brace?.free(); }
  },
};

export const nether = {
  name: "nether",
  budget: 6000,
  done: past,
  attempts: 10,
  ready: (c) => lit(c) || "no_portal",
  async run(c) {
    const p = new Vec3(...c.memory.portal);
    // whoever has just come through stays on cooldown for as long as he stands in the portal: out first, then in again
    if (c.cells.nameAt(c.bot.entity.position.floored()) === "nether_portal") {
      await c.nav.go({ done: (x, y, z) => Math.hypot(x - p.x, z - p.z) >= 1.9 && !nearPortal(c, x, y, z), h: () => 0 }, { timeout: 400, soft: true, plan: { maxNodes: 4000 } });
      await c.tick(20);
    }
    // brushing the portal on the way is enough to be carried: the rest of this walk belongs to the other world
    await c.nav.go(goal.near(p, 1), { timeout: 2400, until: () => inNether(c), plan: { maxDrop: 2 } });
    c.survive.mute("mob", 200);
    try {
      if (!inNether(c)) await stepTo(c, p);
      for (let t = 0; t < 300 && !inNether(c); t++) await c.tick();
    } finally { c.brace?.free(); }
    if (!inNether(c)) throw new Fail("portal_did_not_carry");
    install(c); // the mobs of this world hit harder: its own rules from the first step
    await c.chunksLoaded();
    const f = c.nav.feet();
    c.remember({ netherPortal: { x: f.x, y: f.y, z: f.z }, foothold: null });
  },
};

/** Stone for the pickaxes of a long search: down there is none to be had, and the frame stands in the middle of deepslate. */
const QUARRY = 200;
const stones = (c) => c.inv.count(STONES);
export const quarry = {
  name: "quarry",
  budget: 12000,
  attempts: 4,
  done: (c) => past(c) || !lit(c) || !!c.memory.quarried || stones(c) >= 150,
  async run(c) {
    // back from the Nether with bare hands: from the wooden pickaxe up once more
    if (digsLeft(c) < 60) {
      if (!canMakePick(c)) {
        for (let k = 0; k < 12 && logs(c) < 4; k++) await wood.run(c); // no handles: trees first
        await stone.run(c);
      }
      await c.act.make("stone_pickaxe", c.inv.count("stone_pickaxe") + 2);
    }
    const f = c.nav.feet(), n0 = stones(c), t0 = c.ticks;
    if (c.inv.freeSlots() < 4) await c.inv.tidy({ keepFree: 5 });
    c.quarryDir = (c.quarryDir ?? -1) + 1;
    // through solid rock only: a walk along a cave gives nothing and its bridges eat what there was
    const open = (x, y, z, g) => (g.f(x, y, z) & F.PASS ? 30 : 0) + (g.f(x, y + 1, z) & F.PASS ? 30 : 0) + (g.f(x, y - 1, z) & F.STAND ? 0 : 200);
    for (let k = 0; k < 4 && stones(c) < QUARRY && digsLeft(c) >= 20; k++) {
      const p = c.nav.feet();
      await c.nav.go(goal.away([{ x: p.x, z: p.z }], 16), { mode: "mole", timeout: 900, stall: 400, soft: true, until: () => stones(c) >= QUARRY || digsLeft(c) < 20, plan: { cave: 60, openAir: 80, weight: 1.5, maxDrop: 2, minY: f.y - 2, maxY: f.y + 6, maxNodes: 40000, extra: open } });
    }
    c.journal.note(`stone for pickaxes: ${n0} to ${stones(c)} in ${c.ticks - t0} ticks`);
    if (c.quarryDir >= 2 || stones(c) >= 150) c.remember({ quarried: true });
  },
};

export const foothold = {
  name: "foothold",
  budget: 6000,
  done: (c) => !!c.memory.foothold,
  ready: (c) => inNether(c) || "not_in_nether",
  async run(c) {
    install(c);
    const at = c.memory.netherPortal ?? c.nav.feet();
    const home = new Vec3(at.x, at.y, at.z);
    const C = c.cells.refresh();
    // a stand next to the frame, not in it: nothing may push the bot back through. Over lava the navigator lays the floor.
    const g = { done: (x, y, z) => !(C.at(x, y, z) & F.HURT) && !nearPortal(c, x, y, z) && !C.grid.lavaNear(x, y, z) && Math.hypot(x - home.x, z - home.z) >= 1.9 && Math.hypot(x - home.x, z - home.z) <= 6, h: (x, y, z) => Math.max(0, 2 - Math.hypot(x - home.x, z - home.z)) * 3.6 };
    // the world on the other side comes in pieces: with none of it there every step is forbidden, and six tries were over in five seconds
    const there = () => { C.refresh(); for (const [dx, dz] of [[0, 0], [16, 0], [-16, 0], [0, 16], [0, -16]]) if (C.at(home.x + dx, home.y, home.z + dz) & F.VOID) return false; return true; };
    for (let t = 0; t < 1200 && !there(); t += 10) await c.tick(10);
    // a frame between two walls of rock: through the rock then
    if (!(await c.nav.go(g, { timeout: 1200, soft: true, plan: { maxDrop: 2 } }))) {
      const f = c.nav.feet(), around = [];
      for (const dy of [-1, 0, 1, 2]) for (const [dx, dz] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) around.push(C.name(f.x + dx, f.y + dy, f.z + dz));
      c.journal.note(`no way out of the frame at ${f}, blocks ${c.inv.countBlocks()}: ${around.join(" ")}`);
      await c.tick(60);
      await c.nav.go(g, { mode: "mole", timeout: 1500, plan: { maxDrop: 2, cave: 0, openAir: 0 } });
    }
    const closed = await c.nav.bunker();
    const t0 = c.ticks;
    while (c.ticks - t0 < 1200 && (c.ticks - t0 < 100 || c.bot.health < 18)) {
      if (c.bot.food < 18 && c.inv.food()) await c.act.eat();
      await c.tick(10);
    }
    if (!inNether(c)) throw new Fail("carried_back");
    c.remember({ foothold: c.where() });
    c.journal.log("note", { text: `foothold in the nether, hp ${c.bot.health.toFixed(0)}, bunker ${closed ? "closed" : "open"}` });
  },
};

/** A portal cell here or beside: standing there long enough carries the bot away. */
function nearPortal(c, x, y, z) {
  const C = c.cells;
  for (const [dx, dz] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) for (const dy of [0, 1]) if (C.name(x + dx, y + dy, z + dz) === "nether_portal") return true;
  return false;
}

export const TO_NETHER = [picks, water, lighter, lava, portal, quarry, nether, foothold];

// ---- lava ----------------------------------------------------------------------------------------------------------
/** Ten still sources close together, all of them seen by the bot. */
function lakeNow(c) {
  if (c._lakeAt && c.ticks - c._lakeAt < 20) return c._lake;
  c._lakeAt = c.ticks;
  const all = sources(c, "lava", { radius: 120, limit: 600, filter: (p) => !c.badLakes?.some((q) => Math.hypot(p.x - q[0], p.z - q[2]) < 14) });
  c._lake = null;
  const need = c.memory.site ? missing(c, new Frame(c.memory.site)).length + 1 : 12;
  for (let i = 0; i < Math.min(all.length, 60); i += 4) {
    const p = all[i];
    const pool = all.filter((q) => Math.hypot(q.x - p.x, q.z - p.z) < 9 && Math.abs(q.y - p.y) < 3);
    if (pool.length >= need) { c._lake = pool; break; }
  }
  return c._lake;
}
const near = (c, list, r) => { const e = c.act.eye(); return list.filter((p) => e.distanceTo(new Vec3(p.x + 0.5, p.y + 0.8, p.z + 0.5)) <= r).sort((a, b) => e.distanceTo(new Vec3(a.x, a.y, a.z)) - e.distanceTo(new Vec3(b.x, b.y, b.z))); };

/** Fill every empty bucket from the lake (up to `want` lava buckets in the bag). */
async function fill(c, lake, fr, want = 9) {
  const bad = new Set(); // sources that could not be scooped from the place chosen for them
  for (let k = 0; k < 10 && c.inv.has("bucket") && c.inv.count("lava_bucket") < want; k++) {
    c.cells.refresh();
    const live = lake.filter((p) => !bad.has(`${p.x},${p.y},${p.z}`) && isSource(c.cells, p.x, p.y, p.z) && !(c.cells.at(p.x, p.y + 1, p.z) & F.LAVA));
    if (!live.length) throw new Fail("lake_empty");
    const plan = fr ? { keep: fr.keep } : {};
    if (!(await c.nav.go(scoopGoal(c, live), { timeout: 3000, soft: true, plan: { ...plan, maxNodes: 20000 } })) && !(await pier(c, live, plan))) { giveUp(c, lake); throw new Fail("lava_no_way"); }
    await c.nav.center(); // the aim was computed for the middle of the cell
    let got = false;
    for (const p of near(c, live, 4.6)) if ((got = await scoop(c, p))) break;
    if (!got) {
      for (const p of near(c, live, 4.6)) bad.add(`${p.x},${p.y},${p.z}`);
      await c.tick(5);
      if (k >= 6) throw new Fail("lava_out_of_reach");
    }
  }
}

/** The shore is scooped empty: lay a block into the lava next to the shore and go on from there. */
async function pier(c, live, plan) {
  for (let k = 0; k < 6; k++) {
    const C = c.cells.refresh();
    const edge = (x, y, z) => [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([dx, dz]) => new Vec3(x + dx, y - 1, z + dz)).filter((p) => C.at(p.x, p.y, p.z) & F.LAVA && C.at(p.x, p.y + 1, p.z) & F.PASS && !(C.at(p.x, p.y + 1, p.z) & F.LAVA) && C.at(p.x, p.y + 2, p.z) & F.PASS);
    const gap = (p) => Math.min(...live.map((q) => Math.hypot(q.x - p.x, q.y - p.y, q.z - p.z)));
    const g = { done: (x, y, z) => !(C.at(x, y, z) & F.LAVA) && edge(x, y, z).some((p) => gap(p) < 7), h: (x, y, z) => Math.max(0, gap({ x, y, z }) - 6) * 3.6 };
    if (!(await c.nav.go(g, { timeout: 1200, soft: true, plan: { ...plan, maxNodes: 20000 } }))) return false;
    await c.nav.center();
    const f = c.nav.feet();
    const to = edge(f.x, f.y, f.z).sort((a, b) => gap(a) - gap(b))[0];
    if (!to || !(await c.act.place(to))) return false;
    c.journal.note(`pier into the lava at ${to.x},${to.y},${to.z}`);
    if (await c.nav.go(scoopGoal(c, live), { timeout: 600, soft: true, plan: { ...plan, maxNodes: 8000 } })) return true;
  }
  return false;
}
/** This lake is of no use. A frame that is only begun is left with it, a frame nearly done waits for lava from elsewhere. */
function giveUp(c, lake) {
  const p = lake[0];
  (c.badLakes ??= []).push([p.x, p.y, p.z]);
  c._lakeAt = -99;
  const begun = c.memory.site ? 10 - missing(c, new Frame(c.memory.site)).length : 0;
  c.remember({ lake: null, ...(begun < 5 ? { site: null } : {}) });
}

/** Out through the doorway on foot: in running water the navigator would swim and hit the lintel. */
async function leave(c, fr) {
  if (!inside(c, fr)) return;
  await drain(c, fr);
  // the way out may be walled up: that is how the bot sits out a creeper
  for (const p of [fr.at(1, 1, 1), fr.at(1, 0, 1), fr.at(1, 1, 2), fr.at(1, 0, 2)]) if (!c.cells.is(p, F.PASS)) await c.act.dig(p);
  for (const p of [fr.at(1, 0), fr.at(1, 0, 1), fr.at(1, 0, 2)]) await stepTo(c, p);
}

async function drain(c, fr) {
  const cells = [...INSIDE.map(([u, v]) => fr.at(u, v)), fr.at(1, 0, 1), fr.at(1, 0, 2)];
  for (let t = 0; t < 120 && cells.some((p) => c.cells.is(p, F.WATER)); t += 4) await c.tick(4);
}

async function fetchLava(c, fr, want) {
  await takeWater(c, fr); // the only water bucket comes along, and nothing runs down the tunnel meanwhile
  await leave(c, fr);
  c.brace.free();
  const p = c.memory.lake;
  let lake = lakeNow(c) ?? (p ? sources(c, "lava", { from: new Vec3(...p), radius: 14, limit: 400 }) : []);
  if (!lake.length) throw new Fail("lake_empty");
  await fill(c, lake, fr, want);
  c.journal.note(`lava buckets ${c.inv.count("lava_bucket")}`);
  await enter(c, fr);
}

// ---- casting -------------------------------------------------------------------------------------------------------
/** Stay on this cell until the next step, also against the current. */
const stepTo = (c, p) => (c.brace ??= new Brace(c)).to(p);
const inside = (c, fr) => { const f = c.nav.feet(); const [u, v, w] = fr.local(f.x, f.y, f.z); return w === 0 && (u === 1 || u === 2) && v >= 0 && v <= 2; };

/** A niche left open in the floor is a pit: close it for now, the cast opens it again. */
async function floor(c, fr) {
  // the doorway too: braced against the current the bot sneaks, and sneaking it never steps over a hole
  for (const [u, w] of [[1, 2], [1, 1], [1, 0], [2, 0]]) { const p = fr.at(u, -1, w); if (c.cells.refresh().at(p.x, p.y, p.z) & (F.PASS | F.LAVA)) await c.act.place(p); }
}

/**
 * Air for the bot and a block for the server: a break that the server took back and nobody told. The body runs against nothing, ten
 * tries long, with nine of ten stones of the frame in place. The pickaxe goes through the motions once more.
 */
async function ghost(c, cells) {
  const pick = c.inv.items.filter((i) => /_pickaxe$/.test(i.name)).sort((a, b) => /iron|diamond/.test(b.name) - /iron|diamond/.test(a.name))[0];
  if (pick) await c.act.hold(pick);
  for (const p of cells) {
    await c.bot.lookAt(p.offset(0.5, 0.5, 0.5), true);
    c.bot._client.write("block_dig", { status: 0, location: p, face: 1, sequence: c.bot._nextSequence() });
    for (let t = 0; t < 90; t++) { if (t % 6 === 0) c.bot.swingArm(); await c.tick(); }
    c.bot._client.write("block_dig", { status: 2, location: p, face: 1, sequence: c.bot._nextSequence() });
    await c.tick(10);
  }
  c.journal.note(`the step into the frame is barred by nothing at ${cells.join(" ")}: struck once more`);
  return true;
}

/** Tunnel to the doorway and stand inside the frame. */
async function enter(c, fr) {
  if (inside(c, fr)) return;
  if (process.env.TRACE && !c._trace) { c._trace = true; c.bot.on("blockUpdate", (a, b) => { const [u, v, w] = fr.local(b.position.x, b.position.y, b.position.z); if (u >= -1 && u <= 4 && v >= -2 && v <= 5 && w >= -1 && w <= 2 && a?.name !== b.name) c.journal.log("trace", { uvw: [u, v, w].join(), was: a?.name, now: b.name }); }); }
  const door = fr.at(1, 0, 2);
  c.brace?.free();
  await c.nav.go(goal.at(door), { mode: "mole", timeout: 5000, plan: { keep: fr.keep } });
  for (const p of [fr.at(1, 1, 1), fr.at(1, 0, 1), fr.at(1, 1), fr.at(1, 0)]) if (!(await c.act.dig(p))) throw new Fail("door_blocked", c.cells.nameAt(p));
  // a stage that starts again finds its own water running out of the door: pick it up from outside
  if (waterInside(c, fr) && c.inv.has("bucket")) {
    for (const w of [2, 1]) { await stepTo(c, fr.at(1, 0, w)); if (await scoop(c, fr.at(...WATER_AT[waterInside(c, fr)]))) break; }
    await drain(c, fr);
  }
  await floor(c, fr);
  await stepTo(c, fr.at(1, 0, 1));
  await floor(c, fr);
  for (const w of [1, 0]) if (!(await stepTo(c, fr.at(1, 0, w))) && !(await ghost(c, [fr.at(1, 1, w), fr.at(1, 0, w)]) && (await stepTo(c, fr.at(1, 0, w))))) {
    const why = `w=${w} ${[2, 1, 0].map((q) => [1, 0, -1].map((v) => c.cells.nameAt(fr.at(1, v, q))).join("/")).join(" ")}, at ${c.bot.entity.position.x.toFixed(2)},${c.bot.entity.position.y.toFixed(2)},${c.bot.entity.position.z.toFixed(2)}`;
    // the same threshold three times: this place will not let the bot in, and a frame just begun is cheap to leave
    if ((c._door = (c._door ?? 0) + 1) >= (missing(c, fr).length > 5 ? 3 : 7)) { c._door = 0; c.brace?.free(); c.remember({ site: null }); }
    throw new Fail("door_step", why);
  }
  c._door = 0;
  c.journal.note("inside the frame");
}

/** Dry work first: the room and the six niches at the sides. Under water every block takes five times longer. */
async function carve(c, fr) {
  for (const [u, v] of [[1, 2], [2, 1], [2, 0], [2, 2]]) if (!(await c.act.dig(fr.at(u, v)))) throw new Fail("carve", `${u},${v}`);
  for (const n of NICHES) {
    if (n.water === "top" || n.at[1] < 0) continue;
    const p = fr.at(...n.at);
    if (isObsidian(c, p) || c.cells.is(p, F.PASS)) continue;
    await stepTo(c, fr.at(n.at[0] === 0 ? 1 : 2, 0));
    if (!(await c.act.dig(p))) throw new Fail("carve", n.at.join());
  }
}

function waterInside(c, fr) {
  for (const k of Object.keys(WATER_AT)) { const p = fr.at(...WATER_AT[k]); if (isSource(c.cells.refresh(), p.x, p.y, p.z) && c.cells.name(p.x, p.y, p.z) === "water") return k; }
  return null;
}
async function takeWater(c, fr) {
  const k = waterInside(c, fr);
  if (!k) return;
  if (!inside(c, fr)) await enter(c, fr);
  const [u] = WATER_AT[k];
  for (const s of [u, 3 - u]) {
    await stepTo(c, fr.at(s, 0));
    if (await scoop(c, fr.at(...WATER_AT[k]))) return;
  }
  throw new Fail("water_stuck", k);
}
async function putWater(c, fr, k) {
  const now = waterInside(c, fr);
  if (now === k) return;
  if (now) await takeWater(c, fr);
  if (!c.inv.has("water_bucket")) throw new Fail("no_water");
  if (k === "top") for (const q of [[2, 3], [2, 4], [1, 3]]) { const p = fr.at(...q); if (!isObsidian(c, p)) { await stepTo(c, fr.at(q[0], 0)); if (!(await c.act.dig(p))) throw new Fail("carve", q.join()); } }
  const u = WATER_AT[k][0];
  for (const s of k === "top" ? [u, 3 - u] : [3 - u, u]) {
    await stepTo(c, fr.at(s, 0));
    if (await pour(c, fr.at(...WATER_AT[k]), "water_bucket")) { c.journal.note(`water ${k}`); await c.tick(k[0] === "l" ? 6 : 26); return; }
  }
  throw new Fail("water_pour", k);
}
/** Water beside or above: only then lava turns to stone the moment it lands. */
function wetTouch(c, p) {
  const C = c.cells.refresh();
  return [[0, 1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]].some(([x, y, z]) => C.at(p.x + x, p.y + y, p.z + z) & F.WATER);
}

async function cast1(c, fr, n) {
  const p = fr.at(...n.at);
  for (let k = 0; k < 5; k++) {
    if (isObsidian(c, p)) return;
    if (!c.inv.has("lava_bucket")) await fetchLava(c, fr, missing(c, fr).length);
    if (!inside(c, fr)) await enter(c, fr);
    await putWater(c, fr, n.water);
    for (const s of [n.from, 3 - n.from]) {
      await stepTo(c, fr.at(s, 0));
      if (isObsidian(c, p)) return;
      if (!c.cells.is(p, F.PASS | F.LAVA) && !(await c.act.dig(p))) throw new Fail("niche", n.at.join());
      for (let t = 0; t < 40 && !wetTouch(c, p); t += 2) await c.tick(2);
      if (!wetTouch(c, p)) continue;
      if (await pour(c, p, "lava_bucket")) break;
    }
    for (let t = 0; t < 10 && !isObsidian(c, p); t++) await c.tick();
    c.journal.log("note", { text: `frame ${n.at.join()}: ${c.cells.nameAt(p)}, ${10 - missing(c, fr).length}/10` });
  }
  if (!isObsidian(c, p)) throw new Fail("cast", `${n.at.join()} is ${c.cells.nameAt(p)}`);
}

async function light(c, fr) {
  if (!inside(c, fr)) await enter(c, fr);
  // a wall of the hiding place, or lava that landed one cell off: obsidian breaks under an iron pickaxe too, it only drops nothing
  for (const [u, v] of INSIDE) if (!c.cells.is(fr.at(u, v), F.PASS)) {
    if (isObsidian(c, fr.at(u, v))) await stepTo(c, fr.at(3 - u, 0));
    await c.act.dig(fr.at(u, v), isObsidian(c, fr.at(u, v)) ? { mustHarvest: true, tool: c.inv.find(/^(iron|stone)_pickaxe$/) } : {});
  }
  if (waterInside(c, fr) !== "top") await takeWater(c, fr);
  const wet = () => INSIDE.some(([u, v]) => c.cells.is(fr.at(u, v), F.WATER));
  for (let t = 0; t < 300 && wet(); t += 5) await c.tick(5);
  if (wet()) throw new Fail("frame_wet");
  for (let k = 0; k < 6; k++) {
    await stepTo(c, fr.at(2, 0));
    await c.act.useOn(fr.at(1, -1), { item: LIGHTER, face: new Vec3(0, 1, 0) });
    await c.tick(6);
    if (c.cells.nameAt(fr.at(1, 1)) === "nether_portal") {
      const p = fr.at(1, 0);
      c.remember({ portal: [p.x, p.y, p.z] });
      c.journal.log("note", { text: "portal lit" });
      return;
    }
  }
  throw new Fail("not_lit", INSIDE.map(([u, v]) => c.cells.nameAt(fr.at(u, v))).join());
}

/** No open water around a stand: a shaft here stays dry. */
function dryAt(C, x, y, z, r = 2) {
  for (let dx = -r; dx <= r; dx++) for (let dz = -r; dz <= r; dz++) for (let dy = 1; dy >= -2; dy--) if (C.at(x + dx, y + dy, z + dz) & F.WATER) return false;
  return true;
}
/** A puddle is stepped out of, a sea is crossed along one heading. */
async function ashore(c) {
  const C = c.cells.refresh();
  c.journal.note("water around, looking for a dry place");
  if (await c.nav.go({ done: (x, y, z) => dryAt(C, x, y, z), h: () => 0 }, { timeout: 900, soft: true, plan: { maxNodes: 15000 } })) return;
  const here = () => { const p = c.nav.feet(); return !(C.refresh().at(p.x, p.y, p.z) & F.WATER) && dryAt(C, p.x, p.y, p.z); };
  await leg(c, "land", 48, { timeout: 1600, stall: 1800, until: here });
}
