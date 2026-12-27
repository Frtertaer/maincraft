/** Geometry of the End portal frame and the work at it: spawner, eyes, the step in. */
import vec3 from "vec3";
import { goal } from "../core/nav.js";
const { Vec3 } = vec3;

/** The ring as it was seen: {y, cx, cz, list}. Three frames of two sides are enough to place all twelve. */
export function ring(c) {
  const seen = c.sight.known("end_portal_frame", { limit: 24 });
  if (seen.length < 2) return null;
  const a = seen[0];
  const near = seen.filter((f) => f.y === a.y && Math.abs(f.x - a.x) <= 4 && Math.abs(f.z - a.z) <= 4);
  // every frame looks at the middle of its side: facing gives the centre line, two directions give the centre
  let cx = null, cz = null;
  for (const f of near) {
    const face = c.bot.blockAt(new Vec3(f.x, f.y, f.z))?.getProperties?.().facing;
    if (face === "south") cz = f.z + 2;
    if (face === "north") cz = f.z - 2;
    if (face === "east") cx = f.x + 2;
    if (face === "west") cx = f.x - 2;
  }
  const xs = near.map((f) => f.x), zs = near.map((f) => f.z);
  if (cx === null && Math.max(...xs) - Math.min(...xs) === 2) cx = Math.min(...xs) + 1;
  if (cz === null && Math.max(...zs) - Math.min(...zs) === 2) cz = Math.min(...zs) + 1;
  if (cx === null || cz === null) return null;
  const list = [];
  for (const d of [-1, 0, 1]) list.push([cx + d, cz - 2], [cx + d, cz + 2], [cx - 2, cz + d], [cx + 2, cz + d]);
  return { y: a.y, cx, cz, list: list.map(([x, z]) => new Vec3(x, a.y, z)) };
}

export function hasEye(c, p) {
  const v = c.bot.blockAt(p)?.getProperties?.().eye;
  return v === true || v === "true";
}
export const missing = (c, r) => r.list.filter((p) => !hasEye(c, p));

/** On top of the middle frame of any side: all twelve are in reach from there. */
export function onRing(r) {
  const mids = [[r.cx, r.cz - 2], [r.cx, r.cz + 2], [r.cx - 2, r.cz], [r.cx + 2, r.cz]];
  return {
    done: (x, y, z) => y === r.y + 1 && mids.some(([a, b]) => a === x && b === z),
    h: (x, y, z) => Math.max(0, Math.hypot(x - r.cx, z - r.cz) - 2) * 4 + (y > r.y + 1 ? (y - r.y - 1) * 8 : (r.y + 1 - y) * 14),
  };
}

export const reach = (c, p) => {
  const e = c.act.eye();
  const d = (v, a, b) => Math.max(a - v, 0, v - b);
  return Math.hypot(d(e.x, p.x, p.x + 1), d(e.y, p.y, p.y + 0.8125), d(e.z, p.z, p.z + 1));
};

/** The silverfish spawner stands on the stairs. */
export async function killSpawner(c, r) {
  const s = c.sight.known("spawner", { limit: 4 }).find((p) => Math.hypot(p.x - r.cx, p.z - r.cz) < 9);
  if (!s) return true;
  const p = new Vec3(s.x, s.y, s.z);
  if (reach(c, p) > 4.3) await c.nav.go(goal.near(p, 3), { timeout: 600, soft: true });
  const ok = await c.act.dig(p, { mustHarvest: true });
  c.journal.log("end", { what: "spawner", ok });
  return ok;
}
