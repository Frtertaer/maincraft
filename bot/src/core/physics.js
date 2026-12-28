/**
 * The physics library of the client compares box and wall without any tolerance, and 32.3 - 0.3 is 31.999999999999996: at such a wall
 * the body counts as already inside, walks 0.02 into the stone, and the server puts it back with no speed left. Again on every tick:
 * who swam against a lintel that way hung there, neither sinking nor rising, until the air was gone. The game itself allows 1e-7.
 */
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const E = 1e-7;

export function fixPhysics() {
  const P = require("prismarine-physics/lib/aabb.js").prototype;
  const over = (a, b, k) => a[`max${k}`] - b[`min${k}`] > E && b[`max${k}`] - a[`min${k}`] > E;
  const along = (k, p, q) => {
    const lo = `min${k}`, hi = `max${k}`;
    return function (other, d) {
      if (!over(this, other, p) || !over(this, other, q)) return d;
      if (d > 0 && other[hi] <= this[lo] + E) return Math.min(Math.max(0, this[lo] - other[hi]), d);
      if (d < 0 && other[lo] >= this[hi] - E) return Math.max(Math.min(0, this[hi] - other[lo]), d);
      return d;
    };
  };
  P.computeOffsetX = along("X", "Y", "Z");
  P.computeOffsetY = along("Y", "X", "Z");
  P.computeOffsetZ = along("Z", "X", "Y");
}
