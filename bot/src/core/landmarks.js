/**
 * Things seen on the way that a later stage will want. So far one: still water near the surface. The bucket comes hours
 * of digging later, and underground water is a matter of luck.
 * Kept in c.memory.water = [x, y, z], always the last one seen, which is the one closest to where the bot went down.
 */
import { F } from "./cells.js";
import { isSource } from "./bucket.js";

const EVERY = 100, SURFACE = 50;

export function watchLandmarks(c) {
  c.bot.on("physicsTick", () => {
    if (c.ticks % EVERY || c.dimension !== "overworld" || !c.bot.entity || c.bot.entity.position.y < SURFACE || c.dead) return;
    const C = c.cells;
    const w = c.sight.look(["water"], { radius: 28, limit: 1, minY: SURFACE, tries: 40, filter: (p) => isSource(C, p.x, p.y, p.z) && !(C.at(p.x, p.y + 1, p.z) & (F.WATER | F.LAVA)) })[0];
    if (!w) return;
    const old = c.memory.water;
    if (!old || Math.hypot(old[0] - w.x, old[2] - w.z) > 8) c.remember({ water: [w.x, w.y, w.z] });
  });
}
