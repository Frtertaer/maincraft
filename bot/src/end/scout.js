/**
 * Looking for a landscape in the Nether: from stop to stop in the rock, and at every stop one look down
 * from the edge of the widest cave around (stages/fortress.js does the same for its own map). One call is one stretch of
 * the way; the caller asks again until `seen` says yes.
 */
import { goal } from "../core/nav.js";
import { hot, leg, price } from "../nether/roam.js";
import { skylight } from "../stages/fortress.js";

const CELL = 176, VIEW = 112; // a forest is wider than the gap between two looks
/** Nobody hunts us and the fortress is behind: the open ground is as good as a tunnel, five times faster and free of charge. */
const away = (c) => (hot(c) ? {} : { cave: 6, openAir: 6, extra: price(c, [70, 22]) });
/** Every metre up or down is a metre of tunnel and two uses of a pickaxe: stay about where we are, above the lava sea. */
const level = (c, g) => { const y = Math.max(50, Math.min(100, c.nav.feet().y)); return { done: g.done, h: (a, b, d) => g.h(a, b, d) + Math.max(0, Math.abs(b - y) - 10) * 8 }; };
const far = (p, q) => Math.hypot(p.x - q.x, p.z - q.z);

/** @param look () => bool: scan for it and say whether it is in sight; called often, about once a second */
export async function scout(c, { key, look, limit = 60 }) {
  const m = c.memory;
  const been = m[key] ?? [];
  if (been.length > limit) return false;
  const me = c.nav.feet(), home = m.netherHome ?? me;
  // the nearest square that no look has covered yet
  let to = null;
  const X = Math.floor(me.x / CELL), Z = Math.floor(me.z / CELL);
  for (let i = X - 5; i <= X + 5; i++) for (let k = Z - 5; k <= Z + 5; k++) {
    const p = { x: (i + 0.5) * CELL, z: (k + 0.5) * CELL };
    if (been.some((b) => far(b, p) < VIEW)) continue;
    const s = far(p, me) + 0.25 * far(p, home);
    if (!to || s < to.s) to = { ...p, s };
  }
  if (!to) return false;
  // the fortress may have more than one cage: out of its reach first, and later ways lead around it
  wary(c);
  const cage = c.sight.known("spawner").find((p) => far(p, me) < 28 && Math.abs(p.y - me.y) < 24);
  if (cage) await clearOf(c, cage, 48);
  let last = 0, hit = false;
  const see = () => { if (c.ticks - last >= 20) { last = c.ticks; wary(c); hit = !!look(); } return hit; };
  const here = () => far(c.nav.feet(), to) <= 40;
  const ok = here() || (await leg(c, level(c, goal.xz(to, 30)), { timeout: 3000, until: () => see() || (c.bot.entity.onGround && been.length > 0 && !been.some((b) => far(b, c.nav.feet()) < CELL)), plan: away(c) }));
  if (!hit) hit = await skylight(c, () => { last = -99; return see(); });
  const p = c.nav.feet();
  if (!hit) {
    been.push({ x: p.x, z: p.z });
    if (!ok && far(p, me) < 16) been.push({ x: Math.round(to.x), z: Math.round(to.z) }); // no way there
    c.remember({ [key]: been });
  }
  c.journal.log("scout", { what: key, stops: been.length, to: [to.x, to.z], ok: !!ok, hit, pos: c.where(), ticks: c.ticks });
  return true;
}

/** Cages in sight, and places where blazes hover: they never leave their own. */
function wary(c) {
  const spots = (c.survive.spots ??= []);
  const at = [...c.sight.known("spawner"), ...Object.values(c.bot.entities).filter((e) => e.name === "blaze" && (c.survive.canSee(e) || c.survive.gap(e) < 16)).map((e) => e.position)];
  for (const p of at) if (!spots.some((s) => s.r === 32 && far(s, p) < 12)) spots.push({ x: p.x, y: p.y, z: p.z, r: 32, cost: 200, until: Infinity });
}

/** Out of the neighbourhood of a blaze spawner: through the rock below it, and never back through that place. */
export async function clearOf(c, p, dist = 64) {
  const spots = (c.survive.spots ??= []);
  if (!spots.some((s) => s.r === 32 && far(s, p) < 4)) spots.push({ x: p.x, y: p.y, z: p.z, r: 32, cost: 200, until: Infinity });
  if (c.cleared) dist = 24; // once out, the zone above keeps the way off it
  const low = Math.max(42, p.y - 24), dense = { cave: 40, openAir: 80, weight: 2, maxNodes: 120000 };
  for (let k = 0; k < 10 && far(c.nav.feet(), p) < dist - 4; k++) {
    const f = c.nav.feet();
    // first straight down inside the pillar: beside it is the air that belongs to the blazes
    const sink = f.y > low + 3 && far(f, p) < 24;
    const g = goal.away([p], dist);
    const ok = sink
      ? await leg(c, { done: (a, b) => b <= low, h: (a, b, d) => Math.max(0, b - low) * 12 + far({ x: a, z: d }, f) * 14 }, { mode: "mole", timeout: 1600, plan: { ...dense, maxY: f.y } })
      : await leg(c, { done: g.done, h: (a, b, d) => g.h(a, b, d) + Math.max(0, b - low - 8) * 12 }, { mode: "mole", timeout: 2400, plan: { ...dense, maxY: Math.max(f.y, low + 2) } });
    c.journal.log("scout", { what: sink ? "sink" : "clear_of", ok, left: Math.round(dist - far(c.nav.feet(), p)), pos: c.where(), hp: +c.bot.health.toFixed(1) });
  }
  c.cleared = true;
}
