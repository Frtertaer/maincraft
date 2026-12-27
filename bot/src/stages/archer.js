/**
 * Bow, arrows, a fresh sword and shield and provisions for the End, gathered on the surface in iron.
 * In: overworld, the iron kit. Out: a bow, ARROWS arrows, FOOD cooked meals, BLOCKS blocks, an iron sword, a shield.
 *
 *   iron      two ingots for the sword and one for the shield, from the rock on the way up
 *   string    spiders. The bot sits the night out in a hole and hits them from below (../end/well.js); at daybreak
 *             zombies and skeletons burn, the spiders stay and are peaceful until they are hit. Cobwebs give string too
 *   feathers  chickens; flint: gravel put down and dug again; sticks: any tree
 *
 * Fails: no_way_up, craft_*, and the runner's own nav_* reasons.
 */
import vec3 from "vec3";
import { Fail } from "../core/errors.js";
import { goal } from "../core/nav.js";
import { F } from "../core/cells.js";
import { ascend, isNight, nightCamp } from "../core/camp.js";
import { kill, nearest, meat } from "./hunt.js";
import { cook, furnaces } from "./stone.js";
import wood from "./wood.js";
import { locate } from "./stronghold.js";
import { leg } from "../core/outlook.js";
import { fuelFor } from "./fuel.js";
import { spiderWell, stalk } from "../end/well.js";
import { makeBow, strung } from "../end/kit.js";
const { Vec3 } = vec3;

export const NEED = { arrows: 32, food: 24, blocks: 100 }; // half of the meals are for the way
const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const RAW = /^(beef|porkchop|mutton|chicken|rabbit)$/;
const LOOT = ["arrow", "string", "feather", "flint", "bow"];

// a worn one from a skeleton is only good enough when the library gave no string
const bow = (c) => strung(c) || (!!c.memory.websDone && c.inv.has("bow"));
const lack = (c) => ({
  string: bow(c) ? 0 : Math.max(0, 3 - c.inv.count("string")),
  batches: Math.max(0, Math.ceil((NEED.arrows - c.inv.count("arrow")) / 4)),
});
const uses = (c, re) => c.inv.items.concat(c.bot.inventory.slots[45] ?? []).filter((i) => re.test(i.name)).reduce((s, i) => s + c.inv.usesLeft(i), 0);
const ORE = ["raw_iron", "iron_ore", "deepslate_iron_ore"];
/** Ingots that the sword and the shield still ask for. */
const iron = (c) => (uses(c, /^(iron|diamond|netherite)_sword$/) < 100 ? 2 : 0) + (uses(c, /^shield$/) < 200 ? 1 : 0);
const logs = (c) => c.inv.count(/_log$/) + c.inv.count(/_planks$/) / 4;

export default {
  name: "archer",
  budget: 24000,
  attempts: 12,
  // string is not waited for: a stronghold has a library full of cobwebs (stronghold.js), spiders come after that.
  // once complete is enough: a steak eaten on the way is no reason to climb out of the stronghold again
  done: (c) => c.dimension === "end" || (!!c.memory.armed && (bow(c) || !c.memory.websDone)) || ((bow(c) || c.inv.count("string") >= 3 || !c.memory.websDone) && !iron(c) && c.inv.count("arrow") >= NEED.arrows && meat(c) >= NEED.food && !c.inv.has(RAW)),
  ready: (c) => (c.dimension !== "overworld" ? "not_overworld" : true),

  async run(c) {
    const need = lack(c);
    const say = `archer: string ${c.inv.count("string")}, feathers ${c.inv.count("feather")}, flint ${c.inv.count("flint")}, arrows ${c.inv.count("arrow")}, meat ${meat(c)}`;
    if (say !== c.archerSaid) c.journal.note((c.archerSaid = say));
    const sticks = need.batches + (bow(c) ? 0 : 3);
    // the crafts first: whatever is complete already
    if (!bow(c) && !need.string) { try { await makeBow(c); } catch (e) { if (e.reason !== "no_wood" && e.reason !== "no_materials") throw e; return tree(c); } return true; }
    const ready = Math.min(need.batches, c.inv.count("flint"), c.inv.count("feather"));
    if (ready && (ready === need.batches || !need.string)) {
      if (!(await c.act.make("stick", ready)) || !(await c.act.make("arrow", c.inv.count("arrow") + ready * 4))) return tree(c);
      return true;
    }
    if (c.inv.has(RAW) && meat(c) >= NEED.food) { try { await cook(c, { keep: 1 }); } catch (e) { if (e.reason !== "no_fuel") throw e; return tree(c); } return true; }
    // hurt and nothing to eat: no more caves, meat comes first
    const weak = c.bot.health < 15 && c.bot.food < 18 && !c.inv.food({ safe: true });
    if (iron(c) && !weak) {
      const have = c.inv.count("iron_ingot") + c.inv.count(ORE);
      // seen ore first, else a gallery at the best level: the bot comes from down there anyway
      if (have < iron(c)) { await c.mine.ore("iron", iron(c) - c.inv.count("iron_ingot")); return true; }
      if (c.inv.count(/_planks$/) + 4 * c.inv.count(/_log$/) < 12) return tree(c);
      await forge(c);
      if (iron(c)) throw new Fail("arm");
      return true;
    }
    const flints = need.batches - c.inv.count("flint");
    // flint can be made anywhere, best inside the rock where nobody disturbs
    if (flints > 0 && !weak && c.inv.has("gravel")) { await knap(c, need.batches); return true; }

    if (!(await ascend(c))) throw new Fail("no_way_up");
    if (isNight(c)) { await c.inv.wear(); await nightCamp(c, { each: need.string ? async () => lack(c).string && ((await spiderWell(c)) || (await stalk(c))) : null }); return true; }
    const prey = weak && nearest(c);
    if (prey) { await kill(c, prey); return true; }
    const item = onGround(c);
    if (item) { await c.act.collect(item.position, { radius: 3, names: LOOT, timeout: 160 }); (c.lootSeen ??= new Set()).add(item.id); return true; }
    if (logs(c) + c.inv.count("stick") / 8 < sticks / 8 + 1) return tree(c);
    if (flints > 0) {
      const g = c.sight.known(["gravel"], { radius: 40, limit: 1, filter: (p) => !c.badGravel?.has(`${p.x},${p.y},${p.z}`) && !sunk(c, p) })[0];
      if (g) { await quarry(c, g); return true; }
    }
    const web = need.string ? c.sight.known(["cobweb"], { radius: 24, limit: 1 })[0] : null;
    if (web) { await c.nav.go(goal.reach(web), { timeout: 600 }); if (await c.act.dig(new Vec3(web.x, web.y, web.z), { mustHarvest: true })) await c.act.collect(new Vec3(web.x, web.y, web.z), { radius: 4, names: LOOT, timeout: 80 }); return true; }
    const t = target(c, need);
    if (t) { await kill(c, t); return true; }
    await roam(c, need);
    return true;
  },
};

async function forge(c) {
  const raw = c.inv.find(ORE), n = Math.min(iron(c) - c.inv.count("iron_ingot"), c.inv.count(ORE));
  if (n > 0 && raw) {
    const fuel = await fuelFor(c, n);
    if (!c.nav.sealed()) await c.nav.bunker();
    await furnaces(c, 1);
    await c.act.smelt(raw.name, "iron_ingot", Math.min(n, raw.count), { fuel });
  }
  if (uses(c, /^shield$/) < 200) await c.act.make("shield", c.inv.count("shield") + 1);
  if (iron(c) >= 2) await c.act.make("iron_sword", c.inv.count("iron_sword") + 1);
  await c.inv.wear();
  c.journal.note(`archer: iron still ${iron(c)}, ${c.act.why ?? ""}`);
}

async function tree(c) { await wood.run(c); return true; }

/** Loot lying about: what burned at dawn left arrows and string behind. */
function onGround(c) {
  const me = c.bot.entity.position;
  return Object.values(c.bot.entities).filter((e) => e.name === "item" && e.isValid && !c.lootSeen?.has(e.id) && LOOT.includes(c.act.dropName(e)) && e.position.distanceTo(me) < 28)
    .sort((a, b) => a.position.distanceTo(me) - b.position.distanceTo(me))[0] ?? null;
}

function target(c, need) {
  const me = c.bot.entity.position;
  const near = (names, r) => Object.values(c.bot.entities).filter((e) => names.includes(e.name) && e.isValid && !c.badPrey?.has(e.id) && Math.abs(e.position.y - me.y) < 24 && e.position.distanceTo(me) < r).sort((a, b) => a.position.distanceTo(me) - b.position.distanceTo(me))[0] ?? null;
  if (need.string) { const s = near(["spider"], 96); if (s && (c.survive.canSee(s) || outside(c, s.position))) return s; }
  if (need.batches > c.inv.count("feather")) { const h = near(["chicken"], 64); if (h) return h; }
  return meat(c) < NEED.food ? nearest(c) : null;
}

/** Under the open sky, not in a cave below: a hunt down there costs an hour and ends with nothing. */
function outside(c, p) {
  const C = c.cells.refresh(), x = Math.floor(p.x), z = Math.floor(p.z);
  for (let y = Math.floor(p.y) + 1; y < p.y + 60; y++) if (!(C.at(x, y, z) & F.PASS)) return false;
  return true;
}

/** Under two blocks of water: every blow takes five times as long there and the current plays with the drops. */
const sunk = (c, p) => { const C = c.cells; return !!(C.at(p.x, p.y + 1, p.z) & F.WATER && C.at(p.x, p.y + 2, p.z) & F.WATER); };
/** A few blocks of gravel to work with. */
async function quarry(c, g) {
  try {
    for (let n = 0; n < 12 && c.inv.count("gravel") < 10; n++) {
      const p = n ? c.cells.refresh().find(["gravel"], { from: g, radius: 4, limit: 12 }).find((q) => !sunk(c, q)) : g;
      if (!p) break;
      await c.nav.go(goal.reach(p), { timeout: 900, stall: 400 });
      if (!(await c.act.dig(new Vec3(p.x, p.y, p.z), { mustHarvest: true }))) throw new Fail("gravel_out_of_reach");
      await c.act.collect(new Vec3(p.x, p.y, p.z), { radius: 3, names: ["gravel", "flint"], timeout: 60 });
    }
  } catch (e) { if (e instanceof Fail) (c.badGravel ??= new Set()).add(`${g.x},${g.y},${g.z}`); throw e; }
}

/** Gravel down, gravel up, until there is flint enough: one in ten. */
async function knap(c, n) {
  if (!c.inv.has(/_shovel$/) && c.inv.has(["cobblestone", "cobbled_deepslate"])) await c.act.make("stone_shovel");
  if (!c.nav.sealed() && !isNight(c)) await c.nav.settle();
  const f = c.nav.feet();
  const C = c.cells.refresh();
  const side = DIRS.map(([dx, dz]) => new Vec3(f.x + dx, f.y, f.z + dz)).find((p) => C.at(p.x, p.y, p.z) & F.REPL && !(C.at(p.x, p.y, p.z) & (F.WATER | F.LAVA)) && C.at(p.x, p.y - 1, p.z) & F.STAND)
    ?? DIRS.map(([dx, dz]) => new Vec3(f.x + dx, f.y, f.z + dz)).find((p) => C.at(p.x, p.y, p.z) & F.DIG && C.at(p.x, p.y - 1, p.z) & F.STAND);
  if (!side) { await c.nav.go(goal.workplace(c), { timeout: 600, soft: true }); return; }
  const t0 = c.ticks;
  let dug = 0;
  while (c.inv.count("flint") < n && c.ticks - t0 < 4000) {
    if (!c.inv.has("gravel")) { await c.act.collect(side, { radius: 3, names: ["gravel", "flint"], timeout: 60 }); if (!c.inv.has("gravel")) break; }
    if (!(await c.act.place(side, { item: "gravel" })) || !(await c.act.dig(side))) break;
    dug++;
  }
  await c.act.collect(side, { radius: 3, names: ["gravel", "flint"], timeout: 60 });
  c.journal.note(`flint ${c.inv.count("flint")} of ${n}: ${dug} blocks of gravel in ${c.ticks - t0} ticks`);
}

/** Nothing useful in sight: on towards the stronghold when it is known, else along one heading. */
async function roam(c, need) {
  // the eyes show the way first, so that every step of the search brings the bot closer to the stronghold
  if (!c.memory.stronghold && c.inv.has("ender_eye") && (c.aimed ??= 0) < 6) {
    c.aimed++;
    try { await locate(c); } catch (e) { if (!(e instanceof Fail)) throw e; c.journal.note(`archer: ${e.reason}`); }
    return;
  }
  const f = c.nav.feet();
  const to = c.memory.stronghold;
  const until = () => c.ticks % 20 === 0 && (!!target(c, need) || !!onGround(c) || isNight(c));
  if (!to || Math.hypot(to.x - f.x, to.z - f.z) <= 80) { await leg(c, "prey", 56, { stall: 400, until }); return; }
  const a = Math.atan2(to.z - f.z, to.x - f.x);
  await c.nav.go(goal.xz({ x: Math.round(f.x + Math.cos(a) * 56), z: Math.round(f.z + Math.sin(a) * 56) }, 6), { timeout: 1200, stall: 400, soft: true, until });
}
