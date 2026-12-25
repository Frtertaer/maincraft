/**
 * Blaze rods from a fortress spawner. Start: c.memory.spawner was seen by the bot. Result: enough rods (or what was made of
 * them) in the pockets, the bot closed in under the platform with full hearts.
 */
import vec3 from "vec3";
import { Fail } from "../core/errors.js";
import { goal } from "../core/nav.js";
import { Farm } from "../nether/cell.js";
import { gather, install, leg, picks } from "../nether/roam.js";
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
    install(c);
    await picks(c, 200);
    await stock(c);
    // near the platform the open air belongs to blazes: come from below, through rock and masonry
    const at = c.bot.entity.position;
    if (Math.hypot(at.x - S.x, at.z - S.z) > 30 && !(await leg(c, goal.near(new Vec3(S.x, S.y - 12, S.z), 22), { timeout: 3000 })) && Math.hypot(at.x - S.x, at.z - S.z) > 60) return true;
    const farm = new Farm(c, S, { need: () => RODS - rodsLike(c) });
    const { x, z, low } = farm.cell;
    let end = null;
    try {
      if (!farm.under()) {
        const ok = await leg(c, goal.at(new Vec3(x, low, z)), { mode: "mole", timeout: 5000, plan: { maxY: Math.max(low, c.nav.feet().y), cave: 20, openAir: 25, weight: 1.5, maxNodes: 200000, maxMs: 8000 * c.speed() } });
        if (!ok && !farm.under()) throw new Fail("under_platform", `at ${c.nav.feet()} to ${x},${low},${z}`);
      }
      c.survive.enabled = false;
      c.tube = false;
      end = await farm.work();
      c.journal.log("cell", { what: end, ...farm.f.stats, ...farm.stats });
    } finally {
      farm.close();
      c.survive.enabled = true;
    }
    if (end === "stale") await away(c, S);
  },
};

/**
 * The crowd that hangs about where nobody can reach it keeps the spawner silent. Mobs farther than 32 blocks from every
 * player disappear one by one: wait for that in the rock, then come back by the same tunnel.
 */
async function away(c, S) {
  const t0 = c.ticks;
  await leg(c, goal.away([{ x: S.x, z: S.z }], 44), { mode: "mole", timeout: 2500, plan: { cave: 30, openAir: 60, minY: Math.min(33, c.nav.feet().y) } });
  if (!c.nav.sealed()) await c.nav.bunker();
  await picks(c, 200);
  for (const t = c.ticks; c.ticks - t < 2000; ) { if (c.bot.food < 18 && c.inv.food()) await c.act.eat(); await c.tick(20); }
  c.journal.log("cell", { what: "away", ticks: c.ticks - t0, at: c.where() });
}

/** Two stacks of blocks that fire does not live on. */
async function stock(c) {
  const have = () => c.inv.count(["cobblestone", "cobbled_deepslate", "nether_bricks", "blackstone", "basalt", "stone"]);
  if (have() >= 40) return;
  if (c.inv.countBlocks() >= 64 || (await gather(c, 64))) return;
  if (c.inv.countBlocks() < 30) throw new Fail("no_blocks");
}
