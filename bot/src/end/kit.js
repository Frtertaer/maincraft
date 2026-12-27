/** Tools for a long search underground: an iron pickaxe lasts 250 blocks, a big stronghold takes more. */
import { ensureBoat } from "./boat.js";
import { Fail } from "../core/errors.js";

const PICK = /_pickaxe$/;
/** A table needs ground: there is no use in trying afloat. */
export const firm = (c) => c.bot.entity.onGround && !c.bot.entity.isInWater;

/** What the way may need and what cannot be made at sea: a boat, a shovel for the sea bed. */
export async function outfit(c) {
  if ((c.outfitTry ?? -1e9) > c.ticks - 6000 || c.nav.feet().y < 50 || !firm(c)) return;
  c.outfitTry = c.ticks;
  await room(c, 8, 1);
  if (!c.inv.has(/_shovel$/)) await c.act.make("stone_shovel");
  // thirty endermen wear an iron sword out, and without one the bot hides from every spider
  if (!c.inv.items.some((i) => /_sword$/.test(i.name) && c.inv.usesLeft(i) > 40)) await c.act.make("stone_sword", c.inv.count("stone_sword") + 1);
  await ensureBoat(c);
}

/** Keep a hundred blocks of pickaxe in the bag: stone ones are made on the spot from what was dug. */
export async function ensurePick(c, least = 100) {
  const left = () => c.inv.items.filter((i) => PICK.test(i.name)).reduce((s, i) => s + Math.max(0, c.inv.usesLeft(i) - 1), 0);
  if (left() >= least) return true;
  if ((c.noPickUntil ?? 0) > c.ticks || !firm(c)) return left() > 0;
  await room(c, 5); // a full bag has no place for what is made
  const ok = await c.act.make("stone_pickaxe", c.inv.count("stone_pickaxe") + 1);
  c.journal.log("end", { what: "pickaxe", ok, left: left(), why: ok ? undefined : c.act.why });
  if (!ok) c.noPickUntil = c.ticks + 1200;
  return left() > 0;
}

/** A full bag picks up nothing, neither pearls nor logs. What the route needs no more goes first, then the rock beyond `rock` stacks. */
const TRASH = /^(glowstone_dust|redstone|.*_wool|sandstone|raw_iron|quartz|gold_nugget|iron_nugget|nether_brick_fence|warped_wart_block|wooden_.*|stone_(shovel|hoe)|golden_.*|warped_(nylium|roots|fungus)|crimson_.*|twisting_vines|nether_sprouts|soul_(sand|soil)|basalt|rotten_flesh|bone|magma_cream)$/; // feathers, flint, string and arrows are for the bow (archer.js)
export async function room(c, free = 3, rock = 3) {
  const { inv, bot } = c;
  for (let k = 0; k < 24 && inv.freeSlots() < free; k++) {
    const pile = inv.items.filter((i) => i.name === "netherrack" || i.name === "nether_bricks");
    const i = inv.items.find((i) => TRASH.test(i.name)) ?? (pile.length > rock ? pile.sort((a, b) => a.count - b.count)[0] : null);
    if (!i) { await inv.tidy({ keepFree: free }); break; }
    await c.quietly("toss", () => bot.tossStack(i), 40);
    await c.tick(2);
  }
}

/** A bow for the dragon: ten crystals and the beast itself take about seventy shots. A skeleton drops one that breaks after a few dozen. */
const SHOTS = 100;
const sound = (c, i) => i.name === "bow" && c.inv.usesLeft(i) >= SHOTS;
export const strung = (c) => c.inv.items.some((i) => sound(c, i));
/** Three strings are there: make the bow and leave the worn ones, so that nobody takes them into the hand by mistake. */
export async function makeBow(c) {
  if (!(await c.act.make("stick", 3)) || !(await c.act.make("bow", c.inv.count("bow") + 1))) throw new Fail(c.act.why ?? "craft", "bow");
  for (const i of c.inv.items.filter((i) => i.name === "bow" && !sound(c, i))) await c.quietly("toss", () => c.bot.tossStack(i), 40);
  c.journal.log("end", { what: "bow", bows: c.inv.count("bow"), pos: c.where() });
}
