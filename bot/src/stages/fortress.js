/**
 * Find a fortress with the eyes and a blaze spawner in it. Start: in the Nether with a pickaxe and blocks.
 * Result: c.memory.spawner, a spawner block that the bot has seen among nether bricks.
 */
import vec3 from "vec3";
import { Fail } from "../core/errors.js";
import { goal } from "../core/nav.js";
import { F } from "../core/cells.js";
import { balcony, digsLeft, emptied, gather, heed, install, ledge, leg, peek, picks, windows, roof } from "../nether/roam.js";
import { faces, hull } from "../nether/tube.js";
import { rodsLike, RODS } from "./rods.js";
const { Vec3 } = vec3;

const BRICK = ["nether_bricks", "nether_brick_fence", "nether_brick_stairs"];
/**
 * What every player of 1.16 and later knows about the map: the Nether is cut into squares of 27 chunks, each holds one fortress
 * or one bastion, and it starts within the first 23 chunks of the square. So a square where a bastion was seen is done with,
 * and four places in a square are enough to look at the whole of it.
 */
const SQUARE = 432, STOPS = [92, 276];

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
    // six hundred starts in a row without a step, until the time was up: whatever the reason, elsewhere it looks different.
    // Counted by the place and by what is known, not by the clock: a way that is not found takes a while to be not found
    const w = c.fortRun, q = m.fort, know = `${here.x},${here.z} ${q ? [q.from?.length, q.high, Object.values(q.rails ?? {}).join("+"), (q.blazes ?? []).filter((b) => b.done).length].join("/") : "-"} ${m.stops?.length ?? 0} ${m.emptyForts?.length ?? 0}`;
    const n = w?.know === know ? w.n + ((c.heat ?? -1e9) > w.t ? 0 : 1) : 0; // whoever was called away by a mob has not stood idle
    c.fortRun = { know, n, t: c.ticks };
    if (n >= 3) {
      c.journal.log("fortress", { what: "idle", n, fort: m.fort ? [m.fort.x, m.fort.y, m.fort.z] : null, hint: !!m.fortHint, blocks: c.inv.countBlocks(), digs: digsLeft(c), hp: +c.bot.health.toFixed(1), food: c.bot.food, looks: m.fort?.from?.length ?? 0, stops: m.stops?.length ?? 0, why: c.nav.last ?? null });
      if (n >= 9) {
        const to = next(c);
        c.remember({ ...(m.fort ? { emptyForts: [...(m.emptyForts ?? []), { x: m.fort.x, z: m.fort.z }], fort: null, fortHint: null } : {}), ...(to ? { stops: [...(m.stops ?? []), to.key] } : {}) });
      }
      c.nav.trip.scars = []; // places marked as dear may have walled the bot in
      if (!(await gather(c, c.inv.countBlocks() + 30))) {
        // out of here by any way that there is, then up into the solid rock under the roof
        await c.nav.go(goal.away([{ x: here.x, z: here.z }], 12), { mode: n % 2 ? "walk" : "mole", timeout: 900, stall: 400, soft: true, plan: { minY: Math.min(33, here.y), maxY: 118, maxDrop: 3, maxNodes: 60000 } });
      }
      const at = m.fort ?? next(c);
      if (at) await leg(c, roof(goal.xz(at, 28)), { mode: "mole", timeout: 1500, rock: true, plan: { cave: 20, openAir: 45 } });
    }
    await picks(c);
    look(c);
    if (spawner(c)) return true;
    const bricks = c.sight.known(BRICK, { limit: 4000, filter: (p) => !(m.emptyForts ?? []).some((f) => Math.hypot(f.x - p.x, f.z - p.z) < 130) });
    if (bricks.length >= 6) return inspect(c, bricks);
    if (m.fort) { // the bricks were seen before a break: back to them
      const y = m.fort.y ?? 66;
      if (Math.hypot(here.x - m.fort.x, here.z - m.fort.z) > 34) return leg(c, goal.near(new Vec3(m.fort.x, y, m.fort.z), 24), { timeout: 2500 });
      return inspect(c, [{ x: m.fort.x, y, z: m.fort.z }, ...bricks]);
    }
    if (m.fortHint && emptied(m, m.fortHint)) c.remember({ fortHint: null });
    if (m.fortHint) return inspect(c, [m.fortHint, ...bricks]);
    return explore(c);
  },
};

/** A wide look around: the common scan sees 64 blocks and runs once a second. */
const CAGE = new Set(["spawner"]);
const FENCE = new Set(["nether_brick_fence"]);
const SIGNS = new Set([...BRICK, "polished_blackstone_bricks", "gilded_blackstone"]);
function look(c) {
  c.sight.scan({ range: 96, rays: 60, only: CAGE }); // one block among thousands of bricks needs its own turn
  c.sight.scan({ range: 96, rays: 160, only: FENCE });
  c.sight.scan({ range: 96, rays: 700, only: SIGNS });
  const met = (c.metBlazes ??= new Set());
  for (const e of Object.values(c.bot.entities)) if (e.name === "blaze" && !met.has(e.id) && c.survive.canSee(e)) { met.add(e.id); heed(c, e.position); }
  // blazes and wither skeletons live nowhere else
  if (c.memory.fort || c.memory.fortHint) return;
  const e = Object.values(c.bot.entities).find((q) => /^(blaze|wither_skeleton)$/.test(q.name ?? "") && c.survive.canSee(q));
  if (e && !emptied(c.memory, e.position)) c.remember({ fortHint: { x: Math.floor(e.position.x), y: Math.floor(e.position.y), z: Math.floor(e.position.z) } });
}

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
  if (!m.fort) { c.remember({ fort: { x: bricks[0].x, y: bricks[0].y, z: bricks[0].z, from: [] } }); c.journal.log("fortress", { what: "seen", at: [bricks[0].x, bricks[0].y, bricks[0].z], from: c.where() }); }
  const from = m.fort.from;
  const me = c.nav.feet();
  // every alarm starts this anew: sixteen alarms at one place were sixteen looks, and a fortress was given up after ten real ones
  if (!from.some((q) => !q.seen && dist(q, me) < 3)) from.push({ x: me.x, y: me.y, z: me.z });
  c.remember({ fort: m.fort });
  const fresh = (p) => Math.min(...from.map((q) => Math.hypot(p.x - q.x, (p.y - q.y) * 0.4, p.z - q.z))); // the piers go down to the sea: a look at each height of the same place is a waste
  // several places at once: the nearest by the look of it may hang over an abyss
  const pick = (list, gap) => {
    const rated = list.map((p) => ({ p, f: fresh(p) })).filter((q) => q.f >= gap).map(({ p, f }) => ({ p, s: f - Math.hypot(p.x - me.x, p.z - me.z) * 0.6 })).sort((a, b) => b.s - a.s);
    const out = [];
    for (const { p } of rated) { if (out.length === 10) break; if (!out.some((q) => Math.hypot(q.x - p.x, q.z - p.z) < 10)) out.push(p); }
    return out;
  };
  const near = (list, gap) => list.filter((p) => fresh(p) >= gap).sort((p, q) => dist(p, me) - dist(q, me)).slice(0, 12);
  // order: where several blazes were seen or heard (a single one may have wandered off from anywhere, the fortress itself
  // breeds them too); one look at the whole from a height; from the middle of the walks, longest view first; along the walls
  let gap = 0, how = "blaze";
  const voices = (m.fort.blazes ?? []).filter((q) => !q.done);
  const crowd = (q) => m.fort.blazes.filter((o) => dist(o, q) < 13).length;
  const closest = (list) => list.sort((p, q) => dist(p, me) - dist(q, me)).slice(0, 1);
  let goals = [];
  // a railing under the open sky stands only round the cage: up to a place from which its floor is seen, or right to it
  const cage = thrones(c).filter((q) => ((m.fort.rails ??= {})[q.key] ?? 0) < 3).sort((p, q) => dist(p, me) - dist(q, me))[0];
  if (cage) {
    const n = (m.fort.rails[cage.key] = (m.fort.rails[cage.key] ?? 0) + 1);
    const floor = [];
    for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) floor.push({ x: cage.x + dx, y: cage.y - 1, z: cage.z + dz });
    if (n <= 2) goals = await overlook(c, floor);
    how = goals.length ? "above" : "rail";
    if (!goals.length) goals = [cage];
    c.journal.log("fortress", { what: "rail", at: [cage.x, cage.y, cage.z], fences: cage.n, how });
  }
  if (!goals.length) goals = closest(voices.filter((q) => crowd(q) >= 3));
  // from above the cage is seen best, and nobody up there shoots: as long as a balcony shows bricks that were not looked at yet
  if (!goals.length && (m.fort.high ?? 0) < 7 && (goals = await overlook(c, bricks.filter((p) => fresh(p) >= 24))).length) { how = "above"; m.fort.high = (m.fort.high ?? 0) + 1; }
  if (!goals.length && from.length <= 2 && (goals = pick(bricks, 34)).length) { gap = 30; how = "high"; }
  if (!goals.length && (goals = walks(bricks, from, me)).length) how = "walk";
  if (!goals.length) for (gap of [22, 14]) { how = "along"; goals = near(bricks, gap); if (goals.length) break; }
  if (!goals.length && (goals = closest(voices)).length) how = "blaze";
  if (!goals.length) {
    how = "ring";
    // nothing new in sight: go round the seen part, near ring first
    const mx = bricks.reduce((q, b) => q + b.x, 0) / bricks.length, mz = bricks.reduce((q, b) => q + b.z, 0) / bricks.length;
    const ring = [];
    for (const r of [34, 68]) for (let k = 0; k < 8; k++) ring.push({ x: Math.round(mx + r * Math.cos((k * Math.PI) / 4)), y: bricks[0].y, z: Math.round(mz + r * Math.sin((k * Math.PI) / 4)), r });
    const next = ring.filter((p) => from.every((q) => Math.hypot(p.x - q.x, p.z - q.z) > 18)).sort((a, b) => a.r - b.r || Math.hypot(a.x - me.x, a.z - me.z) - Math.hypot(b.x - me.x, b.z - me.z))[0];
    if (next) goals.push(next);
  }
  if (!goals.length || from.filter((q) => !q.seen).length > 60) {
    c.journal.log("fortress", { what: "empty", looks: from.filter((q) => !q.seen).length });
    c.remember({ emptyForts: [...(m.emptyForts ?? []), { x: m.fort.x, z: m.fort.z }], fort: null, fortHint: null });
    return true;
  }
  // the same place four times over and an alarm each time: somebody guards that way, the rest of the fortress is looked at first
  if (how !== "blaze") {
    const a = goals[0], key = `${how} ${Math.round(a.x / 8)},${Math.round(a.z / 8)}`, tried = (m.fort.tried ??= {});
    if ((tried[key] = (tried[key] ?? 0) + 1) > 4) { from.push({ x: a.x, y: a.y, z: a.z }); c.remember({ fort: m.fort }); return true; }
  }
  let lastLook = 0;
  const found = () => { if (c.ticks - lastLook >= 15) { lastLook = c.ticks; look(c); } return c.sight.known("spawner").some((q) => bricksAround(c, q) >= 12); };
  // a cage in the open is seen from a ledge above it; one that is walled in by rock only through a hole beside it
  const target = how === "above" ? goal.any(goals.map((p) => goal.at(new Vec3(p.x, p.y, p.z)))) : how === "high" ? vantage(c, goals, from, gap) : how === "walk" ? goal.any(goals.map((p) => goal.at(new Vec3(p.x, p.y + 1, p.z)))) : goal.any(goals.map((p) => goal.near(new Vec3(p.x, p.y, p.z), how === "blaze" ? 4 : how === "rail" ? 5 : 8)));
  // counted before the way: an alarm on it ends this run, and one went to the same blaze twenty times
  if (how === "blaze") { goals[0].tries = (goals[0].tries ?? 0) + 1; goals[0].done = goals[0].tries >= 4; c.remember({ fort: m.fort }); }
  const ok = await leg(c, target, how === "above" ? { timeout: 2200, until: found, rock: true, plan: { cave: 20, openAir: 45, weight: 1.6 } } : { timeout: 1500, until: found });
  if (how === "above" && ok && !found()) {
    for (let t = 0; t < 400 && c.sight.prepare(96); t++) await c.tick();
    await balcony(c, () => { lastLook = -99; return found(); });
    // what is seen from up here is looked at: the next balcony is for the rest
    const eye = c.act.eye();
    for (const p of bricks) if (fresh(p) >= 16 && Math.hypot(p.x - eye.x, p.z - eye.z) < 60 && clear(c.cells, eye, p)) from.push({ x: p.x, y: p.y, z: p.z, seen: true });
    c.remember({ fort: m.fort });
  }
  // the next way is thought over behind walls: up here every blaze within fifty blocks has a clear view
  if (how === "above" && faces(c).length && c.inv.countBlocks() >= 6 && Object.values(c.bot.entities).some((e) => /^(blaze|ghast)$/.test(e.name ?? "") && e.isValid && e.position.distanceTo(c.bot.entity.position) < 64 && c.survive.canSee(e))) await hull(c);
  const again = () => { lastLook = -99; return found(); };
  if (!found() && how === "high" && !(m.fort.blazes ?? []).length) await balcony(c, again); // not under fire
  if (!found() && how !== "above") await peek(c, again, windows(c, how === "high" ? {} : { rock: 4, min: how === "walk" ? 5 : 3 }));
  if (how === "blaze") goals[0].done = ok || goals[0].tries >= 2;
  c.journal.log("fortress", { what: "look", from: c.where(), how, ok, bricks: bricks.length, gap, cage: found() });
  if (!ok && c.nav.feet().distanceTo(me) < 5) for (const p of goals) from.push({ x: p.x, y: p.y, z: p.z }); // cannot get there: do not ask again
  return true;
}

/**
 * The cage stands on a small platform at the end of a walk, with a railing on three sides. Fences elsewhere in a fortress have a
 * wall above them or stand one by one between battlements; three in a row under the open air are the railing.
 */
function thrones(c) {
  const C = c.cells.refresh();
  const list = c.sight.known("nether_brick_fence", { limit: 3000, filter: (p) => !(c.memory.emptyForts ?? []).some((f) => Math.hypot(f.x - p.x, f.z - p.z) < 130) });
  const all = new Set(list.map((p) => `${p.x},${p.y},${p.z}`));
  const groups = [];
  for (const p of list) {
    if (!(C.at(p.x, p.y + 1, p.z) & F.PASS) || ![[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dz]) => all.has(`${p.x + dx},${p.y},${p.z + dz}`))) continue;
    const g = groups.find((q) => q.some((o) => Math.hypot(o.x - p.x, o.z - p.z) < 5 && Math.abs(o.y - p.y) < 4));
    if (g) g.push(p); else groups.push([p]);
  }
  return groups.filter((g) => g.length >= 3).map((g) => {
    const mid = (k) => Math.round((Math.min(...g.map((p) => p[k])) + Math.max(...g.map((p) => p[k]))) / 2);
    const q = { x: mid("x"), y: Math.min(...g.map((p) => p.y)), z: mid("z"), n: g.length };
    q.key = `${Math.round(q.x / 8)},${Math.round(q.z / 8)}`;
    return q;
  });
}

/** Is there nothing but air between two points? */
function clear(C, a, b) {
  const dx = b.x + 0.5 - a.x, dy = b.y + 1.4 - a.y, dz = b.z + 0.5 - a.z, n = Math.ceil(Math.hypot(dx, dy, dz) / 0.7);
  for (let k = 1; k < n; k++) if (!(C.at(Math.floor(a.x + (dx * k) / n), Math.floor(a.y + (dy * k) / n), Math.floor(a.z + (dz * k) / n)) & F.PASS)) return false;
  return true;
}

/** Edges of the rock high over the bricks from which most of the ones not looked at yet lie in the open. */
async function overlook(c, bricks) {
  if (bricks.length < 4) return [];
  const C = c.cells.refresh(), me = c.nav.feet();
  const top = bricks.filter((p) => C.at(p.x, p.y + 1, p.z) & F.PASS);
  if (top.length < 4) return [];
  const sample = [];
  for (let k = 0; k < 40; k++) sample.push(top[Math.floor((k * top.length) / 40)]);
  const near = sample.sort((a, b) => dist(a, me) - dist(b, me))[Math.floor(sample.length / 3)];
  const list = [];
  let slice = performance.now();
  for (let dx = -45; dx <= 45; dx += 3) {
    for (let dz = -45; dz <= 45; dz += 3) for (let y = Math.max(near.y + 7, 60); y <= 104; y += 3) {
      const x = near.x + dx, z = near.z + dz;
      if (!(C.at(x, y - 1, z) & F.STAND) || !(C.at(x, y, z) & (F.DIG | F.PASS)) || C.at(x, y, z) & F.LAVA) continue;
      for (const s of ledge(C, x, y, z)) {
        const eye = { x: x + 0.5 + s.dx * (s.n + 0.6), y: y + 1.6, z: z + 0.5 + s.dz * (s.n + 0.6) };
        let n = 0;
        for (const p of sample) if (Math.hypot(p.x - eye.x, p.y - eye.y, p.z - eye.z) < 70 && clear(C, eye, p)) n++;
        if (n >= 5) list.push({ x, y, z, s: n - Math.hypot(x - me.x, z - me.z) * 0.12 - Math.abs(y - me.y) * 0.12 });
      }
    }
    if (performance.now() - slice > 12) { await c.tick(); C.refresh(); slice = performance.now(); }
  }
  return list.sort((a, b) => b.s - a.s).slice(0, 6);
}

/**
 * Places on the walks from which much of them is seen: a hut of the bot's own blocks with a hole on each side. The cage
 * stands at the end of a branch, a few steps over the floor, in line with the walk. Only floors that were seen count.
 */
function walks(bricks, from, me) {
  const floor = new Set(), all = new Set(bricks.map((p) => `${p.x},${p.y},${p.z}`));
  for (const p of bricks) if (!all.has(`${p.x},${p.y + 1},${p.z}`)) floor.add(`${p.x},${p.y},${p.z}`);
  const run = (p, dx, dz) => { let n = 0, miss = 0; for (let k = 1; k <= 40 && miss < 3; k++) if (floor.has(`${p.x + dx * k},${p.y},${p.z + dz * k}`)) { n = k; miss = 0; } else miss++; return n; };
  const out = [];
  for (const p of bricks) {
    if (!floor.has(`${p.x},${p.y},${p.z}`) || from.some((q) => Math.hypot(p.x - q.x, p.z - q.z) < 15 && Math.abs(p.y - q.y) < 9)) continue;
    const r = [run(p, 1, 0), run(p, -1, 0), run(p, 0, 1), run(p, 0, -1)];
    if (Math.min(...r) < 1 || Math.max(r[0] + r[1], r[2] + r[3]) < 9) continue; // the middle of a walk, not its edge
    out.push({ p, s: r[0] + r[1] + r[2] + r[3] - dist(p, me) * 0.7 });
  }
  return out.sort((a, b) => b.s - a.s).slice(0, 4).map((q) => q.p);
}

/** Cells at the edge of open space, higher than the bricks and not far from them. */
function vantage(c, places, from, gap) {
  const C = c.cells.refresh();
  const flat = (x, z, p) => Math.max(0, Math.hypot(x - p.x, z - p.z) - 20) * 3.6;
  return {
    h: (x, y, z) => Math.min(...places.map((p) => flat(x, z, p) + Math.max(0, p.y + 5 - y) * 5)),
    done: (x, y, z) => places.some((p) => { const d = Math.hypot(x - p.x, z - p.z); return y >= p.y + 5 && y <= p.y + 40 && d <= 26 && d >= (y - p.y) * 0.3; }) && from.every((q) => Math.hypot(x - q.x, y - q.y, z - q.z) >= gap) && ledge(C, x, y, z).length > 0,
  };
}

const dist = (p, q) => Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z);

/** Which square a building seen at this place belongs to: it may reach a little over the border it stands by. */
const square = (v) => Math.floor((v + 32) / SQUARE);

/** Squares taken by a bastion. A ruined portal has a few of the same bricks, but also obsidian; gilded ones only a bastion has. */
function bastions(c) {
  const m = c.memory;
  const gilded = c.sight.known("gilded_blackstone", { limit: 200 });
  const walls = c.sight.known("polished_blackstone_bricks", { limit: 4000 });
  const count = new Map();
  for (const p of walls) { const k = `${square(p.x)},${square(p.z)}`; count.set(k, (count.get(k) ?? 0) + 1); }
  for (const p of gilded) { const k = `${square(p.x)},${square(p.z)}`; count.set(k, (count.get(k) ?? 0) + 60); }
  const done = new Set(m.bastions ?? []);
  for (const [k, n] of count) if (n >= 60 && !done.has(k)) { done.add(k); c.remember({ bastions: [...done] }); c.journal.log("fortress", { what: "bastion", square: k, bricks: n, from: c.where() }); }
  return done;
}

/** The next place to look from: the nearest stop of a square that may still hold a fortress. */
function next(c) {
  const m = c.memory, me = c.nav.feet(), home = m.netherHome;
  const been = new Set(m.stops ?? []);
  const taken = bastions(c);
  for (const f of m.emptyForts ?? []) taken.add(`${square(f.x)},${square(f.z)}`);
  let best = null;
  const X = Math.floor(me.x / SQUARE), Z = Math.floor(me.z / SQUARE);
  for (let i = X - 3; i <= X + 3; i++) for (let k = Z - 3; k <= Z + 3; k++) {
    if (taken.has(`${i},${k}`)) continue;
    for (const a of STOPS) for (const b of STOPS) {
      const x = i * SQUARE + a, z = k * SQUARE + b, key = `${x},${z}`;
      if (been.has(key)) continue;
      const s = Math.hypot(x - me.x, z - me.z) + 0.25 * Math.hypot(x - home.x, z - home.z);
      if (!best || s < best.s) best = { x, z, key, s };
    }
  }
  return best;
}

/**
 * No bricks in sight: from stop to stop, square after square, under the very roof of the Nether. Up there the rock is solid: no
 * bridges, no ghasts, no lava lakes, and one iron or stone blow a block. To look around the bot comes down to the ceiling of the
 * nearest cave, and from there it sees more than from any tunnel at the height of the fortress.
 */
const GLANCE = 84; // blocks between two looks on the way
async function explore(c) {
  const m = c.memory;
  const to = next(c);
  if (!to || (m.stops?.length ?? 0) > 70) throw new Fail("no_fortress");
  const me = c.nav.feet();
  let last = 0;
  // a bastion on the way changes the plan
  const taken = (m.bastions ?? []).length;
  const seen = () => { if (c.ticks - last >= 20) { last = c.ticks; look(c); if (bastions(c).size > taken) return true; } return c.sight.known(BRICK, { limit: 12, filter: (p) => !(m.emptyForts ?? []).some((f) => Math.hypot(f.x - p.x, f.z - p.z) < 130) }).length >= 6 || !!m.fortHint; };
  const fresh = () => { last = -99; return seen(); };
  const far = (p, q) => Math.hypot(p.x - (q?.x ?? 1e9), p.z - (q?.z ?? 1e9));
  const due = () => c.bot.entity.onGround && far(c.nav.feet(), c.looked) >= GLANCE;
  const ok = due() || (await leg(c, roof(goal.xz(to, 20)), { timeout: 2400, until: () => seen() || due(), rock: true, plan: { cave: 20, openAir: 45 } }));
  const now = c.nav.feet();
  const there = far(now, to) <= 26;
  if (!seen() && (due() || (there && far(now, c.looked) > 20))) {
    const saw = await skylight(c, fresh);
    c.looked = { x: now.x, z: now.z };
    if (!saw && !there) return true;
  }
  if (c.legKey !== to.key) { c.legKey = to.key; c.legTicks = 0; }
  c.legTicks = (c.legTicks ?? 0) + (far(now, me) < 24 ? 1 : 0);
  if (seen() || there || c.legTicks >= 5) {
    if (!seen()) c.remember({ stops: [...(m.stops ?? []), to.key] });
    c.legTicks = 0;
  }
  if (!ok) c.journal.log("fortress", { what: "leg", n: m.stops?.length ?? 0, to: [to.x, to.z], left: Math.round(far(now, to)) });
  return true;
}

/** Down to the ceiling of a cave with a wide view and out to its edge for one look. True when there was something to see. */
async function skylight(c, seen) {
  const C = c.cells.refresh(), f = c.nav.feet(), t0 = c.ticks;
  // rays from the edge: twelve ways round, level and down; a pocket in the rock shows nothing
  const wide = (x, y, z, side) => {
    let sum = 0;
    for (const a of [-1.2, -0.6, 0, 0.6, 1.2]) for (const d of [0, 0.35, 0.8]) {
      const yaw = Math.atan2(side.dz, side.dx) + a, X = Math.cos(yaw), Z = Math.sin(yaw);
      let k = 1;
      for (; k < 56; k += 1.5) if (!(C.at(Math.floor(x + 0.5 + side.dx * (side.n + 0.6) + X * k), Math.floor(y + 1.6 - d * k), Math.floor(z + 0.5 + side.dz * (side.n + 0.6) + Z * k)) & F.PASS)) break;
      sum += k;
    }
    return sum / 15;
  };
  // every second cell within forty blocks where a bot could stand in the rock a step from open depth
  const list = [];
  let slice = performance.now();
  for (let dx = -40; dx <= 40; dx += 2) {
    for (let dz = -40; dz <= 40; dz += 2) {
      if (Math.hypot(dx, dz) > 40) continue;
      for (let y = 104; y >= 64; y -= 2) {
        const x = f.x + dx, z = f.z + dz;
        if (!(C.at(x, y - 1, z) & F.STAND) || !(C.at(x, y, z) & (F.DIG | F.PASS)) || C.at(x, y, z) & F.LAVA) continue;
        for (const s of ledge(C, x, y, z)) { const w = wide(x, y, z, s); if (w >= 13) list.push({ x, y, z, s: w - Math.hypot(dx, dz) * 0.3 - Math.abs(f.y - y) * 0.35 }); }
      }
    }
    if (performance.now() - slice > 12) { await c.tick(); C.refresh(); slice = performance.now(); }
  }
  list.sort((a, b) => b.s - a.s);
  const ok = !!list.length && !!(await leg(c, goal.any(list.slice(0, 8).map((q) => goal.at(new Vec3(q.x, q.y, q.z)))), { timeout: 2000, until: seen, rock: true, plan: { weight: 1.6 } }));
  for (let t = 0; t < 400 && c.sight.prepare(96); t++) await c.tick();
  if (ok && !seen()) await balcony(c, seen);
  const saw = seen();
  c.journal.log("fortress", { what: "skylight", ok, saw, places: list.length, from: c.where(), ticks: c.ticks - t0 });
  return saw;
}
