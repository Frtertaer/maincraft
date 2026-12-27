/**
 * Boat: craft, launch, sail towards a goal, get out and take the boat along.
 * As in the game client, the rider drives: thrust 0.04, friction 0.9, so the top speed is the usual 8 blocks a second.
 * Swimming the same way is 2 blocks a second among drowned.
 */
import vec3 from "vec3";
import { F } from "../core/cells.js";
import { Dead } from "../core/errors.js";
const { Vec3 } = vec3;

export const BOAT = /_(boat|raft)$/;
const DEG = Math.PI / 180;
const nap = (ms) => new Promise((r) => setTimeout(r, ms)); // physicsTick is silent while riding, so no c.tick() here

export async function ensureBoat(c) {
  if (c.inv.has(BOAT)) return true;
  const plank = c.inv.items.find((i) => /_planks$/.test(i.name) && !/crimson|warped/.test(i.name) && i.count >= 5);
  const log = c.inv.items.find((i) => /_(log|wood)$/.test(i.name) && !/crimson|warped/.test(i.name) && i.count >= 2);
  const wood = plank?.name.replace("_planks", "") ?? log?.name.replace(/^stripped_/, "").replace(/_(log|wood)$/, "");
  if (!wood) return false;
  if (!plank && !(await c.act.craft(`${wood}_planks`, 8))) return false;
  const name = wood === "bamboo" ? "bamboo_raft" : `${wood}_boat`;
  if (!c.bot.registry.itemsByName[name]) return false;
  return c.act.craft(name, 1);
}

const isBoat = (e) => /boat|raft/.test(e?.name ?? "");

/** Water surface cell near the feet where a boat fits, or null. */
export function launchSpot(c, r = 4) {
  const C = c.cells.refresh();
  const f = c.nav.feet();
  let best = null;
  for (let dx = -r; dx <= r; dx++) for (let dz = -r; dz <= r; dz++) for (let dy = -2; dy <= 1; dy++) {
    const x = f.x + dx, y = f.y + dy, z = f.z + dz;
    if (!open(C, x, y, z)) continue;
    const d = Math.hypot(dx, dy, dz);
    if (d >= 1.5 && d <= 4 && (!best || d < best.d)) best = { x, y, z, d };
  }
  return best;
}
const surface = (C, x, y, z) => !!(C.at(x, y, z) & F.WATER) && !!(C.at(x, y + 1, z) & F.PASS) && !(C.at(x, y + 1, z) & F.WATER);
const open = (C, x, y, z) => surface(C, x, y, z) && surface(C, x + 1, y, z) && surface(C, x - 1, y, z) && surface(C, x, y, z + 1) && surface(C, x, y, z - 1);

/** A* over the water surface with room for the hull. Ends at the loaded water nearest to the goal. */
export function waterRoute(c, from, goal, maxNodes = 12000) {
  const C = c.cells.refresh();
  const y = from.y;
  const memo = new Map();
  const free = (x, z) => { const k = x * 1e7 + z; let v = memo.get(k); if (v === undefined) memo.set(k, (v = open(C, x, y, z))); return v; };
  const nodes = [{ x: from.x, z: from.z, g: 0, h: goal.h(from.x, y, from.z), p: -1, done: false }];
  const at = new Map([[from.x * 1e7 + from.z, 0]]);
  const buckets = new Map(); // integer priority queue: costs are small
  let lo = 0, size = 0;
  const push = (pri, i) => { const b = Math.max(0, Math.round(pri)); if (!buckets.has(b)) buckets.set(b, []); buckets.get(b).push(i); if (b < lo) lo = b; size++; };
  push(nodes[0].h, 0);
  let best = 0, n = 0;
  while (size && n < maxNodes) {
    while (!buckets.get(lo)?.length) { buckets.delete(lo); lo++; }
    const i = buckets.get(lo).pop();
    size--;
    const q = nodes[i];
    if (q.done) continue;
    q.done = true;
    n++;
    if (q.h < nodes[best].h) best = i;
    if (goal.done(q.x, y, q.z)) { best = i; break; }
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) {
      if (!a && !b) continue;
      const x = q.x + a * 2, z = q.z + b * 2;
      if (!free(x, z) || !free(q.x + a, q.z + b)) continue;
      const g = q.g + Math.hypot(a, b) * 5;
      const k = x * 1e7 + z;
      const j = at.get(k);
      if (j !== undefined) { if (nodes[j].done || nodes[j].g <= g) continue; nodes[j].g = g; nodes[j].p = i; push(g + nodes[j].h * 1.4, j); continue; }
      nodes.push({ x, z, g, h: goal.h(x, y, z), p: i, done: false });
      at.set(k, nodes.length - 1);
      push(g + nodes.at(-1).h * 1.4, nodes.length - 1);
    }
  }
  const path = [];
  for (let i = best; i >= 0; i = nodes[i].p) path.push({ x: nodes[i].x + 0.5, z: nodes[i].z + 0.5 });
  return { path: path.reverse(), gain: nodes[0].h - nodes[best].h };
}

async function launch(c, cell) {
  const { bot } = c;
  if (!(await c.act.hold(c.inv.find(BOAT)))) return null;
  const old = new Set(Object.keys(bot.entities));
  for (let k = 0; k < 3; k++) {
    await bot.lookAt(new Vec3(cell.x + 0.5, cell.y + 0.9, cell.z + 0.5), true);
    await c.tick(3);
    bot.activateItem();
    for (let t = 0; t < 12; t++) {
      await c.tick();
      const e = Object.values(bot.entities).find((q) => isBoat(q) && !old.has(String(q.id)));
      if (e) return e;
    }
  }
  return null;
}

/** Whole trip. Returns blocks sailed, 0 when there was no boat, no water or no way. */
export async function boatTrip(c, goal, { until = null } = {}) {
  const { bot, survive } = c;
  const spot = launchSpot(c);
  if (!spot || !c.inv.has(BOAT)) return 0;
  if (waterRoute(c, spot, goal).gain < 90) return 0;
  const boat = await launch(c, spot);
  if (!boat) return 0;
  const was = survive.enabled;
  survive.enabled = false;
  let sailed = 0;
  // the library misses the packet that says "nobody sits here any more" and holds on to the seat for another two seconds
  const seats = (q) => { if (q.entityId === boat.id && !q.passengers.includes(bot.entity.id) && bot.vehicle?.id === boat.id) bot.vehicle = null; };
  bot._client.on("set_passengers", seats);
  try {
    for (let k = 0; k < 5 && !bot.vehicle; k++) {
      await bot.lookAt(boat.position.offset(0, 0.3, 0), true);
      bot.mount(boat);
      for (let t = 0; t < 10 && !bot.vehicle; t++) await nap(50);
    }
    if (!bot.vehicle) return 0;
    const r = await sail(c, goal, until);
    sailed = r.dist;
    c.journal.log("boat", { what: r.why, blocks: Math.round(r.dist), sec: r.sec });
  } finally {
    try { await leave(c, boat); } finally { bot._client.removeListener("set_passengers", seats); survive.enabled = was; }
  }
  return sailed;
}

async function sail(c, goal, until) {
  const { bot } = c;
  const boat = bot.vehicle;
  const pos = boat.position.clone(), from = pos.clone();
  const C0 = c.cells.refresh();
  let wy = Math.floor(pos.y);
  for (const dy of [0, -1, 1]) if (surface(C0, Math.floor(pos.x), Math.floor(pos.y) + dy, Math.floor(pos.z))) { wy = Math.floor(pos.y) + dy; break; }
  const level = wy + 0.8889 - 0.3656; // where buoyancy balances the weight
  let yaw = null, vx = 0, vz = 0, turn = 0, path = [], k = 0, planned = -1e9, still = 0, why = "end";
  const t0 = performance.now();
  let next = t0;
  const hp = bot.health;
  for (let tick = 0; tick < 20000 && bot.vehicle; tick++) {
    next += 50;
    await nap(Math.max(0, next - performance.now()));
    if (c.dead) throw new Dead();
    if (c.gone) throw new Error(c.gone);
    if (until && tick % 20 === 0 && until()) { why = "until"; break; }
    if (bot.health < hp - 1) { why = "hurt"; break; } // sitting in a boat nobody can fight
    if (path.length - k < 14 && tick - planned > 25) {
      const r = waterRoute(c, { x: Math.floor(pos.x), y: wy, z: Math.floor(pos.z) }, goal);
      planned = tick;
      path = r.path;
      k = Math.min(1, path.length - 1);
      if (r.gain < 12) { why = "shore"; break; }
    }
    while (k < path.length - 1 && Math.hypot(path[k].x - pos.x, path[k].z - pos.z) < 2.4) k++;
    const w = path[Math.min(k + 1, path.length - 1)];
    const want = Math.atan2(-(w.x - pos.x), w.z - pos.z);
    yaw ??= want;
    let d = want - yaw;
    d = Math.atan2(Math.sin(d), Math.cos(d));
    turn *= 0.9;
    const right = d > 2 * DEG, left = d < -2 * DEG;
    if (right) turn += DEG;
    if (left) turn -= DEG;
    if (Math.abs(turn) > Math.abs(d)) turn = d;
    yaw += turn;
    const up = Math.abs(d) < 0.8;
    const f = up ? 0.04 : right || left ? 0.005 : 0;
    vx = vx * 0.9 + Math.sin(-yaw) * f;
    vz = vz * 0.9 + Math.cos(yaw) * f;
    const C = c.cells.refresh();
    if (hits(C, pos.x + vx, wy, pos.z)) vx = 0;
    if (hits(C, pos.x + vx, wy, pos.z + vz)) vz = 0;
    if (Math.hypot(vx, vz) < 0.02) { if (++still === 30) planned = -1e9; if (still > 70) { why = "stuck"; break; } } else still = 0;
    pos.x += vx;
    pos.z += vz;
    pos.y += Math.max(-0.05, Math.min(0.05, level - pos.y));
    const deg = yaw / DEG;
    bot._client.write("look", { yaw: deg, pitch: 0, onGround: false, flags: { onGround: false } });
    bot._client.write("steer_vehicle", { sideways: left ? 1 : right ? -1 : 0, forward: up ? 1 : 0, jump: 0 });
    bot._client.write("steer_boat", { leftPaddle: up || right, rightPaddle: up || left });
    bot._client.write("vehicle_move", { x: pos.x, y: pos.y, z: pos.z, yaw: deg, pitch: 0 });
    boat.position.set(pos.x, pos.y, pos.z);
    bot.entity.position.set(pos.x, pos.y + 0.2, pos.z);
  }
  return { dist: Math.hypot(pos.x - from.x, pos.z - from.z), why, sec: Math.round((performance.now() - t0) / 1000) };
}
function hits(C, x, wy, z) {
  for (const a of [-0.69, 0, 0.69]) for (const b of [-0.69, 0, 0.69]) {
    const i = Math.floor(x + a), j = Math.floor(z + b);
    if (!(C.at(i, wy, j) & (F.WATER | F.PASS)) || !(C.at(i, wy + 1, j) & F.PASS)) return true;
  }
  return false;
}

async function leave(c, boat) {
  const { bot } = c;
  // the guard sleeps while the boat is taken in: at the first blow the boat is forgotten and the guard woken
  let hp = bot.health;
  const bitten = () => { if (bot.health < hp - 0.5) return true; hp = bot.health; return false; };
  // the server does not always let him out at once (the chunk under the boat may still be asleep): two bots gave up after two seconds and were eaten in the seat
  let k = 0;
  for (; k < 400 && bot.vehicle && !c.dead; k++) {
    bot._client.write("entity_action", { entityId: bot.entity.id, actionId: 0, jumpBoost: 0 });
    bot._client.write("steer_vehicle", { sideways: 0, forward: 0, jump: 2 });
    for (let t = 0; t < 8 && bot.vehicle; t++) await nap(50);
    bot._client.write("entity_action", { entityId: bot.entity.id, actionId: 1, jumpBoost: 0 });
    if (k >= 4 && k % 2 === 0 && bot.vehicle) bot.attack(boat); // a broken boat holds nobody
  }
  if (c.dead) throw new Dead();
  // drowned and zombies wait at the shore: the boat can stay where it is, there is wood for another one
  const foes = Object.values(bot.entities).filter((e) => e.isValid && /^(drowned|zombie|husk|zombie_villager|skeleton|stray|creeper|spider)$/.test(e.name ?? "") && e.position.distanceTo(bot.entity.position) < 12).length;
  c.journal.log("boat", { what: "left", seated: !!bot.vehicle, tries: k, foes, hp: +bot.health.toFixed(1), pos: c.where() });
  if (foes || bot.vehicle || bitten()) return;
  await nap(300);
  // break it and take the item: the next bay needs it again
  const w = c.inv.weapon();
  if (w) await c.act.hold(w);
  for (let k = 0; k < 8 && bot.entities[boat.id] && !bitten(); k++) {
    await bot.lookAt(boat.position.offset(0, 0.3, 0), true);
    bot.attack(boat);
    await c.tick(13);
  }
  for (let t = 0; t < 60 && !c.inv.has(BOAT) && !bitten(); t++) {
    const d = Object.values(bot.entities).find((q) => q.name === "item" && BOAT.test(c.act.dropName(q)) && q.position.distanceTo(bot.entity.position) < 10);
    if (d) { await bot.lookAt(d.position, true); bot.setControlState("forward", true); bot.setControlState("jump", !!bot.entity.isInWater); }
    await c.tick();
  }
  c.nav.halt();
}
