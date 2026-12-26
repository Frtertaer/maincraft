/**
 * A dry shaft from the open sea. With a full breath down to the shallowest piece of sea bed, three blocks into it, a lid
 * between the side walls: without a source above the water in the shaft runs out and the bot stands in its own air.
 */
import vec3 from "vec3";
import { goal } from "../core/nav.js";
import { F } from "../core/cells.js";
import { column } from "./ground.js";
const { Vec3 } = vec3;

/** Shallow place with solid ground five blocks deep. */
function shoal(c, at, max = 72) {
  const C = c.cells.refresh();
  let best = null;
  for (let dx = -max; dx <= max; dx += 3) for (let dz = -max; dz <= max; dz += 3) {
    const x = at.x + dx, z = at.z + dz;
    const g = column(C, x, z);
    if (!g?.wet || g.bed >= g.y) continue;
    const deep = g.y - g.bed;
    const s = deep * 6 + Math.hypot(dx, dz) * 0.5;
    if (deep < 2 || (best && best.s <= s)) continue;
    let ok = true;
    for (let h = 1; ok && h <= 5; h++) {
      const f = C.at(x, g.bed - h, z);
      ok = !!(f & F.DIG) && !(f & (F.FALL | F.WATER | F.LAVA | F.INFEST));
      if (h >= 2 && h <= 4) for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) if (!(C.at(x + a, g.bed - h, z + b) & F.STAND)) ok = false;
    }
    if (ok) best = { x, z, y: g.y, bed: g.bed, deep, s };
  }
  return best;
}

/** Sneaking under water pulls down by 0.04 a tick, as in the game client; the physics library knows only the slow drift. */
export function sink(bot) {
  bot.setControlState("jump", false);
  bot.setControlState("sneak", true);
  if (bot.entity.isInWater) bot.entity.velocity.y -= 0.04;
}

export async function seaShaft(c, at) {
  const p = shoal(c, at);
  if (!p) return false;
  if (c.inv.countBlocks() < 6 || !(await c.nav.go(goal.xz(p, 0.8), { timeout: 2400, stall: 900, soft: true }))) return false;
  const { bot, survive } = c;
  // breath first
  for (let t = 0; t < 200 && (bot.oxygenLevel ?? 20) < 20; t++) { bot.setControlState("jump", true); await c.tick(); }
  bot.setControlState("jump", false);
  const was = survive.enabled, t0 = c.ticks, hp = bot.health;
  survive.enabled = false;
  let done = false;
  try {
    const tired = () => bot.health < 9;
    const y = () => bot.entity.position.y;
    const hold = async () => { await c.nav.trip.walker.center(p.x, p.z, 0.2, 6); };
    for (let t = 0; t < 400 && y() > p.bed + 0.1 && !tired(); t++) {
      const q = bot.entity.position;
      if (Math.hypot(q.x - p.x - 0.5, q.z - p.z - 0.5) > 0.3) await hold();
      sink(bot);
      await c.tick();
    }
    bot.setControlState("sneak", false);
    for (let k = 1; k <= 3 && !tired(); k++) {
      if (!(await c.act.dig(new Vec3(p.x, p.bed - k, p.z)))) break;
      for (let t = 0; t < 30 && y() > p.bed - k + 0.1; t++) await c.tick();
    }
    if (y() < p.bed - 2.8) {
      const lid = new Vec3(p.x, p.bed - 1, p.z);
      for (let k = 0; k < 3 && !done && !tired(); k++) done = await c.act.place(lid);
      const C = c.cells;
      for (let t = 0; done && t < 60 && C.refresh().at(p.x, p.bed - 2, p.z) & F.WATER; t++) await c.tick();
      done = done && !(C.refresh().at(p.x, p.bed - 2, p.z) & F.WATER);
    }
    if (!done) for (let t = 0; t < 400 && (bot.oxygenLevel ?? 20) < 10; t++) { bot.setControlState("jump", true); await c.tick(); }
    else await c.tick(40);
  } finally { survive.enabled = was; c.nav.halt(); }
  c.journal.log("end", { what: "sea_shaft", ok: done, at: [p.x, p.bed, p.z], deep: p.deep, ticks: c.ticks - t0, lost: +(hp - bot.health).toFixed(1) });
  return done;
}
