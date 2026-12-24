/** The route, in order. The runner always works on the first stage whose done() is false. */
import wood from "./wood.js";
import hunt from "./hunt.js";
import stone from "./stone.js";
import iron from "./iron.js";
import { TO_NETHER } from "./portal.js";
import fortress from "./fortress.js";
import rods from "./rods.js";
import pearls from "./pearls.js";
import eyes from "./eyes.js";
import leaveNether from "./leave_nether.js";
import stronghold from "./stronghold.js";
import endPortal from "./end_portal.js";

/** The iron kit was complete once: a worn out pickaxe or an eaten steak is no reason to go back. Losing it all is (see main.js). */
const kit = { name: "kit", done: (c) => !!c.memory.kit, async run(c) { c.remember({ kit: true }); return true; } };
const early = [wood, hunt, stone, iron].map((s) => ({ ...s, done: (c) => !!c.memory.kit || s.done(c) }));

export const ROUTE = [...early, kit, ...TO_NETHER, fortress, rods, pearls, eyes, leaveNether, stronghold, endPortal];

/** The stand starts in the middle of the game: LIVE_STAGE -> the first stage that matters there. */
export const START = { pearls: "pearls", stronghold: "eyes", portalroom: "eyes" };
export const routeFrom = (name) => { const i = ROUTE.findIndex((s) => s.name === name); return i > 0 ? ROUTE.slice(i) : ROUTE; };
