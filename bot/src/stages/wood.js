/**
 * EXAMPLE STAGE and the first step of the route: wood for every tool of the run, taken on the first day.
 * Result: enough logs + planks, checked in the inventory.
 */
import vec3 from "vec3";
import { Fail } from "../core/errors.js";
import { goal } from "../core/nav.js";
import { F } from "../core/cells.js";
const { Vec3 } = vec3;

const LOG = /_log$|^(crimson|warped)_stem$/;
const NEED = 14; // table 1, tools 3, shield 2, spare tables and sticks, a few for fuel

const logs = (c) => c.inv.count(LOG) + c.inv.count(/_planks$/) / 4;
const logBlocks = (c) => c.bot.registry.blocksArray.filter((b) => LOG.test(b.name) && !b.name.startsWith("stripped")).map((b) => b.name);

export default {
  name: "wood",
  budget: 9000,
  done: (c) => logs(c) >= NEED || c.inv.has(/^(stone|iron|diamond)_pickaxe$/),

  async run(c) {
    // trees stand in the open: the nearest log that has air or leaves beside it
    const names = logBlocks(c);
    const me = c.nav.feet();
    const tree = c.cells.find(names, { radius: 100, limit: 400, minY: 50 }).find((p) => !tried(c, p));
    if (!tree) {
      // nothing in sight: walk on along one direction and look again
      const a = (c.memory.heading ??= Math.floor(Math.random() * 4)) * (Math.PI / 2);
      await c.nav.go(goal.xz({ x: Math.round(me.x + Math.cos(a) * 60), z: Math.round(me.z + Math.sin(a) * 60) }, 6), { timeout: 1200, soft: true });
      return;
    }
    const base = lowest(c, tree, names);
    try {
      await c.nav.go(goal.reach(base), { timeout: 1200 });
    } catch (e) {
      if (e instanceof Fail) skip(c, base);
      throw e;
    }
    await fell(c, base, names);
    await c.act.collect(new Vec3(base.x, base.y, base.z), { radius: 6, names: LOG, timeout: 160 });
  },
};

const key = (p) => `${p.x},${p.z}`;
const tried = (c, p) => c.badTrees?.has(key(p));
const skip = (c, p) => (c.badTrees ??= new Set()).add(key(p));

function lowest(c, p, names) {
  const set = new Set(names);
  let y = p.y;
  while (set.has(c.cells.name(p.x, y - 1, p.z))) y--;
  return new Vec3(p.x, y, p.z);
}

/** Take the trunk: first what is in reach from the side, then stand in its place and take the rest from below. */
async function fell(c, base, names) {
  const set = new Set(names);
  const isLog = (y) => (c.cells.refresh(), set.has(c.cells.name(base.x, y, base.z)));
  for (const y of [base.y, base.y + 1]) if (isLog(y) && !(await c.act.dig(new Vec3(base.x, y, base.z)))) { skip(c, base); throw new Fail("log_out_of_reach"); }
  if (isLog(base.y + 2)) {
    await c.nav.go(goal.at(base), { timeout: 200 });
    for (let y = base.y + 2; y < base.y + 7; y++) {
      if (isLog(y)) { if (!(await c.act.dig(new Vec3(base.x, y, base.z)))) break; } else if (!(c.cells.at(base.x, y, base.z) & F.PASS)) break;
    }
  }
  skip(c, base);
}
