/**
 * EXAMPLE STAGE and the first step of the route: wood for every tool of the run, taken on the first day.
 * Result: enough logs + planks, checked in the inventory.
 */
import vec3 from "vec3";
import { Fail } from "../core/errors.js";
import { goal } from "../core/nav.js";
import { ascend, gather, loose } from "../core/camp.js";
import { F } from "../core/cells.js";
import { leg } from "../core/outlook.js";
import { daylight, kill, nearest } from "./hunt.js";
const { Vec3 } = vec3;

const LOG = /_log$|^(crimson|warped)_stem$/;
const NEED = 26; // table 1, tools 3, three shields 5, spare tables and sticks 5; the rest is fuel for ~45 smelts: a tree is faster than looking for coal

export const logs = (c) => c.inv.count(LOG) + c.inv.count(/_planks$/) / 4;
const logBlocks = (c) => c.bot.registry.blocksArray.filter((b) => LOG.test(b.name) && !b.name.startsWith("stripped")).map((b) => b.name);

export default {
  name: "wood",
  budget: 9000,
  // iron ran out of wood: memory.short says so, a dozen logs settle it
  // after the first full bag the tools eat into it: come back only when it runs low before stone tools exist
  done: (c) => {
    if (c.memory.short) { if (logs(c) < 12) return false; c.remember({ short: false }); }
    // no more trees for a long way: tools and a shield need nine, the rest is found on the way
    if (logs(c) >= NEED || (logs(c) >= 9 && (c._woodLegs ?? 0) >= 8)) c.memory.wood = true;
    if (logs(c) < 5) c.memory.wood = false; // everything was lost: the full bag again
    return logs(c) >= (c.memory.wood ? 5 : NEED) || c.inv.has(/^(stone|iron|diamond|netherite)_pickaxe$/);
  },

  async run(c) {
    if (!(await ascend(c))) throw new Fail("no_way_up");
    // four blocks in the bag from the first minute: a lid for the night, and a step up from a zombie
    if (loose(c) < 4 && c.inv.countBlocks() < 4 && !c._noSoil) { if (!(await gather(c, 4)) && c.bot.entity.onGround && !c.bot.entity.isInWater) c._noSoil = true; }
    const names = logBlocks(c);
    const me = c.nav.feet();
    const tree = seenTree(c, names);
    // a long search eats too: whatever walks by is taken along
    if (c.bot.food <= 14 && !c.inv.food() && daylight(c)) {
      const prey = nearest(c);
      if (prey && prey.position.distanceTo(c.bot.entity.position) < 48) { try { await kill(c, prey); } catch (e) { if (!(e instanceof Fail) || e.reason === "budget") throw e; } return true; }
    }
    if (!tree) {
      c._woodLegs = (c._woodLegs ?? 0) + 1;
      // nothing in sight: walk on along one direction and look again
      await leg(c, "wood", 56, { until: () => c.ticks % 40 === 0 && !!seenTree(c, names) });
      return true;
    }
    const base = lowest(c, tree, names);
    c.journal.note(`tree at ${base} from ${me}`);
    // an alarm on the way starts the step again; the third start for the same tree means the tree is the trouble
    const n = ((c.treeTries ??= {})[key(base)] = (c.treeTries[key(base)] ?? 0) + 1);
    if (n > 3) { skip(c, base); return true; }
    try {
      await c.nav.go(goal.any([goal.reach(base), goal.sight(c, base)]), { timeout: 1200, stall: 500, plan: { maxNodes: 25000 } });
    } catch (e) {
      if (!(e instanceof Fail) || e.reason === "budget") throw e;
      skip(c, base);
      if (c.badTrees.size > 40) throw e;
      return true; // there are other trees
    }
    if (!(await fell(c, base, names))) {
      // trees of a kind the arm does not get at: other trees, and after three of them another wood
      c.journal.note(`${c.cells.nameAt(base)} at ${base} out of reach`);
      if ((c._noReach = (c._noReach ?? 0) + 1) % 3 === 0) {
        c.survive.spots = [...(c.survive.spots ?? []), { x: base.x, y: base.y, z: base.z, r: 30, cost: 2, until: c.ticks + 12000 }];
        await leg(c, "wood", 56);
      }
      return true;
    }
    c._woodLegs = c._noReach = 0;
    await c.act.collect(new Vec3(base.x, base.y, base.z), { radius: 6, names: LOG, timeout: 160 });
    return true;
  },
};

/** The nearest trunk that belongs to a crown or a log in plain sight. */
function seenTree(c, names) {
  const leaves = c.bot.registry.blocksArray.filter((b) => b.name.endsWith("_leaves")).map((b) => b.name);
  for (const s of c.sight.look([...names, ...leaves], { radius: 72, limit: 12, tries: 900 })) {
    const log = c.cells.find(names, { from: s, radius: 7, limit: 40 }).find((p) => !tried(c, p) && !c.survive.unsafe(p) && !sunken(c, p) && !aloft(c, lowest(c, p, names)));
    if (log) return log;
  }
  return null;
}

/** What is left of a tall tree hangs in the air: out of reach from the ground below it. */
function aloft(c, p) {
  let d = 1;
  while (d < 12 && (c.cells.at(p.x, p.y - d, p.z) & (F.PASS | F.LOW) || /_leaves$/.test(c.cells.name(p.x, p.y - d, p.z)))) d++;
  return d > 4;
}

/** Logs of a shipwreck: under water, where drowned live. */
function sunken(c, p) {
  if (p.y >= 63) return false;
  const C = c.cells;
  let n = 0;
  for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0]]) if (C.at(p.x + dx, p.y + dy, p.z + dz) & F.WATER) n++;
  return n >= 2;
}

const key = (p) => `${p.x},${p.z}`;
const tried = (c, p) => c.badTrees?.has(key(p));
const skip = (c, p) => (c.badTrees ??= new Set()).add(key(p));

function lowest(c, p, names) {
  const set = new Set(names);
  let y = p.y;
  while (set.has(c.cells.name(p.x, y - 1, p.z))) y--;
  return new Vec3(p.x, y, p.z);
}

/** Take the whole tree: from the side what the arm reaches, then stand in the trunk's place and take the rest from below. */
async function fell(c, base, names) {
  const set = new Set(names);
  const C = c.cells;
  const mine = () => C.refresh().find(names, { from: base, radius: 7, limit: 40 }).map((p) => new Vec3(p.x, p.y, p.z));
  const near = (p) => c.act.eye().distanceTo(p.offset(0.5, 0.5, 0.5)) < 4.9 && c.act.visibleFace(p);
  const sweep = async () => {
    let n = 0;
    for (let p = mine().find(near); p && n < 24; p = mine().find(near), n++) if (!(await c.act.dig(p))) break;
    return n;
  };
  let n = await sweep();
  if (set.has(C.refresh().name(base.x, base.y + 2, base.z)) || mine().some((p) => p.x === base.x && p.z === base.z)) {
    if (await c.nav.go(goal.at(base), { timeout: 200, stall: 120, soft: true, plan: { maxNodes: 3000 } })) n += await sweep();
  }
  skip(c, base);
  return n;
}
