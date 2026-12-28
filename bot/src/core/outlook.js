/**
 * Where to walk on the surface when nothing useful is in sight: look around like a player on a hill does.
 * Rays go to the horizon in 16 directions; what counts is only the ground they actually reach. A sea is crossed only
 * when there is nothing else, and the bot does not turn back on its own steps.
 *
 *   const a = course(c, "wood" | "prey" | "water" | "land")    angle in radians
 *   await leg(c, "wood", 56, { until, timeout })       one leg that way; true when it got there (or until() fired)
 */
import vec3 from "vec3";
import { F } from "./cells.js";
import { goal } from "./nav.js";
const { Vec3 } = vec3;
const N = 16, NEAR = 16, FAR = 144, STEP = 8;
const TASTE = {
  wood: { leaves: 6, land: 1, water: -1 },
  prey: { leaves: 1, land: 1, grass: 1.5, water: -1.5 },
  water: { leaves: 0.3, land: 0.3, water: 5 },
  land: { leaves: 1, land: 1, water: -1 },
};

/** Top of a column as seen from above: [y, name] or null when the chunk is not there. */
function top(C, x, z, from) {
  if (C.at(x, 64, z) & F.VOID) return null;
  let y = from;
  while (y > 50 && C.at(x, y, z) & F.PASS && !(C.at(x, y, z) & F.WATER)) y--;
  return [y, C.name(x, y, z)];
}

export function survey(c, want) {
  const C = c.cells.refresh();
  const eye = c.act.eye();
  const t = TASTE[want];
  const up = Math.min(200, Math.ceil(eye.y) + 60);
  return Array.from({ length: N }, (_, i) => {
    const a = (i / N) * 2 * Math.PI;
    let score = 0, seen = 0;
    for (let d = NEAR; d <= FAR; d += STEP) {
      const x = Math.floor(eye.x + Math.cos(a) * d), z = Math.floor(eye.z + Math.sin(a) * d);
      const s = top(C, x, z, up);
      if (!s) break;
      if (!c.act.clearLine(eye, new Vec3(x + 0.5, s[0] + 1.3, z + 0.5), null, C)) continue;
      seen++;
      const near = 1.5 - d / FAR;
      const wet = s[1] === "water" || /ice$|kelp|seagrass/.test(s[1]);
      score += near * (wet ? t.water : /_leaves$|_log$/.test(s[1]) ? t.leaves : (t.land + (s[1] === "grass_block" ? t.grass ?? 0 : 0)));
    }
    return { a, score, seen };
  });
}

/** How much of the ground that way has been walked over already: circles in a desert were the end of five runs. */
function worn(c, a) {
  const p = c.act.eye();
  let n = 0;
  for (const [d, w] of [[50, 4], [100, 2]]) {
    const x = p.x + Math.cos(a) * d, z = p.z + Math.sin(a) * d;
    n += w * Math.min(3, (c.been ?? []).filter((q) => Math.hypot(q.x - x, q.z - z) < 44).length);
  }
  return n;
}

export function course(c, want) {
  const old = c.memory.course ?? Math.random() * 2 * Math.PI;
  const best = survey(c, want).map((q) => ({ ...q, s: q.score + 5 * Math.cos(q.a - old) - worn(c, q.a) })).sort((p, q) => q.s - p.s)[0];
  c.memory.course = best.a;
  return best.a;
}

export async function leg(c, want, far = 56, { timeout = 1200, stall = 500, until = null } = {}) {
  const f = c.nav.feet();
  const a = course(c, want);
  if (!(c.been ??= []).some((q) => Math.hypot(q.x - f.x, q.z - f.z) < 20)) { c.been.push({ x: f.x, z: f.z }); if (c.been.length > 150) c.been.shift(); }
  // forty metres at a run cost a point of hunger, at a walk nothing: with an empty bag the search is walked
  const sprint = c.bot.food > 13 || c.inv.foodBank() >= 10;
  const ok = await c.nav.go(goal.xz({ x: Math.round(f.x + Math.cos(a) * far), z: Math.round(f.z + Math.sin(a) * far) }, 8), { timeout, stall, soft: true, until, sprint, plan: f.y > 58 ? { minY: 56 } : {} }); // over the ground: a ravine is no short cut
  if (!ok) c.memory.course = a + 2 + Math.random() * 2; // a wall, a cliff or a sea: somewhere else
  return ok;
}
