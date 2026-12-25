/**
 * Bow, arrows and provisions for the End, gathered on the surface in iron.
 * In: overworld, the iron kit. Out: a bow, ARROWS arrows, FOOD cooked meals, BLOCKS blocks.
 *
 *   string    spiders. The bot sits the night out in a hole, so they gather around it; at daybreak zombies and skeletons
 *             burn, the spiders stay and are peaceful until they are hit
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
import { cook } from "./stone.js";
import wood from "./wood.js";
import { locate } from "./stronghold.js";
const { Vec3 } = vec3;

export const NEED = { arrows: 24, food: 12, blocks: 100 };
const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const RAW = /^(beef|porkchop|mutton|chicken|rabbit)$/;
const LOOT = ["arrow", "string", "feather", "flint", "bow"];

const bow = (c) => c.inv.has("bow");
const lack = (c) => ({
  string: bow(c) ? 0 : Math.max(0, 3 - c.inv.count("string")),
  batches: Math.max(0, Math.ceil((NEED.arrows - c.inv.count("arrow")) / 4)),
});
const logs = (c) => c.inv.count(/_log$/) + c.inv.count(/_planks$/) / 4;

export default {
  name: "archer",
  budget: 24000,
  attempts: 12,
  done: (c) => c.dimension === "end" || (bow(c) && c.inv.count("arrow") >= NEED.arrows && meat(c) >= NEED.food && !c.inv.has(RAW)),
  ready: (c) => (c.dimension !== "overworld" ? "not_overworld" : true),

  async run(c) {
    const need = lack(c);
    const say = `archer: string ${c.inv.count("string")}, feathers ${c.inv.count("feather")}, flint ${c.inv.count("flint")}, arrows ${c.inv.count("arrow")}, meat ${meat(c)}`;
    if (say !== c.archerSaid) c.journal.note((c.archerSaid = say));
    const sticks = need.batches + (bow(c) ? 0 : 3);
    // the crafts first: whatever is complete already
    if (!bow(c) && !need.string) { if (!(await c.act.make("stick", 3)) || !(await c.act.make("bow"))) return tree(c); return true; }
    const ready = Math.min(need.batches, c.inv.count("flint"), c.inv.count("feather"));
    if (ready && (ready === need.batches || !need.string)) {
      if (!(await c.act.make("stick", ready)) || !(await c.act.craft("arrow", c.inv.count("arrow") + ready * 4))) return tree(c);
      return true;
    }
    if (c.inv.has(RAW) && meat(c) >= NEED.food) { try { await cook(c, { keep: 1 }); } catch (e) { if (e.reason !== "no_fuel") throw e; return tree(c); } return true; }
    const flints = need.batches - c.inv.count("flint");
    // flint can be made anywhere, best inside the rock where nobody disturbs
    if (flints > 0 && c.inv.has("gravel")) { await knap(c, need.batches); return true; }

    if (!(await ascend(c))) throw new Fail("no_way_up");
    if (isNight(c)) { await c.inv.wear(); await nightCamp(c); return true; }
    const item = onGround(c);
    if (item) { await c.act.collect(item.position, { radius: 3, names: LOOT, timeout: 160 }); (c.lootSeen ??= new Set()).add(item.id); return true; }
    if (logs(c) + c.inv.count("stick") / 8 < sticks / 8 + 1) return tree(c);
    if (flints > 0) {
      const g = c.sight.known(["gravel"], { radius: 40, limit: 1, filter: (p) => !c.badGravel?.has(`${p.x},${p.y},${p.z}`) })[0];
      if (g) { await quarry(c, g); return true; }
    }
    const web = need.string ? c.sight.known(["cobweb"], { radius: 24, limit: 1 })[0] : null;
    if (web) { await c.nav.go(goal.reach(web), { timeout: 600 }); if (await c.act.dig(new Vec3(web.x, web.y, web.z))) await c.act.collect(new Vec3(web.x, web.y, web.z), { radius: 4, names: LOOT, timeout: 80 }); return true; }
    const t = target(c, need);
    if (t) { await kill(c, t); return true; }
    await roam(c, need);
    return true;
  },
};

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
  if (need.string) { const s = near(["spider"], 64); if (s) return s; }
  if (need.batches > c.inv.count("feather")) { const h = near(["chicken"], 64); if (h) return h; }
  return meat(c) < NEED.food ? nearest(c) : null;
}

/** A few blocks of gravel to work with. */
async function quarry(c, g) {
  try {
    for (let n = 0; n < 6 && c.inv.count("gravel") < 6; n++) {
      const p = n ? c.cells.refresh().find(["gravel"], { from: g, radius: 3, limit: 1 })[0] : g;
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
  const a = to && Math.hypot(to.x - f.x, to.z - f.z) > 80 ? Math.atan2(to.z - f.z, to.x - f.x) : (c.memory.heading ??= Math.floor(Math.random() * 8)) * (Math.PI / 4);
  const ok = await c.nav.go(goal.xz({ x: Math.round(f.x + Math.cos(a) * 56), z: Math.round(f.z + Math.sin(a) * 56) }, 6), { timeout: 1200, stall: 400, soft: true, until: () => c.ticks % 20 === 0 && (!!target(c, need) || !!onGround(c) || isNight(c)) });
  if (!ok) c.memory.heading = ((c.memory.heading ?? 0) + 3) % 8;
}
