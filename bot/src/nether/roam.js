/**
 * Moving about the Nether.
 *
 * In the open the bot walks fast and looks around; as soon as something hunts it, it goes into the rock and travels as a
 * mole until the danger is behind. Ghasts are answered with their own fireball: a blow sends it back along the look.
 */
import { strew } from "./crumbs.js";
import vec3 from "vec3";
import { F } from "../core/cells.js";
import { goal } from "../core/nav.js";
import { TOOLSTONE } from "../core/inv.js";
import { MOBS, screams } from "../core/survive.js";
import { Fighter } from "./fighter.js";
import { hitPoint } from "./rays.js";
import { escape, flow, magma, touched } from "./lava.js";
import { burning, faces, hull, imminent, install as tube, vent, watched } from "./tube.js";
const { Vec3 } = vec3;

const USUAL = {}; // how near they matter outside the Nether
const HOT = 700; // ticks underground after a threat
const RESERVE = 96; // stone for thirty pickaxes (with a dozen, one in ten went home with twelve logs in the bag and not a stone): without one netherrack gives no blocks, and every metre takes four times as long

/** Threats of the Nether on top of the common table; called once per connection. */
export function install(c) {
  if (c.netherReady) return;
  c.netherReady = true;
  strew(c);
  tube(c);
  Object.defineProperty(c.bot, "reserve", { get: () => (c.dimension === "nether" && !((c.spend4life ?? -1) > c.ticks) ? RESERVE : 0), configurable: true });
  c.heat = -1e9;
  // the game itself says so when a player steps into a fortress
  c.bot.on("messagestr", (t) => { if (t.startsWith(c.bot.username) && t.includes("[A Terrible Fortress]") && !c.memory.fort && !emptied(c.memory, c.nav.feet())) { const p = c.nav.feet(); c.remember({ fortHint: { x: p.x, y: p.y, z: p.z } }); } });
  for (const n of ["skeleton", "wither_skeleton", "hoglin", "piglin_brute", "blaze"]) USUAL[n] ??= MOBS[n]?.near;
  Object.assign(MOBS, { piglin: { near: 22 }, hoglin: { near: 9, flee: true }, wither_skeleton: { near: 8 }, skeleton: { near: 15, shoots: true }, piglin_brute: { near: 14, flee: true }, ghast: { near: 68, shoots: true }, magma_cube: { near: 4.5 }, blaze: { near: 42, shoots: true } });
  c.journal.on((ev) => { if (ev.type === "alarm" && ev.kind === "mob") c.heat = c.ticks; });
  const s = c.survive;
  // breathing of blazes carries 16 blocks and through rock, a player hears where it comes from
  const sounds = c.bot.registry.sounds ?? {};
  const shift = sounds[0] ? 0 : 1; // the data count sounds from one, the packets from zero
  c.bot._client.on("sound_effect", (k) => {
    const name = k.sound?.data?.soundName ?? sounds[(k.sound?.soundId ?? k.soundId) + shift]?.name;
    if (c.dimension !== "nether" || !/blaze/.test(name ?? "")) return;
    const pos = new Vec3(k.x / 8, k.y / 8, k.z / 8);
    if (!Object.values(c.bot.entities).some((e) => e.name === "blaze" && e.position.distanceTo(pos) < 5 && s.canSee(e))) heed(c, pos, true);
  });
  const usual = s.mob.bind(s);
  s.mob = async (threat) => {
    if (c.dimension !== "nether") return usual(threat);
    const e = c.bot.entities[threat.id];
    if (!e) return;
    c.met ??= new Map();
    c.met.set(e.id, (c.met.get(e.id) ?? 0) + 1);
    if (threat.name === "blaze" && s.gap(e) > 3) {
      // walls on every side but one hole towards it; where walls cannot be put up, the shield alone
      const ok = !(faces(c).length > 2 && imminent(c)) && c.inv.countBlocks() >= 4 && (await vent(c));
      c.journal.log("survive", { what: "vent", mob: "blaze", d: threat.d, ok, hp: +c.bot.health.toFixed(1), at: c.where() });
      if (!ok) await parry(c);
      if (c.bot.health < 14 && (await hull(c))) await s.rest({ min: 10, max: 1200, to: 18 }); // under fire with half the hearts nobody goes on
      // the same one for the fourth time: it hangs before the hole and will not leave. Forty thousand ticks of shield and wall ended with
      // five of them there. Shut the hole and dig on behind the rock, to come out somewhere else
      const n = c.met.get(e.id);
      if (c.stage !== "rods" && n >= 4 && n % 2 === 0) {
        const from = e.position.clone(), f = c.nav.feet();
        if (await hull(c)) {
          await retreat(c, from, 30);
          c.nav.trip.scar(f.x, f.y, f.z, 5, 60, 180000);
          c.journal.log("survive", { what: "leave", mob: "blaze", met: n, from: [f.x, f.y, f.z], at: c.where(), hp: +c.bot.health.toFixed(1) });
        }
      }
      return;
    }
    // an enderman that was looked in the eye takes six hearts in three seconds and needs five blows to die: it has no reach into a
    // closed cell, and in half a minute it forgets
    if (threat.name === "enderman") {
      // walls do not go up around somebody who stands in their place: one laid bricks for eighty ticks at arm's length and was dead.
      // The shield towards its eyes first: stared at from so near it leaps away, and that is the moment for the walls
      let ok = c.nav.sealed();
      for (let k = 0; k < 5 && !ok && c.bot.entities[e.id]?.isValid && screams(c, e); k++) {
        if (s.gap(e) < 4.5 && s.canSee(e)) await duel(c, 160, () => s.gap(e) > 6);
        ok = c.inv.countBlocks() >= 4 && s.gap(e) > 3.4 && (await hull(c));
        if (!ok) await c.tick(2);
      }
      for (let t = 0; ok && t < 900 && c.bot.entities[e.id]?.isValid && screams(c, e) && s.gap(e) < 20; t++) { if (t % 40 === 0 && c.bot.food < 18 && c.inv.food()) await c.act.eat(); await c.tick(); }
      c.journal.log("survive", { what: "walls", mob: "enderman", d: threat.d, ok, hp: +c.bot.health.toFixed(1), at: c.where() });
      if (ok && c.bot.health < 14) await s.rest({ min: 10, max: 900, to: 17 });
      return;
    }
    // a ghast by a drop: running over a bridge from it is how one falls. Back into the own tunnel when its mouth is near, else
    // walls of stone; wait until it looks away, go on between walls
    if (threat.name === "ghast" && s.ledge()) {
      const hp = c.bot.health;
      let ok = false, how = "tunnel";
      c.hard = true;
      try {
        ok = await backIn(c);
        if (!ok && c.inv.countBlocks() >= 6) { how = "walls"; ok = await hull(c); }
        for (let t = 0, calm = 0, h = c.bot.health; ok && t < 400 && calm < 60; t++) {
          calm = c.bot.entities[e.id]?.isValid && aims(c, e) ? 0 : calm + 1;
          if (!(await c.act.douse())) await c.tick();
          if (c.bot.health < h - 1) { h = c.bot.health; if (faces(c).length && !(await hull(c))) break; } // a hole in the wall: mend it at once
          h = Math.max(h, c.bot.health);
        }
      } finally { c.hard = false; }
      c.watchedAt = c.ticks + 200;
      c.journal.log("survive", { what: how, mob: "ghast", d: threat.d, ok, lost: +(hp - c.bot.health).toFixed(1), hp: +c.bot.health.toFixed(1), at: c.where() });
      if (ok) { if (c.bot.health < 14 && !faces(c).length) await s.rest({ min: 10, max: 900, to: 17 }); return; }
    }
    // by a drop or lava every blow is a throw: walls first, swords never
    // with a sword already at the throat the walls come too late: two died laying bricks with a wither skeleton two blocks away. The shield first
    const close = /^(wither_skeleton|piglin|zombified_piglin|hoglin|magma_cube)$/.test(threat.name) && !archer(e) && s.gap(e) < (threat.name === "wither_skeleton" ? 7 : 3.6) && s.canSee(e) && c.bot.inventory.slots[45]?.name === "shield";
    if (threat.name !== "ghast" && s.ledge() && !close) {
      const ok = c.inv.countBlocks() >= 6 && (await hull(c));
      c.journal.log("survive", { what: "walls", mob: threat.name, d: threat.d, ok, hp: +c.bot.health.toFixed(1), at: c.where() });
      if (ok) { await s.rest({ min: 10, max: 900, to: 16 }); s.mute("mob", 30); c.watchedAt = c.ticks + 200; return; } // out on a bridge there is no rock to retreat through: one fell from seventy blocks on that way
    }
    const visible = s.hostiles(16).filter((x) => x.e.name !== "ghast" && s.canSee(x.e));
    const brute = visible.some((x) => x.e.name === "piglin_brute");
    // one or two of the ordinary ones that are close anyway: a shield and an axe settle it, turning the back does not
    if (threat.name !== "ghast" && !brute && visible.length <= 2 && c.bot.health >= 9 && s.gap(e) <= 6.5) {
      const r = await duel(c, 260);
      if (r === "lava") return escape(c);
      if (r === "clear" && threat.name === "blaze" && !c.bot.entities[e.id]) await c.act.collect(c.bot.entity.position.clone(), { radius: 7, names: ["blaze_rod"], timeout: 120 });
      if (r === "clear" && c.bot.health >= 14) return;
    }
    const at = e.position.clone();
    const shooter = threat.name === "ghast" || !!MOBS[threat.name]?.shoots || archer(e);
    // netherrack is no wall for a ghast: its ball blows the cell open and the next one comes in
    c.hard = threat.name === "ghast";
    let ok;
    try { ok = await cover(c, shooter || brute); } finally { c.hard = false; }
    c.journal.log("survive", { what: "cover", mob: threat.name, d: threat.d, crowd: visible.length, ok, hp: +c.bot.health.toFixed(1), at: c.where() });
    if (ok !== true) {
      // a ghast at 40 blocks is not worth a duel, but where there is no rock its fireball goes back to it
      if (threat.name === "ghast") return ghast(c, threat.id);
      await duel(c, 400);
      ok = await cover(c);
      if (ok !== true) return;
    }
    c.hard = threat.name === "ghast";
    try { await s.rest({ min: 10, max: 900, to: 16 }); } finally { c.hard = false; }
    s.mute("mob", 30);
    if (threat.name !== "ghast") await retreat(c, c.bot.entities[threat.id]?.position ?? at);
  };
  s.outOfLava = () => escape(c);
  const check = s.check.bind(s);
  let hp = 20;
  s.check = () => {
    const t = check();
    const lost = hp - c.bot.health;
    hp = c.bot.health;
    if (!s.enabled || c.dimension !== "nether" || !c.bot.entity) return t;
    if (touched(c)) return { kind: "lava" }; // before everything else: the feet can be on dry stone while the body burns
    // a steak can wait, a volley cannot: one sat down to eat on a bridge between the first ball and the second
    if (t && !(/^(eat|rest|tool)$/.test(t.kind) && lost >= 2.2)) return t;
    if ((s.cool.get("lava") ?? -1) <= c.ticks && (flow(c).length || magma(c))) return { kind: "lava", what: "flow" };
    // a blow from someone who is not on the list of near ones: an archer or a blaze from afar
    // a burning body loses one a second, a ball takes three or four: one stood on its balcony and planned while three hit it, "it only burns"
    if (lost >= (Number(c.bot.entity.metadata?.[0] ?? 0) & 1 ? 2.2 : 1.8)) {
      const me = c.bot.entity.position;
      const e = Object.values(c.bot.entities).filter((q) => MOBS[q.name] && q.isValid && q.position.distanceTo(me) < (q.name === "ghast" ? 75 : q.name === "blaze" ? 52 : 40) && (s.canSee(q) || s.gap(q) < 1.7)).sort((p, q) => p.position.distanceTo(me) - q.position.distanceTo(me))[0];
      if (e) return { kind: "mob", name: e.name, id: e.id, d: +e.position.distanceTo(me).toFixed(1), shot: true };
    }
    return t;
  };
  const matters = s.matters.bind(s);
  s.matters = (x) => (c.dimension === "nether" ? x.k.shoots || x.k.flee || archer(x.e) || Math.abs(x.e.position.y - c.bot.entity.position.y) < 4 : matters(x));
  const hostiles = s.hostiles.bind(s);
  s.hostiles = (range) => {
    if (c.dimension !== "nether") return hostiles(range).filter((x) => x.d <= (USUAL[x.e.name] ?? 99));
    return hostiles(range === undefined ? 70 : range).filter((x) => {
      const n = x.e.name;
      // the same one for the fourth time: hiding from it settles nothing, the work goes on until it really comes close
      if ((c.met?.get(x.e.id) ?? 0) > 3 && x.d > 3.4 && /^(piglin|hoglin|magma_cube|wither_skeleton)$/.test(n) && !archer(x.e)) return false;
      if (n === "piglin") return !gilded(c) && (x.d <= 9 || (archer(x.e) && x.d <= 13)); // gold on the feet or the head makes them friendly
      if (n === "ghast") return aims(c, x.e); // they float everywhere: only one that shoots at us is worth stopping for
      // near the cage there are always some that burn: from afar they matter only to one who looks out from a height
      if (n === "blaze") return x.d < 3.4 || (burning(c, x.e) > 34 && x.d <= (c.stage === "fortress" ? 42 : 30));
      return true;
    });
  };
}
/** Blazes live only by their cage: every place where one was seen or heard is worth a look. */
/** A fortress that was searched to the end: its blazes are no news. One stood for eighty thousand ticks and went nowhere, "there is a fortress here". */
export const emptied = (m, p) => (m.emptyForts ?? []).some((f) => Math.hypot(f.x - p.x, f.z - p.z) < 130);
export function heed(c, p, heard = false) {
  const at = { x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z), heard };
  const m = c.memory;
  if (m.spawner) return;
  if (!m.fort) { if (!m.fortHint && !emptied(m, at)) c.remember({ fortHint: at }); return; }
  const list = (m.fort.blazes ??= []);
  if (list.some((q) => Math.hypot(q.x - at.x, q.y - at.y, q.z - at.z) < 7)) return;
  list.push(at);
  c.journal.log("fortress", { what: heard ? "heard" : "blaze", at: [at.x, at.y, at.z], from: c.where() });
}

/** The mouth is open or its fireball is already on the way. */
function aims(c, e) {
  if (e.metadata?.[16] === true || e.metadata?.[16] === 1) return true;
  const me = c.bot.entity.position;
  return Object.values(c.bot.entities).some((q) => {
    if (q.name !== "fireball") return false;
    const v = q.velocity, d = q.position.distanceTo(me);
    return d < 70 && (!v || (v.x === 0 && v.y === 0 && v.z === 0) || (me.x - q.position.x) * v.x + (me.y - q.position.y) * v.y + (me.z - q.position.z) * v.z > 0);
  });
}
/** Three fireballs from afar: stand behind the shield while they come, then five quiet seconds to go on. */
export async function parry(c) {
  c.nav.halt();
  const f = new Fighter(c, { targets: /^blaze$/, minor: null });
  const t0 = c.ticks;
  let calm = 0;
  try {
    while (c.ticks - t0 < 110 && calm < 6) {
      const near = c.survive.hostiles(48).filter((x) => x.e.name === "blaze" && c.survive.canSee(x.e)), shot = f.incoming();
      // the shield counts only after five ticks without a break: step() lowered it whenever nobody's eyes were in line. It faces the ball, not the nearest one
      if (f.target()) f.step();
      else if (near.length || shot) { f.face(shot && shot.eta < 12 ? shot.e.position : near[0]?.e.position.offset(0, 1, 0) ?? shot.e.position); f.raise(); }
      else if (calm > 3) f.lower();
      calm = near.length || shot ? 0 : calm + 1;
      await c.tick();
    }
  } finally { f.close(); }
  c.journal.log("survive", { what: "parry", ticks: c.ticks - t0, hurt: +f.stats.hurt.toFixed(1), hp: +c.bot.health.toFixed(1), at: c.where() });
}
const archer = (e) => /bow$/.test(e.heldItem?.name ?? e.equipment?.[0]?.name ?? "");
const gilded = (c) => c.bot.inventory.slots.slice(5, 9).some((i) => i?.name.startsWith("golden_"));
export const hot = (c) => c.ticks - c.heat < HOT;

/** Something with teeth is at arm's length and sees us: digging now means blows in the back. */
const pressed = (c) => c.survive.hostiles(6).some((x) => x.e.name !== "ghast" && c.survive.gap(x.e) < 3.1 && c.survive.canSee(x.e));

/**
 * Shield and axe against whatever comes near. "clear": nobody in sight; "far": they stay out of reach (archers);
 * "time": still at it.
 */
async function duel(c, limit = 300, over = null) {
  const { bot } = c;
  c.nav.halt();
  // an enderman only when it is after us: the others are neighbours
  const wild = Object.values(bot.entities).some((e) => e.name === "enderman" && screams(c, e) && e.position.distanceTo(bot.entity.position) < 24);
  const FOES = wild ? /^(piglin|piglin_brute|hoglin|zoglin|wither_skeleton|skeleton|blaze|magma_cube|enderman)$/ : /^(piglin|piglin_brute|hoglin|zoglin|wither_skeleton|skeleton|blaze|magma_cube)$/;
  const f = new Fighter(c, { targets: FOES, minor: null, shield: FOES });
  const t0 = c.ticks, hp = bot.health;
  let unseen = 0, far = 0, res = "time";
  const names = new Set();
  // the axe must be on the bar, the fighter only switches slots
  const w = f.weapon();
  if (w) await c.act.hold(w);
  try {
    while (c.ticks - t0 < limit) {
      const near = c.survive.hostiles(12).filter((x) => x.e.name !== "ghast" && c.survive.canSee(x.e));
      for (const x of near) names.add(x.e.name);
      unseen = near.length ? 0 : unseen + 1;
      far = near.length && !near.some((x) => c.survive.gap(x.e) < 5) ? far + 1 : 0;
      if (touched(c)) { res = "lava"; break; }
      if (over?.()) { res = "over"; break; }
      if (unseen > 25) { res = "clear"; break; }
      if (far > 50) { res = "far"; break; }
      const did = f.step();
      // the shield covers only the front: nothing to block means looking at the nearest one
      if (near.length && (did === "idle" || did === "wait") && !f.target()) { const q = near[0].e; await bot.lookAt(q.position.offset(0, (q.height ?? 1.8) * 0.8, 0), true); f.raise(); }
      await c.tick();
    }
  } finally { f.close(); }
  c.journal.log("survive", { what: "duel", res, mobs: [...names].join("+"), hits: f.stats.hits, kills: f.stats.kills, hurt: +f.stats.hurt.toFixed(1), hp: +bot.health.toFixed(1), ticks: c.ticks - t0, was: +hp.toFixed(1) });
  return res;
}

/** Out of reach the cheapest way: in a tunnel plug its ends, in the open go down into the ground. true, false or "pressed". */
export async function cover(c, run = true) {
  const { cells: C, nav } = c;
  if (nav.sealed() && !pressed(c)) return true;
  if (pressed(c)) return "pressed";
  const f = nav.feet();
  C.refresh();
  const open = (x, y, z) => +!!(C.at(x, y, z) & (F.PASS | F.LOW | F.REPL));
  const count = (f) => SIDES.reduce((n, [dx, dz]) => n + open(f.x + dx, f.y, f.z + dz) + open(f.x + dx, f.y + 1, f.z + dz), 0) + open(f.x, f.y + 2, f.z);
  const holes = count(f);
  if (holes <= 4 && c.inv.countBlocks() > holes && (await nav.bunker())) return true;
  if (await burrow(c)) return true;
  if (pressed(c)) return "pressed";
  C.refresh();
  if (count(nav.feet()) <= 4) return nav.bunker(); // stopped half way down: finish it from here
  if (!run) return "pressed"; // on foot they are faster: face them
  // a bridge or a thin crust: run to the nearest ground that is deep enough, no farther than a dozen blocks
  const deep = (x, y, z) => { for (let d = 1; d <= 4; d++) { if (!(C.at(x, y - d, z) & F.STAND) || !(C.at(x, y - d, z) & F.DIG)) return false; if (d < 4) for (const [dx, dz] of SIDES) if (C.at(x + dx, y - d, z + dz) & F.LAVA) return false; } return true; };
  const me = nav.feet();
  if (await nav.go({ h: () => 0, done: (x, y, z) => deep(x, y, z) }, { mode: "walk", timeout: 160, stall: 120, soft: true, until: () => pressed(c), plan: { maxNodes: 5000, canDig: false, extra: (x, y, z) => (Math.abs(x - me.x) + Math.abs(z - me.z) > 14 ? 500 : 0) } })) {
    if (pressed(c)) return "pressed";
    if (await burrow(c)) return true;
  }
  if (pressed(c)) return "pressed";
  return nav.bunker();
}

/** A few steps back into the tunnel the bot came from, where rock is on every side, and a plug behind. False when there is none near. */
async function backIn(c) {
  const { nav } = c;
  const C = c.cells.refresh();
  const rock = (x, y, z) => !(C.at(x, y, z) & (F.PASS | F.LOW | F.LAVA | F.REPL));
  const mine = (x, y, z) => nav.isTunnel(x, y, z);
  const inside = (x, y, z) => {
    // one step up on a pillar in the own shaft has its floor from the pillar
    if (!mine(x, y, z) || !(C.at(x, y - 1, z) & F.STAND || mine(x, y - 1, z))) return false;
    // the foot of a shaft is as good as a tunnel: two came down one, laid two blocks of a bridge, saw a ghast and "had no way back"
    if (!rock(x, y + 2, z) && !mine(x, y + 2, z) && !mine(x, y + 1, z)) return false;
    // a floor one block thick over a cave is netherrack that the ball blows away: one waited there behind its plugs and fell eighty blocks
    if (!rock(x, y - 2, z)) return false;
    let own = 0, thin = 0;
    for (const [dx, dz] of SIDES) {
      if (rock(x + dx, y, z + dz) && rock(x + dx, y + 1, z + dz)) { if (!rock(x + 2 * dx, y, z + 2 * dz) || !rock(x + 2 * dx, y + 1, z + 2 * dz)) thin++; continue; }
      if (!mine(x + dx, y, z + dz) && !mine(x + dx, y + 1, z + dz)) return false;
      own++;
    }
    return own <= 3 && thin <= 1;
  };
  const f = nav.feet();
  if (!inside(f.x, f.y, f.z) && !(await nav.go({ h: () => 0, done: inside }, { mode: "walk", timeout: 140, stall: 100, soft: true, tries: 0, plan: { maxNodes: 1500, canDig: false, extra: (x, y, z) => (Math.abs(x - f.x) + Math.abs(z - f.z) > 14 ? 500 : 0) } }))) return false;
  return nav.bunker();
}

/** From behind the plugs through solid rock, away from what waits outside. Best effort: where there is no rock the bot stays. */
async function retreat(c, from, far = 14) {
  const me = c.bot.entity.position, hp = c.bot.health;
  if (me.distanceTo(from) > far) return;
  // the alarms are off in here: not a step through open air, and back to them at the first blow
  const stop = () => c.bot.health < hp - 1.5 || Object.values(c.bot.entities).some((e) => MOBS[e.name] && e.name !== "ghast" && c.survive.gap(e) < 3 && c.survive.canSee(e));
  await c.nav.go(goal.away([{ x: from.x, z: from.z }], 14), { mode: "mole", timeout: 500, stall: 300, soft: true, until: stop, plan: { minY: Math.min(33, c.nav.feet().y), maxY: 118, cave: 200, openAir: Infinity, maxDrop: 2, weight: 1.5, maxNodes: 30000 } });
}

/** Three blocks down and a lid overhead: nothing in the Nether digs. False when the ground does not allow it. */
export async function burrow(c) {
  const { cells: C, act, nav, bot } = c;
  await nav.settle();
  const f = nav.feet();
  C.refresh();
  for (let d = 1; d <= 4; d++) {
    if (!(C.at(f.x, f.y - d, f.z) & F.STAND)) return false;
    if (d < 4) for (const [dx, dz] of SIDES) if (C.at(f.x + dx, f.y - d, f.z + dz) & F.LAVA) return false;
  }
  await nav.center();
  for (let d = 1; d <= 3; d++) {
    if (pressed(c)) return false;
    if (!(await act.dig(new Vec3(f.x, f.y - d, f.z)))) return false;
    for (let w = 0; w < 14 && !(bot.entity.onGround && bot.entity.position.y < f.y - d + 0.1); w++) await c.tick();
  }
  C.refresh();
  // the lid leans on the walls of the shaft
  if (!(await act.place(new Vec3(f.x, f.y - 1, f.z)))) return false;
  return nav.sealed() || nav.bunker();
}
const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]];

/** From inside the rock: open a hole at the height of the eyes towards open space, look, close it; then the next side. */
export async function peek(c, look, list = windows(c)) {
  const { act, nav } = c;
  const f = nav.feet();
  for (const w of list) {
    const at = (k) => new Vec3(f.x + w.dx * k, f.y + 1, f.z + w.dz * k);
    let ok = true;
    for (let k = 1; ok && k <= w.thick; k++) ok = await act.dig(at(k));
    if (!ok) continue;
    await c.tick(2);
    const saw = look();
    if (w.thick) await act.place(at(1));
    if (saw) return true;
  }
  return false;
}

/** Sides where the rock ends within two blocks above open depth: [{dx, dz, n}], n blocks of rock in between. */
export function ledge(C, x, y, z) {
  const out = [];
  for (const [dx, dz] of SIDES) {
    let n = 0;
    while (n < 2 && !(C.at(x + dx * (n + 1), y + 1, z + dz * (n + 1)) & F.PASS) && C.at(x + dx * (n + 1), y + 1, z + dz * (n + 1)) & F.DIG) n++;
    let free = true;
    for (let k = 1; free && k <= 8; k++) for (let d = 0; free && d <= Math.min(5, k); d++) if (!(C.at(x + dx * (n + k), y + 1 - d, z + dz * (n + k)) & F.PASS) && !(k === 1 && d >= 1 && d <= 2)) free = false;
    if (free) out.push({ dx, dz, n });
  }
  return out;
}

/** Out to the very edge of the rock for a look down, and back behind a block. */
export async function balcony(c, look) {
  const { cells: C, act, nav } = c;
  const f = nav.feet();
  for (const s of ledge(C.refresh(), f.x, f.y, f.z)) {
    const cell = (k) => new Vec3(f.x + s.dx * k, f.y, f.z + s.dz * k);
    let ok = true;
    for (let k = 1; ok && k <= s.n; k++) ok = (await act.dig(cell(k).offset(0, 1, 0))) && (await act.dig(cell(k)));
    // a floor under every step of the way out, not only at the edge: a hole behind the thin wall was the end of one run
    for (let k = 1; ok && k <= s.n; k++) ok = !!(C.refresh().at(f.x + s.dx * k, f.y - 1, f.z + s.dz * k) & F.STAND) || (await act.place(cell(k).offset(0, -1, 0), { tries: 1 }));
    // what the client laid the server may still take back: a floor counts when it is there a moment later
    if (ok && s.n) { await c.tick(4); C.refresh(); for (let k = 1; ok && k <= s.n; k++) ok = !!(C.at(f.x + s.dx * k, f.y - 1, f.z + s.dz * k) & F.STAND); }
    if (!ok) continue;
    // lean out over the edge: sneaking does not let the body fall
    const { bot } = c;
    let saw = false;
    try {
      bot.setControlState("sneak", true);
      const yaw = Math.atan2(-s.dx, -s.dz);
      for (let t = 0; t < 10 + 14 * (s.n + 1) && !saw; t++) {
        await bot.look(yaw, -0.6, true);
        bot.setControlState("forward", true);
        await c.tick();
        const p = bot.entity.position;
        const out = (p.x - f.x - 0.5) * s.dx + (p.z - f.z - 0.5) * s.dz;
        if (out >= s.n + 0.3 && t % 4 === 0) saw = look();
        // two more steps while waiting for the picture ended a hair's breadth off the edge, over a lava lake: stand first, then look
        if (out >= s.n + 0.66) { bot.setControlState("forward", false); await c.tick(2); saw = look(); break; }
      }
      bot.setControlState("forward", false);
      await bot.look(Math.atan2(s.dx, s.dz), 0, true);
      for (let t = 0; t < 30 + 20 * s.n; t++) {
        const p = bot.entity.position;
        if ((p.x - f.x - 0.5) * s.dx + (p.z - f.z - 0.5) * s.dz <= 0.15) break; // back over solid ground before the sneaking ends
        bot.setControlState("forward", true);
        await c.tick();
      }
    } catch (e) {
      // called off while the body hangs out: whoever answers lets the sneaking go first of all, and that is a fall
      const q = cell(s.n);
      bot.setControlState("forward", false);
      if (bot.entity?.onGround) await nav.trip.walker.center(q.x, q.z, 0.2, 20);
      throw e;
    } finally { bot.setControlState("forward", false); }
    nav.halt();
    if (saw) return true;
  }
  return false;
}

/** Stand still, face the ghast and return its fireballs. Ends when it is dead, gone or out of sight for a while. */
async function ghast(c, id) {
  const { bot } = c;
  c.nav.halt();
  const t0 = c.ticks;
  let unseen = 0, back = 0;
  const last = new Map();
  while (c.ticks - t0 < 500 && unseen < 50) {
    const g = bot.entities[id];
    if (!g?.isValid) break;
    unseen = c.survive.canSee(g) ? 0 : unseen + 1;
    const eye = c.act.eye();
    const aim = g.position.offset(0, (g.height ?? 4) / 2, 0);
    let busy = false;
    for (const e of Object.values(bot.entities)) {
      if (e.name !== "fireball") continue;
      const p = e.position.offset(0, 0.5, 0);
      const d = p.distanceTo(eye);
      const was = last.get(e.id) ?? d;
      last.set(e.id, d);
      if (d > was + 0.05) continue;
      busy = true;
      const step = was - d;
      if (d - 0.5 - step <= 3.4) {
        await bot.lookAt(aim, true);
        bot.attack(e);
        back++;
      }
    }
    if (!busy || c.ticks % 5 === 0) await bot.lookAt(aim, true);
    await c.tick();
  }
  c.journal.log("survive", { what: "ghast", returned: back, killed: !bot.entities[id], hp: +bot.health.toFixed(1), ticks: c.ticks - t0 });
  if (bot.entities[id]) c.survive.mute("mob", 60);
}

/** Price of a cell for the navigator. */
export function price(c, bridge = null) {
  const depth = new Map();
  // bastions are guarded by brutes: two blows and the run is over
  const bastion = [];
  for (const p of c.sight.known(["polished_blackstone_bricks", "gilded_blackstone"], { radius: 90, limit: 4000 })) if (!bastion.some((q) => Math.hypot(q.x - p.x, q.z - p.z) < 12)) bastion.push(p);
  // where blazes live a bridge is the last resort: rock costs nothing but time
  const [sea, drop] = bridge ?? (hot(c) || c.memory.fort ? [170, 60] : [70, 22]);
  return (x, y, z, g) => {
    let p = y < 38 ? 5 : 0; // the shore of the lava sea
    for (const q of bastion) { const d = Math.hypot(q.x - x, (q.y - y) * 0.7, q.z - z); if (d < 34) p += 5 + (34 - d) * 2; }
    const floor = g.f(x, y - 1, z);
    if (!(floor & F.STAND)) {
      // a bridge: over the lava sea a slip or one ghast is the end of the run
      const k = `${x},${z}`;
      let d = depth.get(k);
      if (d === undefined) {
        d = 0;
        for (let q = y - 2; q > 5; q--) { const f = g.f(x, q, z); if (f & F.LAVA) { d = 1; break; } if (f & F.STAND) { d = y - q > 5 ? 2 : 0; break; } }
        depth.set(k, d);
      }
      p += d === 1 ? sea : d === 2 ? drop : 0;
    } else if (/^nether_brick/.test(g.name(x, y - 1, z) ?? "")) p += 14; // floors of the fortress are patrolled
    return p;
  };
}

/** One leg towards a goal. Returns true when the goal or `until` is reached, false when the way ended early. */
export async function leg(c, target, { timeout = 1600, until = null, mode = null, plan = {}, rock = false } = {}) {
  const m = mode ?? (hot(c) || WAY === "mole" ? "mole" : "walk");
  if (digsLeft(c) < 90) await picks(c);
  const lim = { minY: Math.min(33, c.nav.feet().y), maxY: 118, extra: price(c), maxDrop: 3 };
  // every window, wall and bridge costs blocks, solid rock gives two a metre: short of them the way keeps to the rock
  c.tube = m === "mole";
  if (c.tube && watched(c) && faces(c).length) await hull(c);
  const have = c.inv.countBlocks();
  const tube = c.tube;
  if (have < (tube ? (rock ? 36 : 100) : 14)) { await gather(c, tube ? (rock ? 90 : 200) : 64); c.tube = tube; } // `rock`: a way through solid rock gives more than it takes
  // the walled bridge eats up to seven blocks a metre
  const poor = have < 60 || hot(c) || !!c.memory.fort || c.stage === "rods"; // and so does one who has just been hunted
  // with an empty bag there are neither walls nor bridges: one stood at eighty-eight blocks over the ground with none, and fell
  const spent = () => c.tube && c.inv.countBlocks() < 8;
  const dry = spent();
  const go = () => c.nav.go(target, { mode: m, timeout, stall: 700, soft: true, until: () => (!dry && spent()) || !!until?.(), plan: { ...lim, ...(m === "mole" ? { cave: poor ? 20 : 8, openAir: poor ? 40 : 10, weight: 5 } : { weight: 1.6, maxNodes: 90000 }), ...plan } });
  const ok = await go();
  // on an island of forty cells without a block to bridge with, and thirty pickaxes' stone in the bag: that is what the stone is for now
  if (ok || !/^no-path/.test(c.nav.last ?? "") || c.inv.countBlocks() >= 8 || !c.inv.has(TOOLSTONE, 8) || (c.spend4life ?? -1) > c.ticks) return ok;
  c.spend4life = c.ticks + 1500;
  c.journal.note(`no way without blocks: ${c.inv.count(TOOLSTONE)} stones for bridges`);
  return go();
}
/** Under the ceiling of the Nether there is nothing but rock: no ghasts, no bridges, nobody to knock the bot off one. */
export const ROOF = 112;
export const roof = (g) => ({ done: g.done, h: (x, y, z) => g.h(x, y, z) + Math.max(0, Math.abs(y - ROOF) - 4) * 8 });
const WAY = process.env.WAY ?? "mole";

/**
 * Windows from the tunnel: sides where open space is near behind the rock and goes far, best first.
 * Each is { dx, dz, thick, view }; the hole is one block at the height of the eyes.
 */
export function windows(c, { rock = 5, min = 14 } = {}) {
  const C = c.cells.refresh();
  const f = c.nav.feet();
  const y = f.y + 1;
  const out = [];
  for (const [dx, dz] of SIDES) {
    let n = 0;
    while (n < rock && C.at(f.x + dx * (n + 1), y, f.z + dz * (n + 1)) & F.DIG && !(C.at(f.x + dx * (n + 1), y, f.z + dz * (n + 1)) & F.PASS)) n++;
    let v = 0;
    while (v < 48 && C.at(f.x + dx * (n + 1 + v), y, f.z + dz * (n + 1 + v)) & F.PASS) v++;
    if (v >= min) out.push({ dx, dz, thick: n, view: v, s: v - n * 5 });
  }
  return out.sort((a, b) => b.s - a.s);
}
/**
 * Blocks for the pockets: a stretch of new tunnel through solid rock. Cells that are open already give nothing, the bot's
 * own old galleries least of all, so they cost more than any rock.
 */
export async function gather(c, want = 64) {
  if (digsLeft(c) < 2) return false; // rock broken with bare hands gives nothing
  c.tube = false; // the walls would eat what the tunnel gives
  const n0 = c.inv.countBlocks(), t0 = c.ticks;
  const enough = () => c.inv.countBlocks() >= want;
  const open = (x, y, z, g) => (g.f(x, y, z) & F.PASS ? 30 : 0) + (g.f(x, y + 1, z) & F.PASS ? 30 : 0) + (g.f(x, y - 1, z) & F.STAND ? 0 : 200);
  for (let k = 0; k < 6 && !enough() && digsLeft(c) >= 2; k++) {
    const p = c.nav.feet();
    await c.nav.go(goal.away([{ x: p.x, z: p.z }], 20), { mode: "mole", timeout: 700, stall: 300, soft: true, until: enough, plan: { minY: Math.min(33, p.y), maxY: 118, cave: 30, openAir: 60, weight: 1.5, maxDrop: 3, extra: open } });
  }
  c.journal.log("note", { text: `blocks ${n0} to ${c.inv.countBlocks()} in ${c.ticks - t0} ticks` });
  return enough();
}

export const digsLeft = (c) => c.inv.items.filter((i) => /_pickaxe$/.test(i.name)).reduce((s, i) => s + c.inv.usesLeft(i) - 1, 0);
/** Two sticks, or the wood for them: a single plank left in the bag passed for wood, and four runs dug with bare hands to the end. */
const handles = (c) => c.inv.has("stick", 2) || c.inv.has(/_planks$/, 2) || c.inv.has(/_log$|^(crimson|warped)_stem$/);
export const canMakePick = (c) => TOOLSTONE.some((n) => c.inv.has(n, 3)) && handles(c) && (c.inv.has("crafting_table") || c.inv.has(/_planks$/, 6) || c.inv.has(/_log$|^(crimson|warped)_stem$/, 2));
/**
 * Stone pickaxes ahead of the work: every metre of tunnel costs two uses. Several at a time and seldom: each turn at the table is a
 * chance to lose the table, and one pickaxe after every sixty metres made forty of them.
 */
export async function picks(c, uses = 360) {
  // three blows instead of four, and no sweep that would anger a zombified piglin
  const { inv, act } = c, sticks = () => handles(c);
  // three diamonds from the way to the lava are worth twelve stone pickaxes and dig faster than any of them
  if (inv.has("diamond", 3) && !inv.has("diamond_pickaxe") && sticks()) {
    if (!c.nav.sealed()) await c.nav.bunker();
    const ok = await act.make("diamond_pickaxe", 1);
    c.journal.log("note", { text: `diamond pickaxe: ${!!ok}` });
  }
  // the stone is running out: the iron left over from the kit
  if (digsLeft(c) < uses && inv.count(TOOLSTONE) < 9 && inv.count("raw_iron") + inv.count("iron_ingot") >= 3 && sticks()) {
    if (!c.nav.sealed()) await c.nav.bunker();
    const n = 3 - inv.count("iron_ingot");
    const ok = (n <= 0 || (await act.smelt("raw_iron", "iron_ingot", n))) && (await act.make("iron_pickaxe", inv.count("iron_pickaxe") + 1));
    c.journal.log("note", { text: `iron pickaxe from what was left: ${!!ok}` });
  }
  const axe = c.inv.items.some((i) => /^(stone|iron|diamond|netherite)_axe$/.test(i.name) && c.inv.usesLeft(i) > 20);
  if (digsLeft(c) >= Math.min(uses, 160) && axe) return;
  if (!canMakePick(c)) return;
  await clearBag(c, 6);
  if (!c.nav.sealed()) await c.nav.bunker();
  await act.atBench(async () => {
    for (let k = 0; k < 5 && digsLeft(c) < uses + 100 && (k ? handles(c) && TOOLSTONE.some((n) => inv.has(n, 3)) : canMakePick(c)); k++) if (!(await act.make("stone_pickaxe", inv.count("stone_pickaxe") + 1))) break;
    if (!axe && inv.count(TOOLSTONE) >= 9) await act.make("stone_axe", inv.count("stone_axe") + 1);
  });
  c.journal.log("note", { text: `pickaxes for ${digsLeft(c)} blocks, stone ${c.inv.count(TOOLSTONE)}, planks ${inv.count(/_planks$/) + 4 * inv.count(/_log$|_stem$/)}, sticks ${inv.count("stick")}, tables ${inv.count("crafting_table")}, slots ${inv.freeSlots()}${digsLeft(c) < uses ? `, ${act.why}` : ""}` });
}
/** n free slots, and away from what was thrown out: two seconds later it jumps back into the bag, and the new things have no room again. */
export async function clearBag(c, n) {
  if (c.inv.freeSlots() >= n - 1) return;
  if (!(await c.inv.tidy({ keepFree: n }))) await c.inv.room(n);
  const p = c.nav.feet();
  await c.nav.go(goal.away([{ x: p.x, z: p.z }], 5), { mode: "mole", timeout: 320, stall: 200, soft: true, plan: { minY: Math.min(33, p.y), maxY: 118, cave: 30, openAir: 60, maxDrop: 2, weight: 1.5, maxNodes: 20000 } });
}
export { hitPoint, Vec3 };
