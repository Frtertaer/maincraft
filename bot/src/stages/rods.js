/**
 * Blaze rods from a fortress spawner. Start: c.memory.spawner was seen by the bot. Result: enough rods (or what was made of
 * them) in the pockets, the bot closed in under the platform with full hearts.
 */
import vec3 from "vec3";
import { Fail } from "../core/errors.js";
import { goal } from "../core/nav.js";
import { hatches, room } from "../nether/hatch.js";
import { Farm } from "../nether/cell.js";
import { F } from "../core/cells.js";
import { touched } from "../nether/lava.js";
import { canMakePick, install, leg, picks, price, roof } from "../nether/roam.js";
import { enoughHearts, starving, toolless } from "./supper.js";
const { Vec3 } = vec3;

export const RODS = 7; // 14 powder: 12 eyes for the frame and two to find it
/** Rods in any form: one rod makes two powders, one powder makes one eye. */
export const rodsLike = (c) => c.inv.count("blaze_rod") + (c.inv.count("blaze_powder") + c.inv.count("ender_eye")) / 2;

export default {
  name: "rods",
  budget: 60000,
  attempts: 20,
  done: (c) => rodsLike(c) >= RODS || !!c.memory.eyesPlaced,
  ready: (c) => (c.dimension !== "nether" ? "not_in_nether" : !c.memory.spawner ? "no_spawner" : !c.inv.has(/_pickaxe$/) ? "no_pickaxe" : !c.inv.weapon() && !canMakePick(c) ? "no_weapon" : true),

  async run(c) {
    const S = c.memory.spawner;
    if (c.cells.refresh().name(S.x, S.y, S.z) !== "unloaded" && c.cells.name(S.x, S.y, S.z) !== "spawner") { c.remember({ spawner: null }); throw new Fail("spawner_gone"); }
    install(c);
    // the way in under the cage has cost runs that set out with fourteen hearts' halves and nine meals in the bag
    if (c.bot.health < 19 && (c.bot.food >= 18 || c.inv.food())) await c.survive.rest({ max: 2400, to: 19.5 });
    if (starving(c, enoughHearts(c))) { c.remember({ supper: true }); throw new Fail("hungry", `hp ${c.bot.health.toFixed(1)} food ${c.bot.food}`); }
    await picks(c, 200);
    if (toolless(c)) throw new Fail("toolless");
    await shields(c);
    await stock(c);
    await room(c, 5);
    await hatches(c);
    await room(c);
    const below = under(c, S);
    // seen from a balcony far away: the straight way there is a bridge in front of every blaze, two were shot off it
    const flat = () => { const f = c.nav.feet(); return Math.hypot(f.x - S.x, f.z - S.z); };
    for (let k = 0, d = flat(); k < 3 && d > 50 && !below.there(); k++, d = flat()) {
      if (await leg(c, roof(goal.xz(S, 34)), { mode: "mole", timeout: 3000, rock: true, plan: { cave: 20, openAir: 45 } })) break;
      if (flat() > d - 8) break;
    }
    // the platform stands on a solid pillar of brick down to the ground: through the pillar nobody sees the bot come
    if (!below.there() && !(await leg(c, below.goal, { mode: "mole", timeout: 4000, plan: below.plan })) && !below.there()) return true; // the next attempt goes on from here
    const farm = new Farm(c, S, { need: () => RODS - rodsLike(c) });
    const { x, z, low } = farm.cell;
    let end = null;
    try {
      if (!farm.under()) {
        const ok = await leg(c, goal.at(new Vec3(x, low, z)), { mode: "mole", timeout: 5000, plan: { ...below.plan, cave: 50, openAir: 100, weight: 1.5, maxNodes: 200000, maxMs: 3000 * c.speed() } });
        if (!ok && !farm.under()) throw new Fail("under_platform", `at ${c.nav.feet()} to ${x},${low},${z}`);
      }
      c.survive.enabled = false;
      c.tube = false;
      c.stop = () => (touched(c) ? "cell_lava" : null); // the farm fought on in running lava for eighty ticks, and burned for fifteen seconds after
      end = await farm.work();
      c.journal.log("cell", { what: end, ...farm.f.stats, ...farm.stats });
    } finally {
      c.stop = null;
      farm.close();
      c.survive.enabled = true;
    }
    if (end !== "stale" && end !== "crowd") return true;
    if (end === "stale") await glean(c, S, below.plan);
    if (rodsLike(c) < RODS) await away(c, S);
  },
};

/**
 * Near the platform the open air belongs to blazes: the way leads down first, well away from the cage, then in under the
 * platform through rock and masonry. A bridge down there is dearer than rock and still better than their floor.
 */
function under(c, S) {
  const low = S.y - 3, base = price(c, [60, 25]);
  const flat = (x, z) => Math.hypot(x - S.x, z - S.z);
  return {
    there: () => { const f = c.nav.feet(); return flat(f.x, f.z) <= 28 && f.y <= low + 1; },
    goal: { h: (x, y, z) => (Math.max(0, flat(x, z) - 24) + Math.max(0, y - low + 1) * 1.5) * 3.6, done: (x, y, z) => flat(x, z) <= 26 && y <= low - 1 && y >= low - 14 },
    plan: {
      cave: 40, openAir: 80, weight: 1.6, maxNodes: 240000, maxMs: 3000 * c.speed(), // twenty blocks of bridge in front of the cage cost 8 to 14 hearts' halves, the way round through the rock only time
      extra: (x, y, z, g) => {
        const d = flat(x, z), p = base(x, y, z, g);
        if (d >= 22 || y <= low + 1) return p;
        // found from a balcony right over the cage: sideways through the rock first, never straight down onto their floor
        const rock = !((g.f(x, y, z) | g.f(x, y + 1, z)) & F.PASS) && [[1, 0], [-1, 0], [0, 1], [0, -1]].every(([dx, dz]) => !(g.f(x + dx, y + 1, z + dz) & F.PASS));
        return p + (d < 9 ? 400 : 0) + (rock ? 12 : 150);
      },
    },
  };
}

/** Half of the struck ones die over the edge: their rods lie at the foot of the tower. Worth the way while the cage is silent. */
async function glean(c, S, plan) {
  const tried = new Set(), n0 = rodsLike(c), t0 = c.ticks;
  const lying = () => Object.values(c.bot.entities).filter((e) => e.name === "item" && e.isValid && !tried.has(e.id) && Math.hypot(e.position.x - S.x, e.position.z - S.z) < 15 && Math.abs(e.position.y - S.y) < 22 && c.act.dropName(e) === "blaze_rod");
  while (rodsLike(c) < RODS && c.ticks - t0 < 4000) {
    const me = c.bot.entity.position;
    const e = lying().sort((a, b) => a.position.distanceTo(me) - b.position.distanceTo(me))[0];
    if (!e) break;
    tried.add(e.id);
    const p = e.position.floored();
    await leg(c, goal.near(p, 1.2), { mode: "mole", timeout: 900, until: () => !c.bot.entities[e.id], plan: { ...plan, cave: 50, openAir: 100, minY: Math.min(33, p.y) } });
    await c.tick(12);
  }
  if (tried.size) c.journal.log("cell", { what: "glean", tried: tried.size, got: rodsLike(c) - n0, ticks: c.ticks - t0 });
}

/**
 * The crowd that hangs about where nobody can reach it keeps the spawner silent. Mobs farther than 32 blocks from every
 * player disappear one by one: wait for that in the rock, then come back by the same tunnel.
 */
async function away(c, S) {
  const t0 = c.ticks;
  await leg(c, goal.away([{ x: S.x, z: S.z }], 44), { mode: "mole", timeout: 2500, plan: { cave: 50, openAir: 100, weight: 2, maxMs: 2000 * c.speed(), minY: Math.min(33, c.nav.feet().y) } });
  if (!c.nav.sealed()) await c.nav.bunker();
  await picks(c, 200);
  for (const t = c.ticks; c.ticks - t < 2000; ) { if (c.bot.food < 18 && c.inv.food()) await c.act.eat(); await c.tick(20); }
  c.journal.log("cell", { what: "away", ticks: c.ticks - t0, at: c.where() });
}

/** A spare shield from the last piece of iron and wood, if the bot came without one. */
async function shields(c) {
  const { inv, act } = c;
  if (inv.count("shield") >= 2 || inv.count(/_log$|^(crimson|warped)_stem$/) + inv.count(/_planks$/) / 4 < 2) return;
  if (!inv.has("iron_ingot") && !inv.has("raw_iron")) return;
  if (!c.nav.sealed()) await c.nav.bunker();
  if (!inv.has("iron_ingot") && !(await act.smelt("raw_iron", "iron_ingot", 1))) return;
  const ok = await act.make("shield", inv.count("shield") + 1);
  await inv.wear();
  c.journal.log("note", { text: `spare shield: ${!!ok}, now ${inv.count("shield")}` });
}

/** Two stacks of blocks, best of all such that fire does not live on. Bridges on the way may have eaten them: a tunnel gives them back. */
async function stock(c) {
  const have = () => c.inv.count(["cobblestone", "cobbled_deepslate", "nether_bricks", "blackstone", "basalt", "stone"]);
  const enough = () => have() >= 40 || c.inv.countBlocks() >= 64;
  if (enough()) return;
  c.tube = false; // walls would eat what the tunnel gives
  const n0 = c.inv.countBlocks(), t0 = c.ticks;
  for (let k = 0; k < 8 && !enough(); k++) {
    const f = c.nav.feet(), [dx, dz] = [[1, 0], [0, 1], [-1, 0], [0, -1]][(k + (c._stockDir ??= 0)) % 4];
    // twelve steps in the rock are some twenty blocks; along a gallery nothing would be dug
    await c.nav.go(goal.xz({ x: f.x + dx * 12, z: f.z + dz * 12 }, 1), { mode: "mole", timeout: 900, stall: 500, soft: true, until: enough, plan: { cave: 40, openAir: 60, minY: Math.max(34, f.y - 8), maxY: Math.min(118, f.y + 8), maxNodes: 60000 } });
  }
  c.journal.log("note", { text: `blocks for the farm: ${n0} to ${c.inv.countBlocks()} in ${c.ticks - t0} ticks` });
  if (!enough() && c.inv.countBlocks() < 40) { c._stockDir++; throw new Fail("no_blocks", String(c.inv.countBlocks())); }
}
