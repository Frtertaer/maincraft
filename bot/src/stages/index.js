/** The route, in order. The runner always works on the first stage whose done() is false. */
import wood from "./wood.js";
import { TO_NETHER } from "./portal.js";

export const ROUTE = [wood, ...TO_NETHER];
