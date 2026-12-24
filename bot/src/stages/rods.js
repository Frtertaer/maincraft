/**
 * Blaze rods from a fortress spawner. Start: c.memory.spawner was seen by the bot. Result: enough rods (or what was made of
 * them) in the pockets, the bot closed in under the platform with full hearts.
 */
import vec3 from "vec3";
import { Fail } from "../core/errors.js";
import { goal } from "../core/nav.js";
import { Farm, layouts } from "../nether/cell.js";
const { Vec3 } = vec3;

export const RODS = 7; // 14 powder: 12 eyes for the frame and two to find it
/** Rods in any form: one rod makes two powders, one powder makes one eye. */
export const rodsLike = (c) => c.inv.count("blaze_rod") + (c.inv.count("blaze_powder") + c.inv.count("ender_eye")) / 2;

export default {
  name: "rods",
  budget: 60000,
  attempts: 8,
  done: (c) => rodsLike(c) >= RODS || !!c.memory.eyesPlaced,
  ready: (c) => (c.dimension !== "nether" ? "not_in_nether" : !c.memory.spawner ? "no_spawner" : !c.inv.has(/_pickaxe$/) ? "no_pickaxe" : !c.inv.weapon() ? "no_weapon" : true),

  async run(c) {
    const S = c.memory.spawner;
    if (c.cells.refresh().name(S.x, S.y, S.z) !== "unloaded" && c.cells.name(S.x, S.y, S.z) !== "spawner") { c.remember({ spawner: null }); throw new Fail("spawner_gone"); }
    await stock(c);
    // near the platform the open air belongs to blazes: come from below, through rock and masonry
    const at = c.bot.entity.position;
    if (Math.hypot(at.x - S.x, at.z - S.z) > 24) await c.nav.go(goal.near(new Vec3(S.x, S.y - 10, S.z), 20), { mode: "mole", timeout: 8000 });
    const L = layouts(c, S)[0];
    const top = S.y - 3;
    await c.nav.go(goal.at(new Vec3(L.x, L.low, L.z)), { mode: "mole", timeout: 6000, plan: { maxY: Math.max(top, c.nav.feet().y), cave: 40, openAir: 30, maxNodes: 150000, maxMs: 6000 } });
    c.survive.enabled = false;
    const farm = new Farm(c, S, { need: () => RODS - rodsLike(c) });
    try {
      await farm.work();
      c.journal.log("cell", { what: "done", ...farm.f.stats, ...farm.stats });
    } finally {
      farm.close();
      c.survive.enabled = true;
    }
  },
};

/** Two stacks of blocks that fire does not live on. */
async function stock(c) {
  const have = () => c.inv.count(["cobblestone", "cobbled_deepslate", "nether_bricks", "blackstone", "basalt", "stone"]);
  if (have() >= 40) return;
  if (c.inv.countBlocks() >= 64) return;
  throw new Fail("no_blocks");
}
