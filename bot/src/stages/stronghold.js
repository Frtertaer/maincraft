/**
 * Find the stronghold and its portal room.
 * In: overworld, eyes of ender, pickaxe, blocks, food. Out: c.memory.endPortal = {x, y, z, missing}, the ring was seen.
 * Fails: ray_unread, ambiguous, nav_*, no_masonry (nothing at the computed place), explored_out.
 */
import vec3 from "vec3";
import { Fail } from "../core/errors.js";
import { goal } from "../core/nav.js";
import { F } from "../core/cells.js";
import { anchor, decide, pickEye, throwEye } from "../end/rays.js";
import { BOAT, boatTrip, launchSpot } from "../end/boat.js";
import { Explorer } from "../end/explore.js";
import { missing, ring } from "../end/frames.js";
import { campTime, nightCamp } from "../end/camp.js";
import { ascend, openSky } from "../core/camp.js";
import { column, dry, dryNear } from "../end/ground.js";
import { seaShaft } from "../end/dive.js";
import { ensurePick, outfit, room } from "../end/kit.js";
import { daylight, kill, nearest } from "./hunt.js";
import { cook } from "./stone.js";
const { Vec3 } = vec3;

/** Blocks that only a stronghold is made of, at the place the eyes point to. */
const MASONRY = /^(infested_)?(mossy_|cracked_)?stone_bricks$|^(iron_bars|iron_door|bookshelf|stone_brick_(stairs|slab)|smooth_stone_slab|end_portal_frame)$/;
const flat = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

export default {
  name: "stronghold",
  budget: 72000,
  attempts: 8,
  done: (c) => c.dimension === "end" || !!c.memory.endPortal,
  ready: (c) => (c.dimension !== "overworld" ? "not_overworld" : !c.memory.stronghold && !c.inv.has("ender_eye") ? "no_eyes" : true),

  async run(c) {
    if (saw(c)) return;
    // the eyes are followed over the surface: from a cave it would be a tunnel of two thousand blocks
    const est0 = c.memory.stronghold;
    if ((!est0 || flat(c.nav.feet(), est0) > 130) && !openSky(c) && !(await ascend(c))) throw new Fail("no_way_up");
    if ((!est0 || flat(c.nav.feet(), est0) > 130) && campTime(c)) await nightCamp(c); // no throws and no boats in the dark
    // the way may cross a sea: the boat and the shovel are made while there is firm ground for the table
    await outfit(c);
    if (!c.memory.stronghold) await locate(c);
    const est = c.memory.stronghold;
    if (!est) return true; // one more ray
    const up = c.nav.feet().y > 50;
    if (flat(c.nav.feet(), est) > (up ? 9 : 130)) await travel(c, { x: est.x + 4, z: est.z + 4 });
    if (saw(c)) return;
    return search(c, est);
  },
};

/** The ring came into view: remember it. */
function saw(c) {
  const r = ring(c);
  if (!r) return false;
  c.remember({ endPortal: { x: r.cx, y: r.y, z: r.cz, missing: missing(c, r).length } });
  c.journal.log("end", { what: "portal_seen", ...c.memory.endPortal });
  return true;
}

// ---- where ----------------------------------------------------------------------------------------------------------

export async function locate(c) {
  const off = anchor(c.bot.registry);
  const rays = c.memory.rays ?? [];
  const last = rays.at(-1);
  const me = c.nav.feet();
  if (last && flat(me, last) < 36) {
    // step aside from the last line: 40 blocks tell neighbouring chunks apart
    const s = rays.length % 2 ? 0.8 : -0.8;
    await c.nav.go(goal.xz({ x: Math.round(last.x + (last.dx - last.dz * s) * 34), z: Math.round(last.z + (last.dz + last.dx * s) * 34) }, 6), { timeout: 1800, soft: true });
  }
  const ray = await throwEye(c);
  if (!ray) throw new Fail("ray_unread");
  if (ray.near) {
    const snap = (v) => Math.round((v - off) / 16) * 16 + off;
    c.remember({ stronghold: { x: snap(ray.last.x), z: snap(ray.last.z) }, rays: [] });
    return;
  }
  const next = [...rays, ray].slice(-4);
  const { est, list } = decide(next, off);
  c.journal.log("end", { what: "ray", n: next.length, from: [Math.round(ray.x), Math.round(ray.z)], fits: list.length, best: list.slice(0, 2).map((q) => [q.x, q.z, Math.round(q.d)]) });
  c.remember({ rays: list.length ? next : [ray] }); // no common point: the lines lead to different strongholds
  if (est) c.remember({ stronghold: est });
  await pickEye(c, ray);
  if (!est && next.length >= 4) { c.remember({ rays: [] }); throw new Fail("ambiguous"); }
}

// ---- the way --------------------------------------------------------------------------------------------------------

async function travel(c, to) {
  const target = goal.xz(to, 5);
  while (flat(c.nav.feet(), to) > 6) {
    if (campTime(c)) await nightCamp(c);
    if (meal(c)) { await dine(c); continue; }
    if (c.inv.has(BOAT) && (c.noBoatUntil ?? 0) < c.ticks && launchSpot(c)) {
      const n = await boatTrip(c, target);
      if (n < 20) c.noBoatUntil = c.ticks + 600;
      else continue;
    }
    const r = await c.nav.go(target, { timeout: 24000, stall: 2400, soft: true, until: () => campTime(c) || (c.ticks % 20 === 10 && meal(c)) || (c.ticks % 20 === 0 && c.inv.has(BOAT) && (c.noBoatUntil ?? 0) < c.ticks && bay(c, target)) });
    if (!r) throw new Fail("nav_far", `left ${Math.round(flat(c.nav.feet(), to))}`);
    if (saw(c)) return;
  }
}
/** Two thousand blocks at a run eat two full stomachs: whatever grazes by the way goes along, cooked. */
const RAW = /^(beef|porkchop|mutton|chicken|rabbit)$/;
const meal = (c) => (c.inv.foodBank() < 24 || (c.inv.foodBank() < 130 && beside(c))) && c.ticks > (c.dineAfter ?? 0) && daylight(c) && openSky(c) && (c.inv.count(RAW) >= 6 || (c.inv.has(RAW) && c.bot.food < 8) || !!nearest(c));
/** The bag is not empty yet, but this one stands by the way. */
const beside = (c) => { const p = nearest(c); return !!p && p.position.distanceTo(c.bot.entity.position) < 14; };
async function dine(c) {
  try {
    for (let k = 0; k < 6 && c.inv.count(RAW) < 6; k++) { const p = nearest(c); if (!p) break; await kill(c, p); }
    if (c.inv.has(RAW) && (c.inv.count(RAW) >= 4 || c.bot.food < 12)) await cook(c, { keep: 1 });
  } catch (e) { if (!(e instanceof Fail)) throw e; c.journal.note(`dine: ${e.reason} ${e.detail ?? ""}`); c.dineAfter = c.ticks + 400; }
  c.journal.log("end", { what: "dine", food: c.bot.food, bank: c.inv.foodBank(), raw: c.inv.count(RAW), pos: c.where() });
}
/** Open water ahead, towards the goal: worth getting the boat out. */
function bay(c, target) {
  const s = launchSpot(c);
  if (!s) return false;
  const C = c.cells;
  let n = 0;
  const dx = target.x - s.x, dz = target.z - s.z, l = Math.hypot(dx, dz) || 1;
  for (let k = 4; k <= 60; k += 4) if (C.at(Math.round(s.x + (dx / l) * k), s.y, Math.round(s.z + (dz / l) * k)) & F.WATER) n++;
  return n >= 8;
}

// ---- inside ---------------------------------------------------------------------------------------------------------

const explorers = new WeakMap();
const explorer = (c) => { let x = explorers.get(c); if (!x) explorers.set(c, (x = new Explorer(c, { home: MASONRY }))); return x; };

/** One step into what was not seen yet; false when there is nothing left to go to. */
async function advance(c, x, k, watch, found) {
  x.look();
  c.sight.scan();
  if (found()) return true;
  await ensurePick(c);
  if (c.bot.inventory.slots[45]?.name !== "shield" && c.inv.has("shield")) await c.inv.wear(); // the old one broke in a fight
  const t = x.next(c.nav.feet());
  if (k % 25 === 24) c.journal.log("end", { what: "explore", step: k + 1, air: x.air.size, pos: c.where(), to: t && [t.x, t.y, t.z], d: t?.d });
  if (!t) return false;
  if (!t.far) { if (t.d > 0) await follow(c, t.way(), watch); }
  // a part of the building with no seen way to it: dig or climb there; not reached twice is given up
  else if (!(await c.nav.go(goal.near(t, 0), { timeout: 1500, stall: 400, soft: true, until: watch, plan: { maxNodes: 40000 } }))) x.spent(t, 1);
  x.look();
  c.sight.scan();
  if (found()) return true;
  if (t.door) await openDoor(c, t.door);
  x.spent(t, t.door ? 0 : 1);
  return true;
}

/**
 * The library: its cobwebs are string for the bow, a dozen of them where spiders give one a night. In: the stronghold, the
 * portal was seen. Out: a bow, or c.memory.websDone when the whole building has no web; then archer.js goes after spiders.
 */
export const library = {
  name: "library",
  budget: 36000,
  attempts: 4,
  done: (c) => c.dimension === "end" || c.inv.has("bow") || !!c.memory.websDone,
  ready: (c) => (c.dimension !== "overworld" ? "not_overworld" : !c.memory.endPortal ? "no_portal_known" : true),
  async run(c) {
    const x = explorer(c), lost = new Set();
    await room(c, 5);
    const web = () => c.sight.known(["cobweb"], { radius: 40, limit: 1, filter: (p) => !lost.has(`${p.x},${p.y},${p.z}`) })[0];
    const watch = () => { if (c.ticks - x.lastLook >= 8) x.look(); return c.ticks % 10 === 0 && !!web(); };
    for (let k = 0; k < 400; k++) {
      if (c.inv.count("string") >= 3) {
        if (!(await c.act.make("stick", 3)) || !(await c.act.make("bow"))) throw new Fail(c.act.why ?? "craft", "bow");
        c.journal.log("end", { what: "bow", pos: c.where() });
        return;
      }
      const w = web();
      if (w) {
        const at = new Vec3(w.x, w.y, w.z), n = c.inv.count("string");
        if (!(await c.nav.go(goal.reach(w), { timeout: 900, stall: 300, soft: true })) || !(await c.act.dig(at, { mustHarvest: true }))) lost.add(`${w.x},${w.y},${w.z}`);
        await c.act.collect(at, { radius: 4, names: "string", timeout: 80 });
        c.journal.log("end", { what: "web", at: [w.x, w.y, w.z], got: c.inv.count("string") - n, string: c.inv.count("string") });
        continue;
      }
      if (!(await advance(c, x, k, watch, () => !!web()))) break;
    }
    c.journal.log("end", { what: "no_webs", rooms: x.rooms(), air: x.air.size, pos: c.where() });
    c.remember({ websDone: true });
  },
};

async function search(c, est) {
  const x = explorer(c);
  if (c.nav.feet().y < 50) x.look();
  if (x.rooms() < 6) await digIn(c, x, est);
  const watch = () => { if (c.ticks - x.lastLook >= 8) x.look(); return !!ring(c); };
  for (let k = 0; k < 400; k++) {
    if (!(await advance(c, x, k, watch, () => saw(c)))) break;
    if (c.memory.endPortal) return;
  }
  c.journal.log("end", { what: "explored", air: x.air.size, rooms: x.rooms(), pos: c.where() });
  if (await probe(c, x)) return true; // a hole opened something: the next attempt goes on from there
  // nothing behind the walls either: forget the place and ask the eyes again
  c.remember({ tries: (c.memory.tries ?? 0) + 1 });
  if (c.memory.tries >= 2) { c.remember({ stronghold: null, rays: [], tries: 0 }); explorers.delete(c); }
  x.duds.clear();
  throw new Fail("explored_out", `rooms ${x.rooms()}`);
}

/** Along the seen cells to the last of them. */
async function follow(c, trail, until) {
  let ok = true;
  for (const [i, p] of trail.entries()) {
    const last = i === trail.length - 1;
    ok = await c.nav.go(goal.near(p, last ? 0 : 1.5), { timeout: 400, stall: 200, soft: true, until, plan: { maxNodes: 12000 } });
    if (until?.()) return false;
  }
  return ok;
}

/** Dig holes at head height through blank walls until one shows a room. */
async function probe(c, x) {
  const before = x.air.size;
  for (let k = 0; k < 160; k++) {
    const w = x.walls(c.nav.feet())[0];
    if (!w) return false;
    x.holes.push(w);
    await ensurePick(c);
    if (!(await (w.way ? follow(c, w.way()) : c.nav.go(goal.at(new Vec3(w.x, w.y, w.z)), { timeout: 1500, stall: 400, soft: true, plan: { maxNodes: 40000 } })))) continue;
    for (let n = 1; n <= 4; n++) {
      const p = new Vec3(w.x + w.dx * n, w.y + 1, w.z + w.dz * n);
      if (c.cells.is(p, F.PASS)) {
        // air behind the wall: make the hole big enough to walk through
        for (let i = 1; i < n; i++) await c.act.dig(p.offset(-w.dx * i, -1, -w.dz * i));
        x.look();
        break;
      }
      if (n > 1 && !MASONRY.test(c.cells.nameAt(p))) break; // plain stone: nothing was built here
      if (!(await c.act.dig(p))) break;
      x.look();
    }
    if (x.next(c.nav.feet())) {
      c.journal.log("end", { what: "behind_wall", holes: k + 1, pos: c.where(), air: x.air.size - before });
      return true;
    }
  }
  return false;
}

async function openDoor(c, p) {
  for (const y of [p.y + 1, p.y]) await c.act.dig(new Vec3(p.x, y, p.z));
  await c.tick(2);
}

/** Sea above the stronghold: go down on the nearest shore and come under the sea bed. */
async function fromShore(c, at, inside) {
  const C = c.cells.refresh();
  const f = c.nav.feet();
  if (f.y < 45 || dry(C, at.x, at.z, 1, 3)) return;
  const plan = { weight: 1.5, maxNodes: 60000, wet: 300, swim: 60, dive: 60 };
  const way = { done: (a, b, d) => flat({ x: a, z: d }, at) < 3, h: (a, b, d) => flat({ x: a, z: d }, at) * 9 };
  const p = dryNear(c, at);
  if (!p) {
    if (await seaShaft(c, at)) {
      const y0 = c.nav.feet().y - 8;
      await c.nav.go({ done: (a, b) => b <= y0, h: (a, b) => (b - y0) * 12 }, { timeout: 1200, stall: 600, soft: true, until: inside, plan });
      await c.nav.go({ done: way.done, h: (a, b, d) => way.h(a, b, d) + Math.max(0, b - y0) * 30 }, { timeout: 6000, stall: 1200, soft: true, until: inside, plan });
    }
    return;
  }
  // the lowest sea bed on the line, with four blocks of rock over the head
  let y = 50;
  const n = Math.ceil(flat(p, at) / 3) + 1;
  for (let i = 0; i <= n; i++) { const q = column(C, Math.round(p.x + ((at.x - p.x) * i) / n), Math.round(p.z + ((at.z - p.z) * i) / n)); if (q) y = Math.min(y, q.bed - 6); }
  c.journal.log("end", { what: "shore", at: [p.x, p.y, p.z], depth: y, far: Math.round(flat(p, at)) });
  await c.nav.go(goal.near(p, 1), { timeout: 3600, stall: 900, soft: true });
  await c.nav.go({ done: (a, b, d) => b <= y && flat({ x: a, z: d }, p) < 6, h: (a, b, d) => Math.max(0, b - y) * 12 + Math.max(0, flat({ x: a, z: d }, p) - 3) * 14 }, { timeout: 3600, stall: 900, soft: true, until: inside, plan });
  await c.nav.go({ done: way.done, h: (a, b, d) => way.h(a, b, d) + Math.max(0, b - y) * 30 }, { timeout: 6000, stall: 1200, soft: true, until: inside, plan });
}

/** Straight down from the staircase chunk until there is a room to stand in. */
async function digIn(c, x, est) {
  const at = { x: est.x + 4, z: est.z + 4 };
  const low = (c.bot.game.minY ?? 0) + 12;
  const top = c.nav.feet().y - 5; // the sky and the hills are not worth remembering
  const inside = () => { if (c.nav.feet().y > top) return false; if (c.ticks - x.lastLook >= 6) x.look(); return x.rooms() >= 6; };
  const off = (a, b) => Math.max(0, Math.hypot(a - at.x, b - at.z) - 1.5);
  const down = { done: (a, y, b) => y <= low && off(a, b) < 2, h: (a, y, b) => off(a, b) * 14 + (y - low) * 12 };
  await ensurePick(c);
  await fromShore(c, at, inside);
  if (x.rooms() >= 6) return c.journal.log("end", { what: "inside", pos: c.where() });
  const r = await c.nav.go(down, { timeout: 7200, stall: 1200, soft: true, until: inside, plan: { weight: 1.5, maxNodes: 60000, wet: 300, swim: 60, dive: 60 } });
  if (x.rooms() >= 6) return c.journal.log("end", { what: "inside", pos: c.where() });
  if (r) throw new Fail("no_masonry", `at ${at.x},${at.z}`);
  throw new Fail("nav_shaft");
}
