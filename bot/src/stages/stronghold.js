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
import { BOAT, boatTrip, ensureBoat, launchSpot } from "../end/boat.js";
import { Explorer } from "../end/explore.js";
import { missing, ring } from "../end/frames.js";
import { nightCamp, isNight } from "../end/camp.js";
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
    // the way may cross a sea: the boat is made while there is firm ground for the table
    if (!c.inv.has(BOAT) && c.nav.feet().y > 50 && c.bot.entity.onGround && !c.bot.entity.isInWater && (c.boatTry ?? -1e9) < c.ticks - 6000) { c.boatTry = c.ticks; await ensureBoat(c); }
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

async function locate(c) {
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
    if (isNight(c) && c.nav.feet().y > 50 && !c.bot.entity.isInWater) await nightCamp(c);
    if (c.inv.has(BOAT) && (c.noBoatUntil ?? 0) < c.ticks && launchSpot(c)) {
      const n = await boatTrip(c, target);
      if (n < 20) c.noBoatUntil = c.ticks + 600;
      else continue;
    }
    const r = await c.nav.go(target, { timeout: 24000, stall: 2400, soft: true, until: () => (isNight(c) && !c.bot.entity.isInWater) || (c.ticks % 20 === 0 && c.inv.has(BOAT) && (c.noBoatUntil ?? 0) < c.ticks && bay(c, target)) });
    if (!r) throw new Fail("nav_far", `left ${Math.round(flat(c.nav.feet(), to))}`);
    if (saw(c)) return;
  }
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

async function search(c, est) {
  const x = explorer(c);
  if (c.nav.feet().y < 50) x.look();
  if (x.rooms() < 6) await digIn(c, x, est);
  const watch = () => { if (c.ticks - x.lastLook >= 8) x.look(); return !!ring(c); };
  for (let k = 0; k < 400; k++) {
    x.look();
    c.sight.scan();
    if (saw(c)) return;
    const f = c.nav.feet();
    const t = x.next(f);
    if (k % 25 === 24) c.journal.log("end", { what: "explore", step: k + 1, air: x.air.size, pos: c.where(), to: t && [t.x, t.y, t.z], d: t?.d });
    if (!t) {
      // a floor in sight with no walkable way to it: dig or climb down there
      const isle = x.islands(f)[0];
      if (!isle) break;
      x.gaveUp(isle);
      await c.nav.go(goal.near(isle, 0), { timeout: 900, stall: 300, soft: true, until: () => saw(c), plan: { maxNodes: 30000 } });
      continue;
    }
    if (t.d > 0) await follow(c, t.way(), watch);
    x.look();
    c.sight.scan();
    if (saw(c)) return;
    if (t.door) await openDoor(c, t.door);
    x.spent(t, t.door ? 0 : 1);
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
    if (!(await follow(c, x.route(w)))) continue;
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

/** Straight down from the staircase chunk until there is a room to stand in. */
async function digIn(c, x, est) {
  const at = { x: est.x + 4, z: est.z + 4 };
  const low = (c.bot.game.minY ?? 0) + 12;
  const top = c.nav.feet().y - 5; // the sky and the hills are not worth remembering
  const inside = () => { if (c.nav.feet().y > top) return false; if (c.ticks - x.lastLook >= 6) x.look(); return x.rooms() >= 6; };
  const off = (a, b) => Math.max(0, Math.hypot(a - at.x, b - at.z) - 1.5);
  const down = { done: (a, y, b) => y <= low && off(a, b) < 2, h: (a, y, b) => off(a, b) * 14 + (y - low) * 12 };
  const r = await c.nav.go(down, { timeout: 7200, stall: 1200, soft: true, until: inside, plan: { weight: 1.5, maxNodes: 60000, wet: 300, swim: 60, dive: 60 } });
  if (x.rooms() >= 6) return c.journal.log("end", { what: "inside", pos: c.where() });
  if (r) throw new Fail("no_masonry", `at ${at.x},${at.z}`);
  throw new Fail("nav_shaft");
}
