/** Under the ground with a wooden pickaxe: stone tools, a furnace, building blocks, cooked food. */
import { Fail } from "../core/errors.js";
import { goal } from "../core/nav.js";

const COBBLE = ["cobblestone", "cobbled_deepslate", "blackstone"];
const PICK = /^(stone|iron|diamond|netherite)_pickaxe$/;
const RAW = { beef: "cooked_beef", porkchop: "cooked_porkchop", mutton: "cooked_mutton", chicken: "cooked_chicken", rabbit: "cooked_rabbit", cod: "cooked_cod", salmon: "cooked_salmon", potato: "baked_potato" };
const raw = (c) => Object.keys(RAW).find((n) => c.inv.has(n));

export default {
  name: "stone",
  budget: 9000,
  done: (c) => c.inv.has(PICK) && c.inv.has(/^(stone|iron|diamond|netherite)_sword$/) && c.inv.has("furnace") && c.inv.countBlocks() >= 40 && !raw(c),

  async run(c) {
    if (!c.inv.has(/_pickaxe$/) && !(await c.act.make("wooden_pickaxe"))) throw new Fail("no_wood");
    const need = async (n) => { if (c.inv.count(COBBLE) < n) await dig(c, n); };
    if (!c.inv.has(PICK)) {
      await need(3);
      if (!(await c.act.make("stone_pickaxe"))) throw new Fail("no_wood", "stone pickaxe");
    }
    if (!c.inv.has(/^(stone|iron|diamond|netherite)_sword$/)) { await need(2); if (!(await c.act.make("stone_sword"))) throw new Fail("no_wood", "stone sword"); }
    if (!c.inv.has("furnace")) { await need(8); if (!(await c.act.make("furnace"))) throw new Fail("no_furnace"); }
    await need(48);
    if (raw(c)) await cook(c);
  },
};

/** Go down through rock until enough cobblestone was picked up. */
async function dig(c, n) {
  const f = c.nav.feet();
  const enough = () => c.inv.count(COBBLE) >= n;
  const ok = await c.nav.go(goal.y(Math.max(c.cells.grid.minY + 20, f.y - 12)), { mode: "mole", timeout: 2500, until: enough, soft: true });
  if (enough()) return;
  // at the bottom of the leg, or no way down here: move sideways
  const a = Math.floor(Math.random() * 4) * (Math.PI / 2);
  await c.nav.go(goal.xz({ x: Math.round(f.x + Math.cos(a) * (ok ? 12 : 30)), z: Math.round(f.z + Math.sin(a) * (ok ? 12 : 30)) }, 2), { mode: ok ? "mole" : "walk", timeout: 2500, until: enough, soft: true });
}

/** Cook everything raw behind closed walls. Fuel: coal, else planks. */
export async function cook(c) {
  if (!c.nav.sealed()) await c.nav.bunker();
  for (let n = raw(c); n; n = raw(c)) {
    const k = c.inv.count(n);
    let fuel = ["coal", "charcoal"];
    if (!c.inv.has(fuel)) {
      const p = await c.act.planks(Math.min(8, Math.ceil(k / 1.5)));
      if (!p) throw new Fail("no_fuel");
      fuel = [p];
    }
    if (!(await c.act.smelt(n, RAW[n], k, { fuel })) && c.inv.count(n) >= k) throw new Fail("cook", n);
  }
}
