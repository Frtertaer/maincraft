/** Under the ground with a wooden pickaxe: stone tools, a furnace, building blocks, cooked food. */
import { Fail } from "../core/errors.js";
import { goal } from "../core/nav.js";
import { fuelFor } from "./fuel.js";
import { openSky } from "../core/camp.js";

const COBBLE = ["cobblestone", "cobbled_deepslate", "blackstone"];
const PICK = /^(stone|iron|diamond|netherite)_pickaxe$/;
const RAW = { beef: "cooked_beef", porkchop: "cooked_porkchop", mutton: "cooked_mutton", chicken: "cooked_chicken", rabbit: "cooked_rabbit", cod: "cooked_cod", salmon: "cooked_salmon", potato: "baked_potato" };
/** A pickaxe with one blow left is no pickaxe. */
const pick = (c, re = PICK) => c.inv.items.some((i) => re.test(i.name) && c.inv.usesLeft(i) > 1);
const raw = (c) => Object.keys(RAW).find((n) => c.inv.has(n));

export default {
  name: "stone",
  budget: 9000,
  done: (c) => pick(c) && c.inv.has(/^(stone|iron|diamond|netherite)_sword$/) && c.inv.has("furnace") && c.inv.countBlocks() >= 40 && !raw(c),

  async run(c) {
    try { return await this.step(c); } catch (e) {
      // nothing left to make a handle or a fire from: a tree is the only way on
      if (e instanceof Fail && /^no_(wood|fuel|pickaxe)$/.test(e.reason) && !c.memory.short) { c.journal.note(`${e.reason}: up for a tree`); c.remember({ short: true }); return true; }
      throw e;
    }
  },
  async step(c) {
    if (!pick(c, /_pickaxe$/) && !(await c.act.make("stone_pickaxe", c.inv.count("stone_pickaxe") + 1)) && !(await c.act.make("wooden_pickaxe", c.inv.count("wooden_pickaxe") + 1))) throw new Fail(c.act.why ?? "craft");
    const need = async (n) => { for (let k = 0; c.inv.count(COBBLE) < n; k++) { if (k > 6) throw new Fail("no_stone"); await dig(c, n); } };
    if (!pick(c)) {
      await need(3);
      if (!(await c.act.make("stone_pickaxe", c.inv.count("stone_pickaxe") + 1))) throw new Fail(c.act.why ?? "craft", "stone pickaxe");
    }
    if (!c.inv.has(/^(stone|iron|diamond|netherite)_sword$/)) { await need(2); if (!(await c.act.make("stone_sword"))) throw new Fail(c.act.why ?? "craft", "stone sword"); }
    if (!c.inv.has("furnace")) { await need(8); if (!(await c.act.make("furnace"))) throw new Fail("no_furnace"); }
    await need(48);
    if (raw(c)) await cook(c);
  },
};

/** Go down through rock until enough cobblestone was picked up. */
async function dig(c, n) {
  const f = c.nav.feet();
  const enough = () => c.inv.count(COBBLE) >= n;
  // not below the iron: deeper there are only bigger caves, and bridges over them eat the stone as fast as it comes
  const down = Math.max(8, f.y - 12);
  const ok = f.y - down > 2 && await c.nav.go(goal.y(down), { mode: "mole", timeout: 2500, until: enough, soft: true });
  if (enough()) return;
  // at the bottom of the leg, or no way down here: move sideways
  const a = Math.floor(Math.random() * 4) * (Math.PI / 2);
  await c.nav.go(goal.xz({ x: Math.round(f.x + Math.cos(a) * (ok ? 12 : 30)), z: Math.round(f.z + Math.sin(a) * (ok ? 12 : 30)) }, 2), { mode: ok || !openSky(c) ? "mole" : "walk", timeout: 2500, until: enough, soft: true });
}

/** Cook everything raw behind closed walls, up to three kinds at once. Fuel: coal, else planks. */
export async function cook(c, opt) {
  for (let guard = 0; raw(c) && guard < 6; guard++) {
    const jobs = Object.keys(RAW).filter((n) => c.inv.has(n)).map((n) => [n, c.inv.count(n)]);
    const total = jobs.reduce((x, [, n]) => x + n, 0);
    const fuel = await fuelFor(c, total, opt);
    if (!c.nav.sealed()) await c.nav.bunker();
    await furnaces(c, Math.ceil(total / 3));
    if (!(await c.act.smeltAll(jobs, { fuel }))) throw new Fail("cook");
  }
}
/** Up to three furnaces, as long as cobblestone is not needed for walls. */
export async function furnaces(c, want) {
  const can = Math.floor((c.inv.count(["cobblestone", "cobbled_deepslate"]) - 16) / 8) + c.inv.count("furnace");
  if (!(await c.act.make("furnace", Math.max(1, Math.min(3, want, can)))) && !c.inv.has("furnace")) throw new Fail("no_furnace");
}
