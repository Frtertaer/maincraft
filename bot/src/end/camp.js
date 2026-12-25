/** Night on the surface: a hole three deep with a lid, on dry ground. Nothing spawns in it and nothing gets in. */
import vec3 from "vec3";
import { goal } from "../core/nav.js";
import { dryNear } from "./ground.js";
const { Vec3 } = vec3;

const time = (c) => c.bot.time?.timeOfDay ?? 6000;
export const isNight = (c) => c.dimension === "overworld" && time(c) > 12600 && time(c) < 23300;
/** Worth stopping now: it is dark, we are on the surface, and the last look for a dry place was not in vain. */
export const campTime = (c) => isNight(c) && c.nav.feet().y > 50 && !c.bot.entity.isInWater && (c.noCampUntil ?? 0) < c.ticks;

export async function nightCamp(c) {
  const p = dryNear(c, c.nav.feet(), 28, 2);
  if (!p || !(await c.nav.go(goal.near(p, 1), { timeout: 900, stall: 300, soft: true }))) { c.noCampUntil = c.ticks + 1200; return false; }
  const f = c.nav.feet();
  c.journal.log("end", { what: "camp", pos: c.where(), time: time(c) });
  await c.nav.go(goal.at(new Vec3(f.x, f.y - 3, f.z)), { timeout: 400, soft: true, plan: { maxNodes: 3000 } });
  if (!c.nav.sealed()) await c.nav.bunker();
  if (c.bot.entity.isInWater) { c.noCampUntil = c.ticks + 1200; return false; }
  while (isNight(c)) {
    if (c.bot.food < 18 && c.inv.food()) await c.act.eat();
    await c.tick(20);
  }
  return true;
}
