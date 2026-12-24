/** Night on the surface: a hole three deep with a lid. Nothing spawns in it and nothing gets in. */
import vec3 from "vec3";
import { goal } from "../core/nav.js";
const { Vec3 } = vec3;

const time = (c) => c.bot.time?.timeOfDay ?? 6000;
export const isNight = (c) => c.dimension === "overworld" && time(c) > 12600 && time(c) < 23300;

export async function nightCamp(c) {
  const f = c.nav.feet();
  c.journal.log("end", { what: "camp", pos: c.where(), time: time(c) });
  await c.nav.go(goal.at(new Vec3(f.x, f.y - 3, f.z)), { timeout: 400, soft: true, plan: { maxNodes: 3000 } });
  if (!c.nav.sealed()) await c.nav.bunker();
  while (isNight(c)) {
    if (c.bot.food < 18 && c.inv.food()) await c.act.eat();
    await c.tick(20);
  }
}
