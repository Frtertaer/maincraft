/** Night on the surface: a hole three deep with a lid. Nothing spawns in it and nothing gets in. */
import vec3 from "vec3";
import { F } from "./cells.js";
import { goal } from "./nav.js";
import { leg } from "./outlook.js";
const { Vec3 } = vec3;

const time = (c) => c.bot.time?.timeOfDay ?? 6000;
export const isNight = (c) => c.dimension === "overworld" && time(c) > 12600 && time(c) < 23300;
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
        if (SOIL.test(n) && !(d === 1 && /sand$/.test(n) && !lid)) gives++;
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

export async function nightCamp(c) {
  const t0 = c.ticks;
  const found = await c.nav.go(site(c), { timeout: 700, stall: 300, soft: true, plan: { maxNodes: 12000 } });
  const f = c.nav.feet();
  if (found) await c.nav.go(goal.at(new Vec3(f.x, f.y - 3, f.z)), { timeout: 700, soft: true, plan: { maxNodes: 3000 } });
  if (!c.nav.sealed()) await c.nav.bunker();
  const closed = c.nav.sealed();
  c.journal.log("camp", { pos: c.where(), time: time(c), found, closed, took: c.ticks - t0 });
  if (!closed && !found) return false;
  while (isNight(c)) {
    if (c.bot.food < 18 && c.inv.food()) await c.act.eat();
    // somebody found the way in: that is for the survival layer
    if (!closed && c.survive.hostiles(6).some((x) => c.survive.canSee(x.e))) return false;
    await c.tick(20);
  }
  return true;
}

/** Out of the rock to the daylight: through solid rock as long as there is some. Returns true under the open sky. */
export async function ascend(c) {
  // a thick jungle roof lets little light through and is still the surface
  const light = () => { const p = c.nav.feet(); return c.bot.blockAt(p.offset(0, 1, 0))?.skyLight ?? 0; };
  const out = () => openSky(c) || (c.nav.feet().y >= 60 && light() > 0);
  if (out()) return true;
  // coming up into the night without iron only means digging in again next to the exit
  if (isNight(c) && c.inv.armorPoints() < 10) { if (!c.nav.sealed()) await c.nav.bunker(); while (isNight(c)) await c.tick(20); }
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
