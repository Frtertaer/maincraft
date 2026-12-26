/** Tools for a long search underground: an iron pickaxe lasts 250 blocks, a big stronghold takes more. */
import { ensureBoat } from "./boat.js";

const PICK = /_pickaxe$/;
/** A table needs ground: there is no use in trying afloat. */
export const firm = (c) => c.bot.entity.onGround && !c.bot.entity.isInWater;

/** What the way may need and what cannot be made at sea: a boat, a shovel for the sea bed. */
export async function outfit(c) {
  if ((c.outfitTry ?? -1e9) > c.ticks - 6000 || c.nav.feet().y < 50 || !firm(c)) return;
  c.outfitTry = c.ticks;
  if (!c.inv.has(/_shovel$/)) await c.act.make("stone_shovel");
  await ensureBoat(c);
}

/** Keep a hundred blocks of pickaxe in the bag: stone ones are made on the spot from what was dug. */
export async function ensurePick(c, least = 100) {
  const left = () => c.inv.items.filter((i) => PICK.test(i.name)).reduce((s, i) => s + Math.max(0, c.inv.usesLeft(i) - 1), 0);
  if (left() >= least) return true;
  if ((c.noPickUntil ?? 0) > c.ticks || !firm(c)) return left() > 0;
  const ok = await c.act.make("stone_pickaxe", c.inv.count("stone_pickaxe") + 1);
  c.journal.log("end", { what: "pickaxe", ok, left: left(), why: ok ? undefined : c.act.why });
  if (!ok) c.noPickUntil = c.ticks + 1200;
  return left() > 0;
}
