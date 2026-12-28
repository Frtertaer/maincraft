/** Night on the surface: a hole three deep with a lid. Nothing spawns in it and nothing gets in. */
import vec3 from "vec3";
import { F } from "./cells.js";
import { goal } from "./nav.js";
import { leg } from "./outlook.js";
const { Vec3 } = vec3;

const time = (c) => c.bot.time?.timeOfDay ?? 6000;
export const isNight = (c) => c.dimension === "overworld" && time(c) > 12600 && time(c) < 23300;
/** The dead burn from 23460 on; a while later the meadow is clear. Whoever opens his lid at first light opens it to a zombie. */
export const morning = (c) => c.dimension !== "overworld" || time(c) < 12500 || time(c) >= 23950;
/** With empty hands the shelter takes most of the evening: it is begun before the sun is down. */
export const dusk = (c) => c.dimension === "overworld" && time(c) > 11700 && time(c) < 13000;
const over = (c) => time(c) < 11600 || time(c) >= 23950;
/** The sky is above the head: not in a tunnel, a cave or a hut. Light is a hint only, the server does not always send it. */
export const openSky = (c) => {
  if (c.dimension !== "overworld") return false;
  const p = c.nav.feet();
  if ((c.bot.blockAt(p.offset(0, 1, 0))?.skyLight ?? 0) >= 10) return true;
  const C = c.cells.refresh();
  let y = p.y + 1;
  while (y < p.y + 90 && C.at(p.x, y, p.z) & F.PASS && !(C.at(p.x, y, p.z) & F.WATER)) y++;
  return y >= Math.min(p.y + 90, 200);
};

const SOIL = /^(dirt|grass_block|coarse_dirt|rooted_dirt|podzol|mycelium|sand|red_sand|clay|mud|terracotta|.*_terracotta)$/;
const ROCK = /^(stone|granite|diorite|andesite|deepslate|sandstone|red_sandstone|tuff|calcite)$/;

/** Dry ground close by that gives blocks for the lid when it is dug. */
function site(c) {
  const C = c.cells.refresh();
  const pick = c.inv.has(/_pickaxe$/), lid = c.inv.countBlocks() >= 2;
  return {
    h: () => 0,
    done: (x, y, z) => {
      let gives = lid ? 1 : 0;
      for (let d = 1; d <= 3; d++) {
        const n = C.name(x, y - d, z) ?? "";
        // sand is no lid: it falls in after the bot
        if (SOIL.test(n)) gives += /sand$/.test(n) ? 0 : 1;
        else if (!ROCK.test(n) || !pick) return false;
        else gives++;
      }
      if (!gives || !(C.at(x, y - 4, z) & F.STAND)) return false;
      for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) for (let d = 0; d <= 4; d++) {
        const f = C.at(x + dx, y - d, z + dz);
        if (f & (F.WATER | F.LAVA) || (d > 0 && !(dx && dz) && !(f & F.STAND))) return false;
      }
      return true;
    },
  };
}

/** A hole three deep with a lid, close by. True when the bot sits in it behind closed walls. */
export async function hole(c) {
  const found = await c.nav.go(site(c), { timeout: 700, stall: 300, soft: true, tries: 1, plan: { maxNodes: 12000 } });
  const f = c.nav.feet();
  if (found) await c.nav.go(goal.at(new Vec3(f.x, f.y - 3, f.z)), { timeout: 700, soft: true, plan: { maxNodes: 3000 } });
  if (!c.nav.sealed()) await c.nav.bunker();
  return { found: !!found, closed: c.nav.sealed() };
}

export async function nightCamp(c) {
  const t0 = c.ticks;
  const { found, closed } = await hole(c);
  c.journal.log("camp", { pos: c.where(), time: time(c), found, closed, took: c.ticks - t0 });
  // the first place may be too small or too wet: inland a little and again, walking on in the dark is worse
  for (let k = 0; !closed && k < 3; k++) {
    if (await tower(c)) return true;
    if (c.survive.hostiles(16).some((x) => c.survive.canSee(x.e))) break;
    await leg(c, "land", 24, { timeout: 500, stall: 300 });
  }
  if (!closed && !found) return false;
  while (!over(c)) {
    if (c.bot.food < 18 && c.inv.food()) await c.act.eat();
    // somebody found the way in: that is for the survival layer
    if (!closed && c.survive.hostiles(6).some((x) => c.survive.canSee(x.e))) return false;
    await c.tick(20);
  }
  return true;
}

/** Water in a cell or right beside it. */
const wetBy = (C, x, y, z) => [[0, 0, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, -1, 0]].some(([a, b, d]) => C.at(x + a, y + b, z + d) & F.WATER);
const LOOSE = ["sand", "red_sand", "dirt", "gravel", "coarse_dirt", "clay", "snow_block", "cobblestone"];
const HIGH = 18; // skeletons, spiders and creepers notice nobody farther than sixteen blocks away
/** Loose ground dug around until the bag holds n blocks a wall or a pillar can be made of. Bare hands are enough. */
export const loose = (c) => c.inv.count(LOOSE);
export async function gather(c, n) {
  const { act, cells } = c;
  const seen = () => c.survive.hostiles(16).some((x) => (x.d < 5 || x.k.shoots) && c.survive.canSee(x.e));
  if (c.bot.entity.isInWater) return false;
  for (let k = 0; k < 2 * n + 4 && loose(c) < n && !seen(); k++) {
    const f = c.nav.feet(), C = cells.refresh();
    // the top layer around, never the ground under the feet
    const p = C.find(["sand", "red_sand", "dirt", "grass_block", "gravel", "coarse_dirt"], { from: f, radius: 5, limit: 200 })
      .filter((q) => !(q.x === f.x && q.z === f.z) && !wetBy(C, q.x, q.y, q.z) && C.at(q.x, q.y + 1, q.z) & F.PASS && !(C.at(q.x, q.y + 1, q.z) & F.WATER) && Math.abs(q.y - f.y) <= 2)
      .sort((a, b) => b.y - a.y || Math.hypot(a.x - f.x, a.z - f.z) - Math.hypot(b.x - f.x, b.z - f.z))[0];
    if (!p) break;
    const at = new Vec3(p.x, p.y, p.z);
    if (!(await c.nav.go(goal.reach(at), { timeout: 200, soft: true, plan: { maxNodes: 2000, canDig: false } })) || !(await act.dig(at, { mustHarvest: true }))) break;
    if (k % 4 === 3 || k >= n - 4) await act.collect(at, { radius: 5, names: LOOSE, timeout: 60 });
  }
  return loose(c) >= n;
}

/** A pillar under the own feet, n high, on dry level ground under the open sky. Returns { base, up }. */
export async function climb(c, n, { move = 6000 } = {}) {
  const { act, bot, cells } = c;
  const D = cells.refresh(), from = c.nav.feet();
  const firm = (x, y, z) => !!(D.at(x, y - 1, z) & F.STAND) && !!(D.at(x, y, z) & F.REPL) && !wetBy(D, x, y - 1, z) && !(D.at(x, y, z) & F.WATER) && Array.from({ length: n + 2 }, (_, i) => D.at(x, y + 1 + i, z)).every((w) => w & F.PASS);
  // in a pit beside the water the first block already does not hold
  if (!firm(from.x, from.y, from.z)) { if (!move) return { base: from, up: 0 }; await c.nav.go({ h: () => 0, done: (x, y, z) => y >= from.y && firm(x, y, z) }, { timeout: 300, stall: 200, soft: true, tries: 1, plan: { maxNodes: move, canDig: false } }); }
  await c.nav.settle();
  await c.nav.center();
  const base = c.nav.feet();
  let up = 0;
  try {
    for (let miss = 0; up < n && miss < 4 && loose(c) > 0; ) {
      const f = c.nav.feet();
      if (cells.refresh().at(f.x, f.y + 2, f.z) & (F.STAND | F.DIG)) break; // a roof
      if (!(await act.hold(c.inv.find(LOOSE)))) break;
      await bot.look(bot.entity.yaw, -Math.PI / 2 + 0.01, true);
      bot.setControlState("jump", true);
      for (let t = 0; t < 10 && bot.entity.position.y < f.y + 1.02; t++) await c.tick();
      bot.setControlState("jump", false);
      if (bot.entity.position.y >= f.y + 1) act.clickFace(new Vec3(f.x, f.y - 1, f.z), new Vec3(0, 1, 0));
      for (let t = 0; t < 14 && !(bot.entity.onGround && t > 2); t++) await c.tick();
      if (c.nav.feet().y > f.y) up++; else miss++;
    }
  } finally { bot.setControlState("jump", false); }
  return { base, up };
}

/** Down the same way: the block under the feet, one by one. */
export async function descend(c, base) {
  const { act, bot } = c;
  try {
    for (let k = 0; k < HIGH + 6 && c.nav.feet().y > base.y; k++) {
      const p = bot.entity.position;
      // leaning over the edge the body misses the next block and falls all the way
      if (Math.hypot(p.x - base.x - 0.5, p.z - base.z - 0.5) > 0.2) { bot.setControlState("sneak", true); await c.nav.center(); }
      const f = c.nav.feet();
      // the sun does nothing to a husk or a creeper: from here the arm reaches them and they do not reach the bot
      if (f.y - base.y <= 3) await c.survive.above();
      if (f.x !== base.x || f.z !== base.z || !(await act.dig(new Vec3(f.x, f.y - 1, f.z)))) break;
      for (let t = 0; t < 12 && !(bot.entity.onGround && t > 2); t++) await c.tick();
    }
  } finally { bot.setControlState("sneak", false); }
}

/**
 * In a desert a hole gets no lid: sand falls in. So up instead of down, on a pillar of what lies around. Nobody climbs or shoots
 * that high, and in the morning the pillar is taken down from the top.
 */
export async function tower(c) {
  const { act, bot, cells } = c;
  const t0 = c.ticks;
  await gather(c, HIGH + 1);
  if (loose(c) < 15) return false; // from a low one skeletons shoot the bot down
  const { base, up } = await climb(c, HIGH);
  c.journal.log("camp", { pos: c.where(), time: time(c), tower: up, blocks: loose(c), on: cells.nameAt(new Vec3(base.x, base.y - 1, base.z)), took: c.ticks - t0 });
  if (up < 10) return false;
  try {
    bot.setControlState("sneak", true);
    while (!over(c)) {
      if (bot.food < 18 && c.inv.food()) await act.eat();
      if (c.survive.hostiles(4).some((x) => c.survive.gap(x.e) < 2.9)) await c.survive.blow(); // a spider
      await c.tick(10);
    }
  } finally { bot.setControlState("sneak", false); }
  await descend(c, base);
  c.journal.log("camp", { pos: c.where(), time: time(c), down: true, hp: +bot.health.toFixed(1) });
  return true;
}

/** Out of the rock to the daylight: through solid rock as long as there is some. Returns true under the open sky. */
export async function ascend(c) {
  // a thick jungle roof lets little light through and is still the surface
  const light = () => { const p = c.nav.feet(); return c.bot.blockAt(p.offset(0, 1, 0))?.skyLight ?? 0; };
  const out = () => openSky(c) || (c.nav.feet().y >= 60 && light() > 0);
  if (out()) return true;
  // coming up into the night without iron only means digging in again next to the exit
  if (isNight(c) && c.inv.armorPoints() < 10) { if (!c.nav.sealed()) await c.nav.bunker(); while (!morning(c)) await c.tick(20); }
  const C = c.cells.refresh();
  const roof = new Map();
  const top = (x, z) => {
    const k = `${x},${z}`;
    if (!roof.has(k)) { let y = 200; while (y > 40 && C.at(x, y, z) & (F.PASS | F.VOID) && !(C.at(x, y, z) & F.WATER)) y--; roof.set(k, y); }
    return roof.get(k);
  };
  await c.nav.go({ done: (x, y, z) => y > top(x, z) && !(C.at(x, y - 1, z) & F.WATER), h: (x, y, z) => Math.max(0, top(x, z) + 1 - y) * 6 }, { mode: "mole", timeout: 6000, stall: 1500, soft: true, plan: { cave: 8, openAir: 2 } }) || (await inland(c));
  await c.tick(10);
  return out() || c.nav.feet().y >= 56;
}

/** Under a wide water there is no way up: a stretch of tunnel towards the place where the world was entered, that one is dry. */
async function inland(c) {
  const f = c.nav.feet(), home = c.bot.spawnPoint ?? { x: 0, z: 0 }, d = Math.hypot(home.x - f.x, home.z - f.z) || 1;
  const step = Math.min(56, d);
  c.journal.note(`no way up here (water above?), ${Math.round(step)} blocks towards the first camp`);
  return c.nav.go(goal.xz({ x: Math.round(f.x + ((home.x - f.x) / d) * step), z: Math.round(f.z + ((home.z - f.z) / d) * step) }, 3), { mode: "mole", timeout: 3000, stall: 900, soft: true });
}

/** Out of a sea, a river or a swamp to a dry place where a table can stand. Returns true when the bot stands on one. */
export async function land(c) {
  const dryAt = (C, x, y, z) => {
    if (!(C.at(x, y - 1, z) & F.STAND) || !(C.at(x, y, z) & F.PASS)) return false;
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) for (let dy = -1; dy <= 1; dy++) if (C.at(x + dx, y + dy, z + dz) & (F.WATER | F.LAVA)) return false;
    return true;
  };
  const here = () => { const p = c.nav.feet(); return dryAt(c.cells.refresh(), p.x, p.y, p.z); };
  for (let k = 0; k < 8; k++) {
    if (here()) return true;
    const C = c.cells.refresh();
    if (await c.nav.go({ done: (x, y, z) => dryAt(C, x, y, z), h: () => 0 }, { timeout: 1200, stall: 500, soft: true, plan: { maxNodes: 40000 } }) && here()) return true;
    await leg(c, "land", 60, { timeout: 1500, until: here });
  }
  return here();
}
