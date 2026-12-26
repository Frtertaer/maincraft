/**
 * Looking for a landscape in the Nether: a square spiral around the place of arrival, in the rock, with a window wherever
 * there is a view. One call is one stretch of the way; the caller asks again until `seen` says yes.
 */
import { goal } from "../core/nav.js";
import { corner } from "../stages/fortress.js";
import { leg, peek, window } from "../nether/roam.js";

export async function scout(c, { key, step, seen, limit = 60 }) {
  const m = c.memory;
  const s = (m[key] ??= { legs: 0 });
  const st = (c.scouts ??= {})[key] ??= { looked: null, slow: 0 };
  if (s.legs > limit) return false;
  const home = m.netherHome ?? m.netherPortal ?? c.nav.feet();
  if (!m.netherHome) c.remember({ netherHome: { x: home.x, y: home.y, z: home.z } });
  const w = corner(s.legs);
  const to = { x: m.netherHome.x + w.x * step, z: m.netherHome.z + w.z * step };
  const a = c.nav.feet();
  let last = -99, hit = false;
  const wide = () => { if (c.ticks - last >= 20) { last = c.ticks; c.sight.scan({ range: 96, rays: 400 }); hit = !!seen(); } return hit; };
  const view = () => {
    const p = c.nav.feet();
    if (st.looked && Math.hypot(p.x - st.looked.x, p.z - st.looked.z) < 18) return false;
    return c.bot.entity.onGround && !!window(c, { rock: 3, min: 20 });
  };
  const ok = await leg(c, goal.xz(to, 24), { timeout: 1800, until: () => wide() || view() });
  const b = c.nav.feet();
  if (!hit && view()) {
    await peek(c, () => { last = -99; return wide(); }, window(c, { rock: 3, min: 20 }));
    st.looked = { x: b.x, z: b.z };
  }
  st.slow = !hit && Math.hypot(b.x - a.x, b.z - a.z) < 10 ? st.slow + 1 : 0;
  if (Math.hypot(b.x - to.x, b.z - to.z) <= 26 || st.slow >= 6) { s.legs++; st.slow = 0; c.remember({ [key]: s }); c.journal.log("scout", { what: key, leg: s.legs, ok, pos: c.where() }); }
  return true;
}
