/** The route, in order. The runner always works on the first stage whose done() is false. */
import wood from "./wood.js";
import hunt from "./hunt.js";
import stone from "./stone.js";
import iron from "./iron.js";
import meals from "./meals.js";
import { TO_NETHER } from "./portal.js";
import supper from "./supper.js";
import fortress from "./fortress.js";
import rods from "./rods.js";
import pearls from "./pearls.js";
import eyes from "./eyes.js";
import leaveNether from "./leave_nether.js";
import stronghold, { library } from "./stronghold.js";
import endPortal from "./end_portal.js";
import dragon from "./dragon.js";
import archer from "./archer.js";

/**
 * Facts that close whole parts of the route. They live in c.memory, survive a restart, and are taken back when they stop being true:
 *   kit         the iron kit was complete: a worn out pickaxe or an eaten steak is no reason to go back. Death takes it back (main.js)
 *   netherDone  all eyes are made, nothing is needed from the Nether any more. Taken back by death or by an unfilled frame (end_portal)
 *   dragonDead  the end
 */
const mark = (name, fact) => ({ name, done: (c) => !!c.memory[fact], async run(c) { c.remember({ [fact]: true }); return true; } });
const until = (fact, list) => list.map((s) => ({ ...s, done: (c) => !!c.memory[fact] || s.done(c) }));

export const ROUTE = until("dragonDead", [
  ...until("kit", [wood, hunt, stone, iron]), mark("kit", "kit"),
  meals, ...TO_NETHER,
  ...until("netherDone", [supper, fortress, rods, pearls, eyes]), mark("eyes_made", "netherDone"),
  leaveNether, archer, { ...mark("armed", "armed"), done: (c) => !!c.memory.armed || c.dimension !== "overworld" }, stronghold, library, endPortal, dragon,
]);

/** The stand starts in the middle of the game: LIVE_STAGE -> the first stage that matters there. */
export const START = { nether: "fortress", fortress: "fortress", pearls: "pearls", stronghold: "eyes", portalroom: "eyes", end: "dragon" };
export const routeFrom = (name) => { const i = ROUTE.findIndex((s) => s.name === name); return i > 0 ? ROUTE.slice(i) : ROUTE; };
