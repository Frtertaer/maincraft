/** The route, in order. The runner always works on the first stage whose done() is false. */
import wood from "./wood.js";
import hunt from "./hunt.js";
import stone from "./stone.js";
import iron from "./iron.js";
import eyes from "./eyes.js";
import stronghold from "./stronghold.js";
import endPortal from "./end_portal.js";

export const ROUTE = [wood, hunt, stone, iron, eyes, stronghold, endPortal];

/** The stand starts in the middle of the game: LIVE_STAGE -> the first stage that matters there. */
export const START = { pearls: "eyes", stronghold: "eyes", portalroom: "eyes" };
export const routeFrom = (name) => { const i = ROUTE.findIndex((s) => s.name === name); return i > 0 ? ROUTE.slice(i) : ROUTE; };
