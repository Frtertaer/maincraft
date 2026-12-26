/**
 * Looking for a landscape in the Nether: from stop to stop under the ceiling, in the rock, and at every stop one look down
 * from the edge of the widest cave around (stages/fortress.js does the same for its own map). One call is one stretch of
 * the way; the caller asks again until `seen` says yes.
 */
import { goal } from "../core/nav.js";
import { leg } from "../nether/roam.js";
import { roof, skylight } from "../stages/fortress.js";

const CELL = 128, VIEW = 84;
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
  let last = 0, hit = false;
  const see = () => { if (c.ticks - last >= 20) { last = c.ticks; hit = !!look(); } return hit; };
  const here = () => far(c.nav.feet(), to) <= 40;
  const ok = here() || (await leg(c, roof(goal.xz(to, 30)), { timeout: 2400, until: () => see() || (c.bot.entity.onGround && !been.some((b) => far(b, c.nav.feet()) < VIEW)) }));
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
