/**
 * Ender pearls from endermen. In: the Nether, sword, 20+ blocks. Out: pearls and eyes for the whole frame.
 * Bartering is left out: since 1.16.2 a gold ingot is worth 0.06 pearl. A warped forest is full of endermen and of
 * nothing else, so the stage looks for one, climbs a four-block post and calls them one by one.
 * An angry enderman does not forget in the Nether: it is killed from the post or left behind through the rock.
 * Fails: no_forest, nav_*.
 */
import vec3 from "vec3";
import { Fail } from "../core/errors.js";
import { F } from "../core/cells.js";
import { goal } from "../core/nav.js";
import { Perch } from "../end/perch.js";
import { clearOf, scout } from "../end/scout.js";
import { burrow, install, leg, picks } from "../nether/roam.js";
import { eyesNeeded, eyeStock } from "./eyes.js";
const { Vec3 } = vec3;

const FOREST = ["warped_nylium", "warped_stem"];
const SIGNS = new Set(FOREST);
const CALL = 30; // servers let mobs farther than 32 blocks sleep: one that was stared at from there stays angry and never comes
const OPEN = { digCost: 5, maxNodes: 40000 }; // netherrack is so soft that the shortest way is a tunnel, and a tunnel has no view
export const pearls = (c) => c.inv.count("ender_pearl") + eyeStock(c);

export default {
  name: "pearls",
  budget: 48000,
  attempts: 10,
  done: (c) => pearls(c) >= eyesNeeded(c),
  ready: (c) => (c.dimension !== "nether" ? "not_nether" : !c.inv.weapon() ? "no_weapon" : c.inv.countBlocks() < 12 ? "no_blocks" : true),

  async run(c) {
    notePortal(c);
    install(c);
    await picks(c);
    if (c.memory.spawner) await clearOf(c, c.memory.spawner);
    const perch = (c.perch ??= new Perch(c));
    while (!this.done(c)) {
      const wild = perch.wild(24).length > 0;
      if (wild || (perch.targets(CALL).length && c.ticks > (perch.shy ?? 0))) await hunt(c, perch, wild);
      else await roam(c, perch);
      await c.tick();
    }
  },
};

export function notePortal(c) {
  if (c.memory.netherPortal) return;
  const p = c.sight.look(["nether_portal"], { radius: 24 })[0];
  if (p) c.remember({ netherPortal: { x: p.x, y: p.y, z: p.z } });
}

const lying = new Set(); // pearls that were gone for once already
/** Forest that was seen but not walked through yet, nearest first. */
const fresh = (c, radius) => {
  // new ones appear all the time: what was empty a minute ago is worth another walk
  c.perch.been = c.perch.been.filter((b) => c.ticks - b.t < 1500);
  return c.sight.known(FOREST, { radius, limit: 2000 }).filter((p) => c.perch.been.every((b) => Math.hypot(p.x - b.x, p.z - b.z) > 20));
};

/** No forest in sight: go and look for one. */
async function search(c) {
  const look = () => { c.sight.scan({ range: 96, rays: 500, only: SIGNS }); return fresh(c).length >= 8 || c.perch.targets(CALL).length > 0; };
  if (!(await scout(c, { key: "forestStops", look }))) throw new Fail("no_forest");
}

/** A full bag picks up no pearls. What the route needs no more goes first, then the rock beyond three stacks. */
const TRASH = /^(.*_wool|sandstone|raw_iron|quartz|gold_nugget|iron_nugget|nether_brick_fence|warped_wart_block|wooden_.*|stone_(sword|shovel|hoe)|golden_.*|warped_(nylium|roots|fungus)|crimson_.*|twisting_vines|nether_sprouts|soul_(sand|soil)|basalt|rotten_flesh|bone|magma_cream)$/; // feathers, flint, string and arrows are for the bow (archer.js)
async function room(c, free = 3) {
  const { inv, bot } = c;
  for (let k = 0; k < 24 && inv.freeSlots() < free; k++) {
    const rock = inv.items.filter((i) => i.name === "netherrack");
    const i = inv.items.find((i) => TRASH.test(i.name)) ?? (rock.length > 3 ? rock.sort((a, b) => a.count - b.count)[0] : null);
    if (!i) { await inv.tidy({ keepFree: free }); break; }
    await c.quietly("toss", () => bot.tossStack(i), 40);
    await c.tick(2);
  }
}

async function hunt(c, perch, wild) {
  c.tube = false;
  if (!wild) await room(c);
  if (!perch.raised()) {
    if (wild && (c.nav.sealed() || perch.wild(14).length)) return den(c, perch); // no time for a post any more
    let site = perch.site(9, !wild);
    if (!site && !wild) {
      // rough ground here: closer to the one in sight there may be a better place
      const t = perch.targets(CALL)[0]?.position;
      if (!t) return;
      await c.nav.go(goal.near(new Vec3(Math.floor(t.x), Math.floor(t.y), Math.floor(t.z)), 7), { timeout: 240, stall: 120, soft: true, plan: OPEN, until: () => perch.wild(24).length > 0 || (c.ticks % 20 === 0 && !!(site = perch.site())) });
      c.nav.halt();
      site = perch.site();
    }
    if (!site || !(await perch.climb(site))) {
      c.journal.log("pearls", { what: site ? "no_climb" : "no_site", wild: perch.wild(24).length, pos: c.where() });
      if (perch.wild(24).length) return den(c, perch);
      perch.shy = c.ticks + 120; // walk on for a while before the next try
      return roam(c, perch);
    }
  }
  const drops = [];
  let calls = 0, idle = 0;
  while (calls < 24) {
    const enough = pearls(c) + drops.length / 2 >= eyesNeeded(c) + 1;
    // one at a time: with two angry ones around a look holds only one of them
    if (!perch.wild(40).length) {
      const t = enough ? null : perch.targets(CALL).find((e) => perch.comes(e));
      if (!t) break;
      calls++;
      if (!(await perch.provoke(t))) continue;
    }
    const r = await perch.fight();
    drops.push(...r.drops);
    c.journal.log("pearls", { what: "fight", hits: r.hits, killed: r.drops.length, kills: perch.kills, hp: +c.bot.health.toFixed(1), pos: c.where(), wild: perch.wild(40).map((e) => `${e.position.minus(c.bot.entity.position).floored()} on ${c.cells.name(Math.floor(e.position.x), Math.floor(e.position.y - 0.5), Math.floor(e.position.z))}`) });
    if (!perch.up()) break;
    // angry and still away: it cannot get here
    if (r.hits) idle = 0;
    else if (++idle >= 3) break;
  }
  await perch.heal();
  const left = perch.wild(40).length;
  await perch.down();
  await pick(c, drops);
  if (left) return idle ? hide(c, perch) : den(c, perch); // from farther than 16 blocks they jump after us
  if (!drops.length) { perch.shy = c.ticks + 200; perch.been.push({ x: c.nav.feet().x, z: c.nav.feet().z, t: c.ticks }); } // nobody came: not from here
}
async function pick(c, drops) {
  if (!drops.length) return;
  await room(c, 1);
  const me = c.bot.entity.position, lying = Object.values(c.bot.entities).filter((e) => e.name === "item").map((e) => `${c.act.dropName(e)}@${e.position.minus(me).floored()}`);
  for (const p of drops) await c.act.collect(p, { radius: 5, names: "ender_pearl", timeout: 120 });
  c.journal.log("pearls", { what: "bag", pearls: pearls(c), lying, kills: c.perch.kills, pos: c.where() });
}

/** Angry ones around and no post: wait for them in a den. */
async function den(c, perch) {
  const from = c.nav.feet(), hp = c.bot.health;
  let ok = perch.up() || (await perch.dig());
  if (!ok && /lid|sides|burrow/.test(perch.why)) {
    // deep in the rock or on a thin crust: to the nearest open ground that is thick enough
    const C = c.cells.refresh();
    const good = (x, y, z) => [0, 1, 2].every((h) => C.at(x, y + h, z) & F.PASS) && [1, 2, 3, 4].every((h) => C.at(x, y - h, z) & F.STAND && C.at(x, y - h, z) & F.DIG) && Math.hypot(x - from.x, z - from.z) > 2;
    if (await c.nav.go({ done: good, h: () => 0 }, { timeout: 300, stall: 200, soft: true, plan: { maxNodes: 20000 } })) ok = await perch.dig();
  }
  const drops = [];
  let hits = 0;
  try {
    for (let idle = 0; ok && perch.up() && idle < 2 && perch.wild(40).length;) {
      const r = await perch.fight();
      drops.push(...r.drops);
      hits += r.hits;
      idle = r.hits ? 0 : idle + 1;
    }
  } finally { perch.den = null; }
  c.journal.log("pearls", { what: "den", ok, why: perch.why, hits, killed: drops.length, wild: perch.wild(40).length, lost: +(hp - c.bot.health).toFixed(1), from: [from.x, from.y, from.z], pos: c.where() });
  await pick(c, drops);
  if (!ok || (!drops.length && perch.wild(40).length)) await hide(c, perch);
}

/** Three blocks tall, an enderman does not fit into a tunnel: into the ground and away through the rock. */
async function hide(c, perch) {
  const f = c.nav.feet(), hp = c.bot.health;
  const ok = (await burrow(c)) || (await c.nav.bunker());
  const from = Object.values(perch.wild(40)).map((e) => e.position.clone());
  await c.survive.rest({ min: 20, max: 1200, to: 18 });
  // only through the rock: in the open it is faster than anyone
  const plan = { minY: Math.min(33, f.y), maxY: 118, cave: 200, openAir: Infinity, maxDrop: 2, weight: 1.5, maxNodes: 60000 };
  await c.nav.go(goal.away(from.length ? from : [f], 26), { mode: "mole", timeout: 1600, stall: 500, soft: true, plan });
  c.journal.log("pearls", { what: "hide", ok, lost: +(hp - c.bot.health).toFixed(1), wild: from.length, from: [f.x, f.y, f.z], pos: c.where() });
  perch.been.push({ x: f.x, z: f.z, t: c.ticks });
}

/** Through the forest from one known part to another until an enderman is in sight; no forest known: look for one. */
async function roam(c, perch) {
  const f = c.nav.feet();
  if (!c.nav.sealed()) perch.been.push({ x: f.x, z: f.z, t: c.ticks });
  c.sight.scan({ range: 64, rays: 200, only: SIGNS });
  // a pearl on the ground, from a fight that ended in a hurry
  const lost = Object.values(c.bot.entities).find((e) => e.name === "item" && c.act.dropName(e) === "ender_pearl" && !lying.has(e.id) && e.position.distanceTo(c.bot.entity.position) < 32 && c.act.clearLine(c.act.eye(), e.position.offset(0, 0.3, 0)));
  if (lost) {
    lying.add(lost.id);
    await room(c);
    await leg(c, goal.near(lost.position.floored(), 2), { timeout: 600, mode: "walk", plan: OPEN, until: () => perch.wild(20).length > 0 });
    await c.act.collect(lost.position.clone(), { radius: 5, names: "ender_pearl", timeout: 200 });
    c.journal.log("pearls", { what: "found", pearls: pearls(c), pos: c.where() });
  }
  const parts = fresh(c);
  if (!parts.length && c.memory.forest) { parts.push(c.memory.forest); c.remember({ forest: null }); } // seen while the fortress was looked for
  if (!parts.length) return search(c);
  const to = parts[0];
  // far away: through the rock like everywhere in the Nether; inside the forest only endermen live, so walk and look
  if (Math.hypot(to.x - f.x, to.z - f.z) > 40) return void (await leg(c, goal.near(new Vec3(to.x, to.y + 1, to.z), 6), { timeout: 2400 }));
  const t0 = c.ticks;
  c.tube = false;
  const ok = await c.nav.go(goal.near(new Vec3(to.x, to.y + 1, to.z), 4), { timeout: 900, stall: 300, soft: true, plan: OPEN, until: () => perch.wild(20).length > 0 || (c.ticks % 10 === 0 && c.ticks > (perch.shy ?? 0) && perch.targets(CALL).length > 0) });
  if (!ok) perch.been.push({ x: to.x, z: to.z, t: c.ticks }); // no way there
  c.journal.log("pearls", { what: "roam", to: [to.x, to.y, to.z], ok, ticks: c.ticks - t0, pos: c.where(), parts: parts.length, seen: perch.targets(CALL).length });
}
