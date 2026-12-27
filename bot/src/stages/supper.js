/**
 * Home for meat. There is nothing to eat in the Nether, and hearts come back only on a full stomach: a bot that ate everything on
 * a long search went on with four hearts until the next fireball. The way back is known and mostly dug by the bot itself.
 * In: the Nether, hurt, hungry, nothing to eat. Out: the overworld, where the meals stage packs the bag again.
 */
import { Fail } from "../core/errors.js";
import { goal } from "../core/nav.js";
import { canMakePick, digsLeft, install, leg, price, roof } from "../nether/roam.js";
import leaveNether from "./leave_nether.js";

/** Nothing to eat and too few hearts to go on. `limit` is higher for those who mean to fight. */
export const starving = (c, limit = 12) => c.dimension === "nether" && !!c.memory.netherPortal && !c.memory.netherDone && c.bot.food < 18 && c.bot.health < limit && !c.inv.food();

/** No pickaxe and nothing to make one of: with bare hands a metre of tunnel takes four seconds and gives no block. Five runs spent their last two hours so. */
export const toolless = (c) => c.dimension === "nether" && !!c.memory.netherPortal && !c.memory.netherDone && c.inv.count("blaze_rod") < 7 && digsLeft(c) < enough(c) && !canMakePick(c);
/** The way home is a tunnel as well: turned back with thirty digs left, one took fifty thousand ticks for three hundred metres with bare hands. At the cage only the farm itself has to be paid for. */
const enough = (c) => { const p = c.memory.netherPortal, f = c.nav.feet(); return c.memory.spawner ? 30 : Math.min(220, 30 + Math.hypot(f.x - p.x, f.z - p.z) * 1.2); };

export default {
  name: "supper",
  budget: 30000,
  attempts: 12,
  done(c) {
    if (c.dimension === "overworld" && c.memory.supper) c.remember({ supper: false, packed: false, quarried: false });
    if (c.dimension !== "nether") return true;
    if (!c.memory.supper && toolless(c)) { c.remember({ supper: true }); c.journal.note(`no pickaxe, wood ${c.inv.count(/_(log|planks|stem)$/)}, stone ${c.inv.count(["cobblestone", "cobbled_deepslate", "blackstone"])}: home for tools`); }
    if (!c.memory.supper && starving(c)) { c.remember({ supper: true }); c.journal.note(`nothing to eat, hp ${c.bot.health.toFixed(1)}, food ${c.bot.food}: home for meat, portal ${JSON.stringify(c.memory.netherPortal)}`); }
    return !c.memory.supper;
  },
  async run(c) {
    install(c);
    const p = c.memory.netherPortal, f = c.nav.feet();
    if (Math.hypot(f.x - p.x, f.y - p.y, f.z - p.z) > 6) {
      // in caves the ghasts have it: the long part of the way goes under the roof while there is something to dig with
      const far = Math.hypot(f.x - p.x, f.z - p.z);
      if (far > 70 && digsLeft(c) > far) {
        await leg(c, roof(goal.xz(p, 28)), { mode: "mole", timeout: 3000, rock: true, plan: { cave: 20, openAir: 45 } });
        const q = c.nav.feet();
        if (Math.hypot(q.x - f.x, q.z - f.z) > 12) return true;
      }
      const ok = await leg(c, goal.near(p, 4), { mode: "mole", timeout: 3000, plan: { cave: 20, openAir: 25, weight: 2, maxNodes: 120000, extra: price(c, [60, 25]) } });
      const q = c.nav.feet();
      if (!ok && Math.hypot(q.x - p.x, q.y - p.y, q.z - p.z) > 6) {
        if (Math.hypot(q.x - f.x, q.y - f.y, q.z - f.z) < 3) throw new Fail("no_way_home");
        return true;
      }
    }
    c.tube = false;
    await leaveNether.run(c);
    return true;
  },
};
