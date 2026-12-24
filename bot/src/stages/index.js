/** The route, in order. The runner always works on the first stage whose done() is false. */
import wood from "./wood.js";
import hunt from "./hunt.js";
import stone from "./stone.js";
import iron from "./iron.js";
import fortress from "./fortress.js";
import rods from "./rods.js";

export const ROUTE = [wood, hunt, stone, iron, fortress, rods];
