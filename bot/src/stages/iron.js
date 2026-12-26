/**
 * Iron for everything the portal and the Nether need. Order matters on hardcore: shield, pickaxe, armour, then the rest.
 * Result = the hand-over to the portal stage, see README.
 */
import { Fail } from "../core/errors.js";
import { furnaces } from "./stone.js";
import { fuelFor } from "./fuel.js";

/** name, how many, ingots each, extra condition of being done */
const ORDER = [
  ["shield", 1, 1], ["iron_pickaxe", 1, 3], ["iron_chestplate", 1, 8], ["iron_leggings", 1, 7], ["iron_helmet", 1, 5], ["iron_boots", 1, 4], ["iron_sword", 1, 2], ["bucket", 2, 3], ["iron_ingot", 1, 1], ["shield", 3, 1], // one ingot is for the lighter; a farm at the blaze cage eats up a whole shield, and without one every fireball lands
];
const BETTER = { iron_pickaxe: /^(iron|diamond|netherite)_pickaxe$/, iron_sword: /^(iron|diamond|netherite)_sword$/, iron_chestplate: /^(iron|diamond|netherite)_chestplate$/, iron_leggings: /^(iron|diamond|netherite)_leggings$/, iron_helmet: /^(iron|diamond|netherite)_helmet$/, iron_boots: /^(iron|diamond|netherite)_boots$/, bucket: /^(bucket|water_bucket|lava_bucket)$/, iron_ingot: /^(iron_ingot|flint_and_steel)$/ };

const worn = (c, what) => { const m = c.inv.match(what); return c.bot.inventory.slots.slice(5, 9).some((i) => i && m(i.name)); };
const got = (c, name, n) => c.inv.count(BETTER[name] ?? name) + (worn(c, BETTER[name] ?? name) ? 1 : 0) >= n;
export const missing = (c) => ORDER.filter(([name, n]) => !got(c, name, n));
const cost = (c) => missing(c).reduce((s, [name, n, k]) => s + (n - c.inv.count(BETTER[name] ?? name)) * k + (n === 3 ? 1 : 0), 0);
const ingots = (c) => c.inv.count("iron_ingot");
const rawIron = (c) => c.inv.count(["raw_iron", "iron_ore", "deepslate_iron_ore"]);

export default {
  name: "iron",
  budget: 24000,
  attempts: 10,
  done: (c) => missing(c).length === 0,

  async run(c) {
    try { return await this.step(c); } catch (e) {
      // no wood for a handle or the fire: one trip up for a tree is cheaper than looking for coal in the dark
      if (e instanceof Fail && /^no_(wood|fuel)$/.test(e.reason)) { c.journal.note(`${e.reason}: up for a tree`); c.remember({ short: true }); return true; }
      throw e;
    }
  },
  async step(c) {
    const next = missing(c)[0];
    const [name, many, price] = next;
    // craft what the ingots allow
    if (ingots(c) >= price + (many === 3 ? 1 : 0)) {
      if (!(await c.act.make(name, (/^(bucket|shield)$/.test(name) ? c.inv.count(name) : 0) + 1))) throw new Fail(c.act.why ?? "craft", name);
      await c.inv.wear();
      return true;
    }
    // smelt in batches: the first ingots at once, armour in bigger loads
    const batch = Math.min(cost(c) - ingots(c), name === "shield" || name === "iron_pickaxe" ? 4 : 12);
    if (rawIron(c) >= batch) {
      const raw = c.inv.find(["raw_iron", "iron_ore", "deepslate_iron_ore"]);
      const fuel = await fuelFor(c, raw.count);
      if (!c.nav.sealed()) await c.nav.bunker();
      await furnaces(c, Math.ceil(raw.count / 3));
      const before = ingots(c);
      await c.act.smelt(raw.name, "iron_ingot", raw.count, { fuel });
      if (ingots(c) <= before) throw new Fail("smelt");
      return true;
    }
    await spares(c);
    await c.mine.ore("iron", batch, {
      until: () => pickUses(c) < 15 || c.mine.next(["coal"], 8) !== null && c.inv.count("coal") < 16,
    });
    // coal on the way is fuel
    const coal = c.inv.count("coal") < 16 ? c.mine.next(["coal"], 10) : null;
    if (coal) await c.mine.take(coal);
    return true;
  },
};

const pickUses = (c) => c.inv.items.filter((i) => /_pickaxe$/.test(i.name) && !/^(wooden|golden)/.test(i.name)).reduce((s, i) => s + c.inv.usesLeft(i), 0);

/** Two stone pickaxes ahead of the work; the iron one is kept for the portal. */
async function spares(c) {
  if (pickUses(c) >= 60) return;
  if (!(await c.act.make("stone_pickaxe", c.inv.count("stone_pickaxe") + 2))) {
    if (pickUses(c) < 5) throw new Fail(c.act.why ?? "craft", "pickaxe");
  }
}
