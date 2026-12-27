/**
 * Spiders at night, from the hole the bot sleeps in. A spider is wider than the hole: it sits on the rim and cannot bite two
 * blocks down, while the sword reaches it from below, and what it drops lies within the hands. The hole is three deep with
 * a lid. For a fight the lid comes off and the floor goes up by one; for anything that blows up or shoots it is shut again.
 */
import vec3 from "vec3";
import { F } from "../core/cells.js";
import { goal } from "../core/nav.js";
import { screams } from "../core/survive.js";
import { Fighter } from "../nether/fighter.js";
const { Vec3 } = vec3;

const GUESTS = /^(spider|zombie|zombie_villager|husk)$/;
const flat = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

/** Mobs around the mouth of the hole. */
function around(c, names, r) {
  const p = c.bot.entity.position;
  return Object.values(c.bot.entities).filter((e) => e.isValid && names.test(e.name ?? "") && flat(e.position, p) < r && e.position.y - p.y > -3 && e.position.y - p.y < 9);
}
function danger(c) {
  if (around(c, /^creeper$/, 9).length || around(c, /^(witch|phantom|cave_spider)$/, 14).length || around(c, /^(skeleton|stray|bogged)$/, 9).length) return "shooter";
  if (around(c, /^enderman$/, 24).some((e) => screams(c, e))) return "enderman";
  if (around(c, /^(zombie|zombie_villager|husk)$/, 10).length > 1) return "crowd";
  return null;
}

/** One look out of the closed hole; opens it when there is a spider worth it. Call it all night long. */
export async function spiderWell(c) {
  if (c.ticks - (c.wellSaid ?? -1e9) > 1000) {
    c.wellSaid = c.ticks;
    const p = c.bot.entity.position;
    c.journal.log("well", { why: "watch", sealed: c.nav.sealed(), danger: danger(c), near: Object.values(c.bot.entities).filter((e) => e.isValid && /spider|creeper|skeleton|zombie|witch|enderman/.test(e.name ?? "") && flat(e.position, p) < 64 && Math.abs(e.position.y - p.y) < 14).map((e) => `${e.name}@${Math.round(flat(e.position, p))}/${Math.round(e.position.y - p.y)}`).join(" ") });
  }
  if (!c.nav.sealed() || c.bot.health < 14 || c.ticks < (c.wellAfter ?? 0)) return false;
  // a player hears them walk about over his head
  if (!around(c, /^spider$/, 15).length || danger(c)) return false;
  const C = c.cells.refresh(), f = c.nav.feet();
  const lid = new Vec3(f.x, f.y + 2, f.z);
  const wall = (y) => [[1, 0], [-1, 0], [0, 1], [0, -1]].every(([dx, dz]) => C.at(f.x + dx, y, f.z + dz) & F.STAND);
  if (!(C.at(lid.x, lid.y, lid.z) & F.DIG) || !wall(lid.y) || ![3, 4, 5].every((h) => C.at(f.x, f.y + h, f.z) & F.PASS) || c.inv.countBlocks() < 4) { c.wellAfter = c.ticks + 2000; return false; }
  const had = c.inv.count("string"), hp = c.bot.health, t0 = c.ticks;
  const was = c.survive.enabled;
  let why = "over", kills = 0;
  c.survive.enabled = false;
  const fight = new Fighter(c, { targets: GUESTS, minor: null, shield: /^$/ });
  try {
    const w = fight.weapon();
    if (w) await c.act.hold(w);
    if (!(await c.act.dig(lid))) return false;
    const up = await c.nav.trip.walker._pillar({ x: f.x, y: f.y, z: f.z }, { x: f.x, y: f.y + 1, z: f.z }, () => null);
    if (!up.ok) return false;
    if (w) await c.act.hold(w);
    for (let quiet = 0; c.ticks - t0 < 1500; ) {
      if ((why = danger(c))) break;
      if (c.bot.health < 10) { why = "hp"; break; }
      if (c.inv.count("string") >= 3) { why = "enough"; break; }
      const spiders = around(c, /^spider$/, 16);
      const did = fight.step();
      quiet = spiders.length ? 0 : quiet + 1;
      if (quiet > 60) { why = "gone"; break; }
      // it has to see somebody to come: a jump lifts the eyes over the rim
      const close = spiders.some((e) => flat(e.position, c.bot.entity.position) < 2.6);
      const look = did === "idle" && spiders.length && !close && c.bot.entity.onGround && (c.ticks - t0) % 12 === 0;
      if (look) await c.bot.lookAt(spiders[0].position.offset(0, 0.5, 0), true);
      c.bot.setControlState("jump", !!look);
      await c.tick();
    }
    c.bot.setControlState("jump", false);
    kills = fight.stats.kills;
    if (kills) await c.tick(12); // the drops fly for a moment
    if (kills && c.inv.count("string") < 3) await grab(c, f);
  } finally {
    fight.close();
    c.nav.halt();
    // down again and the lid on
    try {
      if (!c.dead) {
        for (let k = 0; k < 3 && c.nav.feet().y > f.y && flat(c.nav.feet(), f) < 0.5; k++) {
          await c.act.dig(new Vec3(f.x, c.nav.feet().y - 1, f.z));
          for (let t = 0; t < 10 && !(c.bot.entity.onGround && c.bot.entity.position.y < f.y + 0.1); t++) await c.tick();
        }
        for (let k = 0; k < 4 && !c.nav.sealed(); k++) if (flat(c.nav.feet(), f) > 0.5 || !(await c.act.place(lid, { tries: 2 }))) await c.nav.bunker();
      }
    } finally { c.survive.enabled = was; }
  }
  c.journal.log("well", { why, kills, string: c.inv.count("string") - had, lost: +(hp - c.bot.health).toFixed(1), ticks: c.ticks - t0, sealed: c.nav.sealed(), pos: c.where() });
  c.wellAfter = c.ticks + (kills ? 40 : 300);
  return kills > 0;
}

/**
 * No spider near enough to notice us: a tunnel under the nearest one. Three blocks of ground stay overhead, so nobody up
 * there knows; where it ends there is ground above for the next well.
 */
export async function stalk(c) {
  if (!c.nav.sealed() || c.ticks < (c.stalkAfter ?? 0) || c.bot.health < 14) return false;
  const p = c.bot.entity.position;
  const mobs = Object.values(c.bot.entities).filter((e) => e.isValid);
  const C = c.cells.refresh();
  const list = mobs.filter((e) => e.name === "spider" && outside(C, e.position) && flat(e.position, p) < 56 && Math.abs(e.position.y - p.y) < 14)
    .map((e) => ({ e, s: flat(e.position, p) + mobs.filter((q) => /^(creeper|skeleton|witch|stray)$/.test(q.name ?? "") && flat(q.position, e.position) < 10).length * 15 })).sort((a, b) => a.s - b.s);
  const prey = list[0]?.e;
  if (!prey) return false;
  const q = prey.position.clone(), t0 = c.ticks;
  const solid = (x, y, z) => !!(C.at(x, y, z) & F.STAND) && !(C.at(x, y, z) & F.FALL);
  const fits = (x, y, z) => solid(x, y + 2, z) && !!(C.at(x, y + 2, z) & F.DIG) && [3, 4, 5].every((h) => C.at(x, y + h, z) & F.PASS && !(C.at(x, y + h, z) & F.WATER)) && [[1, 0], [-1, 0], [0, 1], [0, -1]].every(([a, b]) => solid(x + a, y + 2, z + b));
  const g = { h: (x, y, z) => Math.max(0, Math.hypot(x - q.x, z - q.z) - 7) * 5, done: (x, y, z) => Math.hypot(x - q.x, z - q.z) <= 8 && fits(x, y, z) };
  const ok = await c.nav.go(g, { mode: "mole", timeout: 1500, stall: 400, soft: true, until: () => !prey.isValid || flat(prey.position, q) > 14, plan: { cave: 200, openAir: Infinity, maxDrop: 2, weight: 2, maxNodes: 40000 } });
  if (!c.nav.sealed()) await c.nav.bunker();
  c.journal.log("well", { why: "stalk", ok, d: Math.round(prey.isValid ? flat(prey.position, c.bot.entity.position) : -1), ticks: c.ticks - t0, sealed: c.nav.sealed(), pos: c.where() });
  c.stalkAfter = c.ticks + (ok ? 60 : 200);
  c.wellAfter = 0;
  return ok;
}

/** String that fell beside the hole: out for it and back while nobody dangerous is about. */
async function grab(c, home) {
  const near = () => danger(c) || around(c, /^(spider|zombie|zombie_villager|husk|skeleton|creeper|stray)$/, 12).length > 0;
  const lying = () => Object.values(c.bot.entities).filter((e) => e.name === "item" && e.isValid && c.act.dropName(e) === "string" && flat(e.position, c.bot.entity.position) < 9 && Math.abs(e.position.y - c.bot.entity.position.y) < 7);
  if (!lying().length) return;
  const n = c.inv.count("string"), t0 = c.ticks, risky = near();
  if (!risky) for (let k = 0; k < 3 && lying().length && !near(); k++) await c.act.collect(lying()[0].position.clone(), { radius: 5, names: "string", timeout: 260 });
  if (!risky) await c.nav.go(goal.at(new Vec3(home.x, home.y, home.z)), { timeout: 400, stall: 200, soft: true, plan: { maxNodes: 4000 } });
  c.journal.log("well", { why: "grab", risky, string: c.inv.count("string") - n, left: lying().length, ticks: c.ticks - t0, pos: c.where() });
}
/** Is there only sky above it? One in a cave below is a day's work. */
function outside(C, p) {
  const x = Math.floor(p.x), z = Math.floor(p.z);
  for (let y = Math.floor(p.y) + 1; y < p.y + 50; y++) if (!(C.at(x, y, z) & F.PASS)) return false;
  return true;
}
