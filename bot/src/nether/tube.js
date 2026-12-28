/**
 * A tunnel that goes on where the rock ends. Over a drop or lava every step gets rails: a block on each side at the height of
 * the feet, a blow does not throw the bot over that. While blazes see it, the cell gets its walls and its roof as well, so
 * nothing sees the bot but through the front. Works as two hooks of the walker (before and after a step).
 */
import vec3 from "vec3";
import { F } from "../core/cells.js";
import { M } from "../nav/astar.js";
import { HARD, TOOLSTONE } from "../core/inv.js";
import { canMakePick, digsLeft, parry } from "./roam.js";
const { Vec3 } = vec3;
const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const OPEN = F.PASS | F.LOW | F.LAVA | F.REPL; // fire in the next cell is a hole in the wall like any other: one run died behind it, three hits through the flames

/** Ticks since a blaze lit up, 0 when it is dark. It burns for three seconds before it shoots. */
export function burning(c, e) {
  c.lit ??= new Map();
  if (!(Number(e.metadata?.[16] ?? 0) & 1)) { c.lit.delete(e.id); return 0; }
  if (!c.lit.has(e.id)) c.lit.set(e.id, c.ticks);
  return c.ticks - c.lit.get(e.id) + 1;
}
const blazes = (c, r) => Object.values(c.bot.entities).filter((e) => e.name === "blaze" && e.isValid && e.position.distanceTo(c.bot.entity.position) < r);
/** Somebody is about to shoot at us, or a shot is already in the air. */
export function volley(c) {
  if (blazes(c, 48).some((e) => burning(c, e) > 20 && c.survive.canSee(e))) return true;
  const me = c.bot.entity.position;
  return Object.values(c.bot.entities).some((e) => /fireball$/.test(e.name ?? "") && e.position.distanceTo(me) < 22 && (!e.velocity || (me.x - e.position.x) * e.velocity.x + (me.y - e.position.y) * e.velocity.y + (me.z - e.position.z) * e.velocity.z >= 0));
}

/** The first ball of a volley leaves in half a second, or is already on its way. */
export function imminent(c) {
  if (blazes(c, 48).some((e) => burning(c, e) > 46 && c.survive.canSee(e))) return true;
  const me = c.bot.entity.position;
  return Object.values(c.bot.entities).some((e) => e.name === "small_fireball" && e.position.distanceTo(me) < 14 && (!e.velocity || (me.x - e.position.x) * e.velocity.x + (me.y - e.position.y) * e.velocity.y + (me.z - e.position.z) * e.velocity.z > 0));
}

/** Open cells around the cell `f`: sides at both heights and the one over the head. */
export function faces(c, f = c.nav.feet(), keep = []) {
  const C = c.cells.refresh();
  const skip = new Set(keep.map((k) => k.join()));
  const out = [];
  for (const [dx, dz] of SIDES) for (const y of [f.y, f.y + 1]) if (C.at(f.x + dx, y, f.z + dz) & OPEN && !skip.has(`${f.x + dx},${y},${f.z + dz}`)) out.push(new Vec3(f.x + dx, y, f.z + dz));
  if (C.at(f.x, f.y + 2, f.z) & OPEN && !skip.has(`${f.x},${f.y + 2},${f.z}`)) out.push(new Vec3(f.x, f.y + 2, f.z));
  return out;
}

/** Close them, the side of the nearest enemy first. True when nothing is left open. */
export async function hull(c, keep = [], at = null) {
  const { act, nav, bot, survive } = c;
  // the stone kept for tools is of no use to a dead bot: one stood in the open with a stack of it, shot at from afar, and had "no blocks" for a wall
  if (!c.inv.countBlocks() && c.dimension === "nether") c.spend4life = c.ticks + 200;
  if (!c.inv.countBlocks()) return faces(c, nav.feet(), keep).length === 0;
  const was = survive.enabled;
  survive.enabled = false; // a half built wall is worse than a late answer
  try {
    nav.halt();
    for (let t = 0; t < 8 && !bot.entity.onGround; t++) await c.tick();
    let f = nav.feet();
    // at a run the body slides on into the next cell: the walls belong to the cell of the step, or they stand in the way
    if (at && (f.x !== at.x || f.z !== at.z)) {
      if (f.y !== at.y || !(await nav.trip.walker.center(at.x, at.z, 0.19, 30))) return false;
      f = nav.feet();
      if (f.x !== at.x || f.z !== at.z) return false;
    }
    let list = faces(c, f, keep);
    if (!list.length) return true;
    const p = bot.entity.position;
    if (Math.max(Math.abs(p.x - f.x - 0.5), Math.abs(p.z - f.z - 0.5)) > 0.19) await nav.center();
    const foe = Object.values(bot.entities).filter((e) => /^(blaze|ghast|skeleton|piglin|hoglin|wither_skeleton|piglin_brute|magma_cube)$/.test(e.name ?? "") && e.isValid).sort((a, b) => a.position.distanceTo(p) - b.position.distanceTo(p))[0]?.position;
    // feet before head: the upper block leans on the lower one
    const rank = (q) => (foe ? -((q.x - f.x) * Math.sign(foe.x - p.x) * Math.min(3, Math.abs(foe.x - p.x)) + (q.z - f.z) * Math.sign(foe.z - p.z) * Math.min(3, Math.abs(foe.z - p.z))) : 0) + (q.y - f.y) * 0.01 + (q.y === f.y + 2 ? 1 : 0);
    list.sort((a, b) => rank(a) - rank(b));
    for (const q of list) {
      if (list.length > 2 && imminent(c)) return false; // no time for walls: the shield first
      if (!(c.cells.refresh().at(q.x, q.y, q.z) & OPEN)) continue;
      if (await act.place(q, { tries: 1 })) continue;
      if (q.y === f.y) await nav.plug(q); // over a drop: lay its foot first
    }
    list = faces(c, f, keep);
    for (const q of list) if (q.y < f.y + 2) await act.place(q, { tries: 2 });
    const top = new Vec3(f.x, f.y + 2, f.z);
    if (list.some((q) => q.y === top.y) && !(await act.place(top, { tries: 1 }))) {
      // open sky: a block on top of one wall, put there in a jump, then the roof leans on it
      for (const [dx, dz] of SIDES) {
        if (c.cells.refresh().at(f.x + dx, f.y + 1, f.z + dz) & (OPEN | F.LAVA) || !(await act.placeInJump(top.offset(dx, 0, dz)))) continue;
        await act.place(top, { tries: 2 });
        break;
      }
    }
    list = faces(c, f, keep);
    if (list.length) c.journal.log("survive", { what: "hull", left: list.map((q) => `${[q.x - f.x, q.y - f.y, q.z - f.z].join("/")}:${c.cells.name(q.x, q.y, q.z)}`).join(" "), blocks: c.inv.countBlocks(), at: c.where() });
    return list.length === 0;
  } finally { survive.enabled = was; }
}

/** Is there a fall or lava beside the cell (next to it, one step out)? */
function brink(C, x, y, z) {
  if (C.at(x, y, z) & F.LAVA) return true;
  if (!(C.at(x, y, z) & OPEN)) return false;
  for (let d = 1; d <= 4; d++) { const q = C.at(x, y - d, z); if (q & F.LAVA) return true; if (!(q & OPEN)) return false; }
  return true;
}
/** Blocks at the height of the feet on the sides where a blow would throw the bot down. */
async function rails(c, b, keep) {
  const { act, nav, bot, survive } = c;
  const C = c.cells.refresh();
  const skip = new Set(keep.map((k) => k.join()));
  const list = SIDES.map(([dx, dz]) => new Vec3(b.x + dx, b.y, b.z + dz)).filter((q) => !skip.has(`${q.x},${q.y},${q.z}`) && brink(C, q.x, q.y, q.z));
  if (!list.length) return;
  const was = survive.enabled;
  survive.enabled = false;
  try {
    nav.halt();
    const f = nav.feet();
    if ((f.x !== b.x || f.z !== b.z) && (f.y !== b.y || !(await nav.trip.walker.center(b.x, b.z, 0.19, 30)))) return;
    for (const q of list) if (!(await act.place(q, { tries: 1 })) && (await act.place(q.offset(0, -1, 0), { tries: 1 }))) await act.place(q, { tries: 1 });
  } finally { survive.enabled = was; }
}
/** Blazes that see us now or did a moment ago. */
export function watched(c) {
  if (blazes(c, 48).some((e) => c.survive.canSee(e))) c.watchedAt = c.ticks;
  return c.ticks - (c.watchedAt ?? -1e9) < 160;
}

/** Shut the cell and sit out the volley. */
export async function shut(c, max = 170) {
  const ok = await hull(c);
  if (!ok) return false;
  for (let t = 0, calm = 0; t < max && calm < 8; t++) { calm = blazes(c, 48).some((e) => burning(c, e) > 0) ? 0 : calm + 1; await c.tick(); }
  return true;
}

/**
 * A blaze that lost sight of the bot stays charged for good and shoots at the first glimpse, so waiting behind a wall buys
 * nothing. The answer is a cell with one hole at the height of the eyes on its side: it sees the bot and lets its three
 * go, they fly at the middle of the body and meet the lower block or the shield. After that it needs eight seconds again.
 */
export async function vent(c) {
  const me = c.bot.entity.position;
  const e = blazes(c, 48).filter((q) => burning(c, q) > 0).map((q) => ({ q, d: q.position.distanceTo(me), seen: c.survive.canSee(q) })).sort((a, b) => b.seen - a.seen || a.d - b.d)[0]?.q;
  if (!e) return shut(c, 60);
  const f = c.nav.feet(), dx = e.position.x - f.x - 0.5, dz = e.position.z - f.z - 0.5;
  const steep = Math.abs(e.position.y - f.y) > Math.hypot(dx, dz) * 1.4;
  const hole = Math.abs(dx) >= Math.abs(dz) ? new Vec3(f.x + Math.sign(dx), f.y + 1, f.z) : new Vec3(f.x, f.y + 1, f.z + Math.sign(dz));
  if (!(await hull(c, steep ? [] : [[hole.x, hole.y, hole.z]]))) return false;
  if (steep) { for (let t = 0; t < 40; t++) await c.tick(); return true; }
  if (!(c.cells.refresh().at(hole.x, hole.y, hole.z) & F.PASS) && !(await c.act.dig(hole))) return true;
  await parry(c);
  return true;
}

/** Put the hooks on the walker; they do nothing until c.tube is set. */
export function install(c) {
  const w = c.nav.trip.walker;
  if (w.hooks) return;
  const trip = c.nav.trip;
  const plan = trip.plan.bind(trip);
  // walls stand at the corners: no steps across them, no leaps
  trip.plan = (bot, s, goal, o = {}) => plan(bot, s, goal, c.tube && c.dimension === "nether" ? { ...o, diag: false, jump: false, spend: 2 } : o);
  w.hooks = {
    async before(path, i) {
      if (c.dimension === "nether" && c.ticks % 7 === 0 && digsLeft(c) < 6 && canMakePick(c)) return "no-pickaxe";
      // the floor and the rails of a bridge are of stone while there is enough of it: netherrack goes with the first ball of a ghast
      c.hard = c.dimension === "nether" && path[i].t === M.BRIDGE && (c.inv.has(HARD, 8) || c.inv.count(TOOLSTONE) > 160); // the rest is for pickaxes: three stones are five hundred ticks of tunnel
      if (!c.tube || c.dimension !== "nether") return null;
      const b = path[i];
      const C = c.cells.refresh();
      const bare = path[i].t === M.BRIDGE || (C.at(b.x, b.y, b.z) | C.at(b.x, b.y + 1, b.z)) & F.PASS;
      if (path[i].t === M.BRIDGE && c.inv.countBlocks() < 9) return "no-blocks"; // enough to close the cell we stand in, not for one more
      if (!bare || !volley(c)) return null;
      if (!(await vent(c))) await parry(c); // no time for walls: the shield
      await c.tick();
      return "shut";
    },
    async after(path, i) {
      if (!c.tube || c.dimension !== "nether" || c.inv.countBlocks() < 3) return;
      const a = path[i - 1], b = path[i], n = path[i + 1];
      if (b.t === M.JUMP || b.t === M.DIAG) { if (watched(c)) await hull(c, n ? [[n.x, n.y, n.z], [n.x, n.y + 1, n.z]] : [], b); return; }
      const keep = [];
      if (a.x !== b.x || a.z !== b.z) {
        if (a.y >= b.y) keep.push([a.x, b.y + 1, a.z]);
        if (a.y <= b.y) keep.push([a.x, b.y, a.z]);
      }
      if (n) {
        keep.push([n.x, n.y, n.z], [n.x, n.y + 1, n.z]);
        if (n.y > b.y) keep.push([b.x, b.y + 2, b.z]);
        if (n.y < b.y) keep.push([n.x, b.y, n.z], [n.x, b.y + 1, n.z]);
      }
      if (!watched(c)) { if (c.inv.countBlocks() >= 110) await rails(c, b, keep); return; } // out at sea the last blocks are for the floor
      if (faces(c, b, keep).length) await hull(c, keep, b);
    },
  };
}
