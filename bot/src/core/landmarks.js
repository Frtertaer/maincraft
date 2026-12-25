/**
 * Things seen on the way that a later stage will want:
 *   c.memory.water = [x, y, z]   still water near the surface, always the last one seen, the closest to where the bot went down
 *   c.memory.lakes = [[x, y, z]] lava pools big enough for a portal, wherever they were seen: the search for one is the longest part of the way
 * The bucket comes hours of digging later, and by then the chunks are long unloaded.
 */
import { F } from "./cells.js";
import { isSource } from "./bucket.js";

const EVERY = 100, SURFACE = 50;
export const POOL = 12; // ten blocks of obsidian and two to spare

/** One cell of every group of at least `need` lava sources among `all`. */
export function pools(all, need = POOL) {
  const out = [], left = [...all];
  while (left.length >= need) {
    const p = left[0];
    const pool = left.filter((q) => Math.hypot(q.x - p.x, q.z - p.z) < 9 && Math.abs(q.y - p.y) < 3);
    if (pool.length >= need) out.push(pool);
    for (const q of pool) left.splice(left.indexOf(q), 1);
  }
  return out;
}
function noteLakes(c) {
  const C = c.cells;
  const all = c.sight.known(["lava"], { radius: 48, limit: 500, filter: (p) => isSource(C, p.x, p.y, p.z) && !(C.at(p.x, p.y + 1, p.z) & (F.WATER | F.LAVA)) });
  if (all.length < POOL) return;
  const lakes = c.memory.lakes ?? [];
  const fresh = pools(all).map((pool) => [pool[0].x, pool[0].y, pool[0].z]).filter(([x, y, z]) => !lakes.some((l) => Math.hypot(l[0] - x, l[1] - y, l[2] - z) < 16));
  if (!fresh.length) return;
  for (const l of fresh) c.journal.log("note", { text: `lava lake seen at ${l}` });
  c.remember({ lakes: [...lakes, ...fresh].slice(-12) });
}

export function watchLandmarks(c) {
  c.bot.on("physicsTick", () => {
    if (c.ticks % EVERY || c.dimension !== "overworld" || !c.bot.entity || c.dead) return;
    noteLakes(c);
    if (c.bot.entity.position.y < SURFACE) return;
    const C = c.cells;
    const w = c.sight.look(["water"], { radius: 28, limit: 1, minY: SURFACE, tries: 40, filter: (p) => isSource(C, p.x, p.y, p.z) && !(C.at(p.x, p.y + 1, p.z) & (F.WATER | F.LAVA)) })[0];
    if (!w) return;
    const old = c.memory.water;
    if (!old || Math.hypot(old[0] - w.x, old[2] - w.z) > 8) c.remember({ water: [w.x, w.y, w.z] });
  });
}
