/**
 * The way home is the way the bot came: a tunnel of its own with walls and a roof where the rock ended. Four of twenty
 * runs died on a new way home over the caves, and one stood for good in the air right above its portal.
 * A mark every few blocks; whoever comes by an old mark again forgets the loop between.
 */
import vec3 from "vec3";
import { goal } from "../core/nav.js";
const { Vec3 } = vec3;

const STEP = 5, NEAR = 3.2;
const d3 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** The list with one more place on it: loops are cut out. Pure, so that it can be tested. */
export function mark(list, p) {
  const last = list[list.length - 1];
  if (last && d3(last, p) < STEP) return list;
  const old = list.findIndex((q) => d3(q, p) < NEAR);
  if (old >= 0) return old === list.length - 1 ? list : list.slice(0, old + 1);
  return [...list, p];
}

export function strew(c) {
  let n = 0;
  c.bot.on("physicsTick", () => {
    if (++n % 10 || c.dimension !== "nether" || !c.memory.netherPortal || !c.bot.entity?.onGround) return;
    const list = c.memory.crumbs ?? [], next = mark(list, c.where());
    if (next !== list) c.remember({ crumbs: next.slice(0, 600) });
  });
}

/** Back along the marks. True when the first of them is reached, false when the way is lost. */
export async function back(c) {
  let lost = 0;
  c.tube = true; // what has been shot out of the walls since is put back on the way
  for (;;) {
    const list = c.memory.crumbs ?? [], p = c.where();
    if (list.length < 2) return list.length === 1 && d3(list[0], p) < 8;
    if (d3(list[0], p) < 5) return true;
    // the nearest mark is where the bot is now; a few further on is one errand, the more of them the shorter the plan is allowed to be
    let at = 0;
    for (let i = 0; i < list.length; i++) if (d3(list[i], p) <= d3(list[at], p)) at = i;
    if (d3(list[at], p) > 24) return false;
    // a bend of the way may bring a mark from before within arm's reach: that is no errand. Sent there again and again without a step
    // or a tick between, a whole run stood still for good
    let i = Math.max(0, at - 4 + lost);
    while (i > 0 && d3(list[i], p) <= 4) i--;
    const to = list[i];
    if (d3(to, p) <= 4) return i === 0;
    await c.tick();
    const ok = await c.nav.go(goal.near(new Vec3(...to), 2), { mode: "mole", timeout: 900, stall: 500, soft: true, tries: 1, plan: { cave: 20, openAir: 60, weight: 1.6, maxNodes: 20000, maxDrop: 3 } });
    if (ok) { lost = 0; continue; }
    if (++lost > 3) return false;
  }
}
