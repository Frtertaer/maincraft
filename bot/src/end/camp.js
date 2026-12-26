/** Nights on the way over the surface: the camp itself is the common one (core/camp.js). */
import { isNight, nightCamp as camp } from "../core/camp.js";
export { isNight };

/** Worth stopping now: it is dark, the bot is on the surface, and the last look for a place was not in vain. */
export const campTime = (c) => isNight(c) && c.nav.feet().y > 50 && !c.bot.entity.isInWater && (c.noCampUntil ?? 0) < c.ticks;

export async function nightCamp(c) {
  const ok = await camp(c);
  if (!ok) c.noCampUntil = c.ticks + 1200;
  return ok;
}
