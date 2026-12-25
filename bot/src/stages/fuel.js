/** Something to burn for n items. Coal first; wood only while enough stays for tools. Only the first stage under the ground digs for coal, later ones fail with no_fuel and go for a tree. */
import { Fail } from "../core/errors.js";

const COAL = ["coal", "charcoal"];
const KEEP = 5; // logs worth of wood for sticks, a table and a shield

export async function fuelFor(c, n, { keep = KEEP } = {}) {
  if (c.inv.count(COAL) * 8 >= n) return COAL;
  const wood = c.inv.count(/_log$|_stem$/) + c.inv.count(/_planks$/) / 4;
  const planks = Math.ceil(n / 1.5) + 2;
  if (wood - planks / 4 >= keep) {
    const p = await c.act.planks(planks);
    if (p) return [p];
  }
  if (c.inv.has(COAL)) return COAL; // a part is better than nothing
  if (c.stage !== "stone") throw new Fail("no_fuel");
  c.journal.note("no fuel: digging for coal");
  await c.mine.ore("coal", 6);
  if (!c.inv.has(COAL)) throw new Fail("no_fuel");
  return COAL;
}
