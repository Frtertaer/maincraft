/**
 * Lava in a tunnel. In the Nether it runs a block every 10 ticks, and springs start to flow when the bot comes near, so
 * a way that was dry when it was planned is not dry later. The answer is a block in the cell it comes from.
 */
import vec3 from "vec3";
import { F } from "../core/cells.js";
import { M } from "../nav/astar.js";
const { Vec3 } = vec3;
const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]];

/** Cells beside the body, or over the head, where running lava stands. */
export function flow(c) {
  const C = c.cells.refresh();
  const src = (c.lavaId ??= c.bot.registry.blocksByName.lava.minStateId);
  const { x, y, z } = c.nav.feet(); // the cell that carries the body: on the edge of a bridge its middle hangs over the drop
  const out = [];
  const add = (a, b, d) => { if (C.at(a, b, d) & F.LAVA && C.state(a, b, d) !== src) out.push(new Vec3(a, b, d)); };
  add(x, y + 2, z);
  for (const [dx, dz] of SIDES) { add(x + dx, y + 1, z + dz); add(x + dx, y, z + dz); }
  return out;
}

export async function dam(c) {
  let n = 0;
  for (let k = 0; k < 4; k++) {
    const cells = flow(c);
    if (!cells.length) break;
    for (const p of cells) if (await c.act.place(p, { tries: 1 })) n++;
  }
  return n;
}

/** A floor that burns under the body (magma): the walker never plans it, a fall or a push can still end there. */
export function magma(c) {
  const p = c.bot.entity.position, C = c.cells;
  if (!c.bot.entity.onGround) return false;
  const y = Math.floor(p.y - 0.05);
  for (const dx of [-0.3, 0.3]) for (const dz of [-0.3, 0.3]) if (C.name(Math.floor(p.x + dx), y, Math.floor(p.z + dz)) === "magma_block") return true;
  return false;
}

/** Shortest way through open cells to one that lava does not touch. */
function way(c) {
  const C = c.cells.refresh();
  const b = c.nav.feet();
  const s = [b.x, b.y, b.z];
  const open = (x, y, z) => !!(C.at(x, y, z) & (F.PASS | F.LOW | F.LAVA));
  const hot = (x, y, z) => !!((C.at(x, y, z) | C.at(x, y + 1, z)) & F.LAVA);
  const near = (x, y, z) => C.name(x, y - 1, z) === "magma_block" || hot(x, y, z) || SIDES.some(([dx, dz]) => hot(x + dx, y, z + dz)) || !!(C.at(x, y + 2, z) & F.LAVA);
  const best = new Map([[s.join(), 0]]);
  const list = [{ at: s, g: 0, from: null }];
  while (list.length) {
    let i = 0;
    for (let k = 1; k < list.length; k++) if (list[k].g < list[i].g) i = k;
    const n = list.splice(i, 1)[0];
    const [x, y, z] = n.at;
    if (n.g > 0 && !near(x, y, z)) { const path = []; for (let q = n; q.from; q = q.from) path.unshift(q.at); return path; }
    if (n.g > 60) return null;
    for (const [dx, dz] of SIDES) {
      const X = x + dx, Z = z + dz;
      let Y = null;
      if (open(X, y, Z) && open(X, y + 1, Z)) { for (let d = 0; d <= 3; d++) { const f = C.at(X, y - d - 1, Z); if (f & F.STAND) { Y = y - d; break; } if (!(f & (F.PASS | F.LAVA))) break; } }
      else if (C.at(X, y, Z) & F.STAND && open(X, y + 1, Z) && open(X, y + 2, Z) && open(x, y + 2, z)) Y = y + 1;
      if (Y === null) continue;
      const g = n.g + 1 + (hot(X, Y, Z) ? 3 : 0) + Math.abs(Y - y);
      const k = `${X},${Y},${Z}`;
      if (best.has(k) && best.get(k) <= g) continue;
      best.set(k, g);
      list.push({ at: [X, Y, Z], g, from: n });
    }
  }
  return null;
}

/** Lava in any cell that the body touches: it burns, and no block can be put there while we stand in it. */
export function touched(c) {
  const C = c.cells, p = c.bot.entity.position;
  const y = Math.floor(p.y + 0.01);
  for (const dx of [-0.3, 0.3]) for (const dz of [-0.3, 0.3]) for (const dy of [0, 1]) if (C.at(Math.floor(p.x + dx), y + dy, Math.floor(p.z + dz)) & F.LAVA) return true;
  return false;
}

/** Out of the lava by the shortest open way, then a dam behind. */
export async function escape(c) {
  const { bot, nav, cells: C } = c;
  const t0 = c.ticks, hp = bot.health;
  let n = 0, fail = 0;
  c.tube = false; // no walls around a cell that burns
  nav.halt();
  while (c.ticks - t0 < 160) {
    const p = bot.entity.position;
    C.refresh();
    const { x, y, z } = nav.feet();
    const inside = (C.at(x, y, z) | C.at(x, y + 1, z)) & F.LAVA;
    let to = null;
    if (!bot.entity.onGround && !inside && !touched(c)) { nav.halt(); await c.tick(); continue; }
    if (!inside && fail < 2) {
      const cells = flow(c);
      if (!cells.length && !touched(c) && !magma(c)) break;
      if (!cells.length && magma(c)) fail = 9; // no dam helps here: walk off it
      // a block does not fit into a cell that the body leans into: to the middle first
      if (Math.max(Math.abs(p.x - x - 0.5), Math.abs(p.z - z - 0.5)) > 0.17) to = [x, y, z];
      else {
        nav.halt();
        const k = await dam(c); // dry feet: a block in its way is quicker than legs
        n += k;
        if (!k) { fail++; await c.tick(); }
        continue;
      }
    } else {
      const path = way(c);
      if (!path?.length) {
        if (!inside && !touched(c) && !flow(c).length) {
          // a field of magma: a block of our own under the feet
          const up = await nav.trip.walker.step([{ x, y, z, t: M.WALK }, { x, y: y + 1, z, t: M.PILLAR }], 1, { guard: null, sprint: false });
          if (!up.ok) c.survive.mute("lava", 60);
          break;
        }
        n += await dam(c);
        await c.tick();
        continue;
      }
      to = path[Math.min(path.length - 1, Math.hypot(path[0][0] + 0.5 - p.x, path[0][2] + 0.5 - p.z) < 0.3 ? 1 : 0)];
      if (!inside && !touched(c) && !flow(c).length && !magma(c)) break;
      if (!inside && !(C.at(to[0], to[1], to[2]) & F.LAVA)) {
        // on foot and not burning yet: the careful walker, it knows about edges
        const a = { x, y, z, t: M.WALK }, b = { x: to[0], y: to[1], z: to[2], t: to[1] > y ? M.UP : to[1] < y ? M.DROP : M.WALK };
        if (Math.abs(b.x - x) + Math.abs(b.z - z) === 1 && (await nav.trip.walker.step([a, b], 1, { guard: null, sprint: false })).ok) { nav.halt(); continue; }
      }
    }
    await bot.look(Math.atan2(-(to[0] + 0.5 - p.x), -(to[2] + 0.5 - p.z)), 0, true);
    bot.setControlState("forward", true);
    bot.setControlState("sprint", !!inside);
    bot.setControlState("sneak", !inside && to[1] === y && magma(c)); // magma does not burn those who sneak
    bot.setControlState("jump", !!inside || (to[1] > y && bot.entity.onGround));
    await c.tick();
  }
  nav.halt();
  n += await dam(c);
  // the way led through the block that is a dam now: planned anew it leads through it again. One dug the same dam out sixteen times and
  // then walked on into the lava. Each time the place gets dearer
  if (n) { const f = nav.feet(), k = nav.trip.scars.filter((s) => s.dam && Math.hypot(s.x - f.x, s.y - f.y, s.z - f.z) < 4).length; nav.trip.scar(f.x, f.y, f.z, 3.2, 30 * 3 ** Math.min(k, 4), 240000); nav.trip.scars.at(-1).dam = true; }
  // it runs beside the bot and no block fits: an alarm that changes nothing only stops the way out of here
  if (!n && !touched(c) && flow(c).length) {
    const f = nav.feet(), w = c.lavaIdle;
    c.lavaIdle = { x: f.x, z: f.z, n: w && Math.hypot(w.x - f.x, w.z - f.z) < 7 ? w.n + 1 : 0 };
    c.survive.mute("lava", 60 * 2 ** Math.min(5, c.lavaIdle.n)); // the longer it changes nothing, the longer the stage gets to walk away
  }
  c.journal.log("survive", { what: "lava", dams: n, ticks: c.ticks - t0, hurt: +(hp - bot.health).toFixed(1), hp: +bot.health.toFixed(1), at: c.where() });
}
