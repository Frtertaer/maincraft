/**
 * Food after the iron kit is made. Health only comes back on a full stomach, so an empty bag in the lava caves is death by the
 * third skeleton. Below LOW points the bot leaves what it does, goes up for meat by day, cooks it and comes back.
 * In: overworld. Out: at least FULL points when it was outside anyway, LOW elsewhere (a steak is 8).
 */
import { Fail } from "../core/errors.js";
import { ascend, openSky } from "../core/camp.js";
import { nearest, kill, search, daylight } from "./hunt.js";
import { cook } from "./stone.js";
import wood, { logs } from "./wood.js";

export const LOW = 16, FULL = 64;
/**
 * What goes along into the Nether, gathered once, right after the iron kit. There is nothing to eat down there, and hearts come
 * back only on a full stomach: a fight for the rods costs three or four steaks, the way to it as many again. Bots that went in
 * with four or five pieces of meat ended with eight hearts and no way to get them back.
 */
export const PACK = 104;
/** Handles for some fifty pickaxes: a long search for the fortress wears out one every sixty metres, and there are few trees down there. */
const TIMBER = 14;
const timber = (c) => c.memory.packed || !c.memory.kit || logs(c) >= TIMBER;
/** The second time the fortress is known and the days are counted: half a bag will do. */
const full = (c) => (c.memory.trips ? 56 : PACK);
const low = (c) => (c.memory.packed ? LOW : full(c));
const pack = (c) => { if (!c.memory.packed && c.memory.kit && supply(c) >= full(c) && logs(c) >= TIMBER) { c.remember({ packed: true }); c.journal.note(`food for the Nether: ${supply(c)} points`); } };
const fed = (c) => supply(c) >= (openSky(c) && daylight(c) ? Math.max(FULL, low(c)) : low(c));
const RAW = { beef: 8, porkchop: 8, mutton: 6, chicken: 6, rabbit: 5 };
const raw = (c) => Object.entries(RAW).reduce((s, [n, p]) => s + c.inv.count(n) * p, 0);
/** Points in the bag once everything is cooked. */
export const supply = (c) => c.inv.items.reduce((s, i) => s + (RAW[i.name] ? RAW[i.name] * i.count : 0), 0) + c.inv.foodBank({ skip: RAW });
const rest = (c) => (c.memory.noPreyUntil ?? -1) > c.ticks;

export default {
  name: "meals",
  budget: 16000, // a night may have to be sat out first
  attempts: 8,
  done: (c) => pack(c) || c.dimension !== "overworld" || !!c.memory.netherDone
    || ((rest(c) || (fed(c) && timber(c))) && (!raw(c) || (c.rawUntil ?? -1) > c.ticks)),

  async run(c) {
    const enough = fed(c) || rest(c) || (supply(c) >= low(c) && !daylight(c));
    if (enough) {
      try { await cook(c, { keep: 1 }); } catch (e) { if (!(e instanceof Fail)) throw e; c.rawUntil = c.ticks + 6000; c.journal.note(`meals: ${e.reason}, eaten raw`); }
      if (!fed(c) || timber(c)) return true;
    }
    if (!daylight(c)) {
      if (!c.nav.sealed()) await c.nav.bunker();
      while (!daylight(c)) await c.tick(20);
    }
    if (enough) return wood.run(c);
    if (!(await ascend(c))) throw new Fail("no_way_up");
    const prey = nearest(c);
    if (!prey) return search(c);
    c.memory.preyLegs = 0;
    await kill(c, prey);
    return true;
  },
};
