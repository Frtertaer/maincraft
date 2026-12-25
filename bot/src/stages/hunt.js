/** Food for the whole run, taken by daylight. Result: enough meat in the bag. At night the bot leaves the surface. */
import { Fail } from "../core/errors.js";
import { goal } from "../core/nav.js";
import { ascend } from "../core/camp.js";

const PREY = { cow: 3, mooshroom: 3, pig: 3, sheep: 2, chicken: 1, rabbit: 1 };
const MEAT = ["beef", "porkchop", "mutton", "chicken", "rabbit", "cooked_beef", "cooked_porkchop", "cooked_mutton", "cooked_chicken", "cooked_rabbit", "bread", "cooked_cod", "cooked_salmon", "baked_potato"];
export const meat = (c) => c.inv.count(MEAT);
/** Enough light and time left for work outside. */
export const daylight = (c) => { const t = c.bot.time?.timeOfDay ?? 0; return t < 11000 || t > 23500; };
const outside = (c) => { const p = c.nav.feet(); return (c.bot.blockAt(p.offset(0, 1, 0))?.skyLight ?? 0) >= 10; };

const FULL = 12, LOW = 3;

export default {
  name: "hunt",
  budget: 7000,
  attempts: 8,
  // hysteresis: outside fill the bag, underground come back up only when it is nearly empty
  done: (c) => meat(c) >= (outside(c) ? FULL : LOW) || !daylight(c) || (c.memory.noPreyUntil ?? -1) > c.ticks,

  async run(c) {
    if (!(await ascend(c))) throw new Fail("no_way_up");
    if (!c.inv.weapon()) await c.act.make("wooden_sword");
    const prey = nearest(c);
    if (!prey) return search(c);
    c.memory.preyLegs = 0;
    await kill(c, prey);
    return true;
  },
};

export function nearest(c) {
  const me = c.bot.entity.position;
  return Object.values(c.bot.entities)
    .filter((e) => PREY[e.name] && e.isValid && !(c.badPrey?.has(e.id)) && !c.survive.unsafe(e.position) && Math.abs(e.position.y - me.y) < 24)
    .map((e) => ({ e, s: e.position.distanceTo(me) / (e.name === "chicken" && c.inv.count("feather") < 6 ? 2.5 : PREY[e.name]) })) // feathers make the arrows for the dragon
    .sort((a, b) => a.s - b.s)[0]?.e ?? null;
}

export async function kill(c, prey) {
  const at = () => prey.position.floored();
  const alive = () => c.bot.entities[prey.id]?.isValid;
  const t0 = c.ticks;
  let hits = 0;
  while (alive() && c.ticks - t0 < 900) {
    const p = at();
    if (c.survive.gap(prey) > 2.8) {
      const ok = await c.nav.go(goal.near(p, 1.6), { timeout: 500, stall: 200, soft: true, until: () => !alive() || c.survive.gap(prey) < 2.6 || prey.position.distanceTo(p) > 4 });
      if (!ok) { (c.badPrey ??= new Set()).add(prey.id); throw new Fail("prey_unreachable", prey.name); }
      continue;
    }
    const w = c.inv.weapon();
    if (w) await c.act.hold(w);
    await c.bot.lookAt(prey.position.offset(0, (prey.height ?? 1) * 0.5, 0), true);
    await c.tick();
    c.bot.attack(prey);
    hits++;
    await c.tick(/sword/.test(w?.name ?? "") ? 13 : 10);
  }
  const where = prey.position.clone();
  if (alive()) { (c.badPrey ??= new Set()).add(prey.id); throw new Fail("prey_escaped", prey.name); }
  c.journal.note(`${prey.name}: ${hits} hits`);
  await c.tick(20);
  await c.act.collect(where, { radius: 6, timeout: 160 });
}

/** Nothing around: walk 50 blocks at a time in one direction. */
export async function search(c) {
  const legs = (c.memory.preyLegs = (c.memory.preyLegs ?? 0) + 1);
  if (legs > 10) { c.memory.noPreyUntil = c.ticks + 24000; c.memory.preyLegs = 0; throw new Fail("no_prey"); }
  const f = c.nav.feet();
  const a = (c.memory.heading ??= Math.floor(Math.random() * 8)) * (Math.PI / 4);
  const ok = await c.nav.go(goal.xz({ x: Math.round(f.x + Math.cos(a) * 50), z: Math.round(f.z + Math.sin(a) * 50) }, 8), { timeout: 900, stall: 400, soft: true, until: () => !!nearest(c) });
  if (!ok) c.memory.heading = (c.memory.heading + 3) % 8;
  return true;
}
