// Лодка: спустить на воду, сесть, проплыть к цели, выйти и забрать лодку с собой.
// Клиент сам ведёт лодку, как настоящий: та же тяга 0.04, то же трение 0.9, предел 8 м/с.
import { Vec3 } from "vec3";
import { count, item } from "./body.js";
import { F, Grid } from "./nav/blocks.js";
import { startCell, stopMoving, tick } from "./nav/walk.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const BOAT = /_(boat|raft)$/;

/** Лодка в кармане или сделать её из брёвен и верстака. */
export async function ensureBoat(ctx) {
  const { bot, travel, log } = ctx;
  if (item(bot, BOAT)) return true;
  const reg = bot.registry;
  const { hands } = travel.walker;
  const logs = bot.inventory.items().find((i) => /_(log|stem)$/.test(i.name) && !/crimson|warped/.test(i.name));
  let wood = bot.inventory.items().find((i) => /_planks$/.test(i.name) && i.count >= 5 && !/crimson|warped/.test(i.name))?.name.replace("_planks", "");
  if (!wood) {
    if (!logs || logs.count < 2) return false;
    wood = logs.name.replace(/^stripped_/, "").replace(/_log$/, "");
    const r = bot.recipesFor(reg.itemsByName[`${wood}_planks`]?.id, null, 1, null)[0];
    if (!r) return false;
    await bot.craft(r, 2, null).catch(() => {});
  }
  const boat = reg.itemsByName[wood === "bamboo" ? "bamboo_raft" : `${wood}_boat`];
  if (!boat) return false;
  // верстак рядом: поставить свой и потом забрать
  const c = startCell(bot);
  const g = new Grid(bot);
  let at = null;
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]]) {
    if (g.f(c.x + dx, c.y, c.z + dz) & F.REPL && !(g.f(c.x + dx, c.y, c.z + dz) & F.WATER) && g.f(c.x + dx, c.y - 1, c.z + dz) & F.STAND) {
      at = { x: c.x + dx, y: c.y, z: c.z + dz };
      break;
    }
  }
  const table = item(bot, "crafting_table");
  if (!at || !table) return false;
  stopMoving(bot);
  if (!(await hands.place(at.x, at.y, at.z, table))) return false;
  const block = bot.blockAt(new Vec3(at.x, at.y, at.z));
  const r = bot.recipesFor(boat.id, null, 1, block)[0];
  let ok = false;
  if (r) {
    try {
      await bot.craft(r, 1, block);
      ok = true;
    } catch (err) {
      log(`[boat] крафт: ${err.message}`);
    }
  }
  await hands.dig(at.x, at.y, at.z);
  await tick(bot, 14);
  return ok && !!item(bot, BOAT);
}

// Путь по поверхности воды: клетки, где вокруг лодки свободно.
export function waterRoute(bot, from, goal, { maxNodes = 40000 } = {}) {
  const g = new Grid(bot);
  const y = from.y;
  const open = new Map();
  const memo = new Map();
  const wet = (x, z) => !!(g.f(x, y, z) & F.WATER) && !!(g.f(x, y + 1, z) & F.PASS) && !(g.f(x, y + 1, z) & F.WATER);
  const free = (x, z) => {
    const k = x * 65536 + z;
    let v = memo.get(k);
    if (v === undefined) {
      v = wet(x, z) && wet(x + 1, z) && wet(x - 1, z) && wet(x, z + 1) && wet(x, z - 1);
      memo.set(k, v);
    }
    return v;
  };
  const key = (x, z) => `${x},${z}`;
  const nodes = [{ x: from.x, z: from.z, g: 0, h: goal.h(from.x, y, from.z), p: -1 }];
  open.set(key(from.x, from.z), 0);
  const heap = [[nodes[0].h, 0]];
  const done = new Set();
  let best = 0;
  const pop = () => {
    let b = 0;
    for (let i = 1; i < heap.length; i += 1) if (heap[i][0] < heap[b][0]) b = i;
    return heap.splice(b, 1)[0][1];
  };
  let n = 0;
  while (heap.length && n < maxNodes) {
    if (heap.length > 1500) heap.sort((a, b) => a[0] - b[0]).splice(900);
    const i = pop();
    if (done.has(i)) continue;
    done.add(i);
    n += 1;
    const c = nodes[i];
    if (c.h < nodes[best].h) best = i;
    if (goal.done(c.x, y, c.z)) break;
    for (const [dx, dz] of [[2, 0], [-2, 0], [0, 2], [0, -2], [2, 2], [2, -2], [-2, 2], [-2, -2]]) {
      const x = c.x + dx;
      const z = c.z + dz;
      if (!free(x, z) || !free(c.x + dx / 2, c.z + dz / 2)) continue;
      const cost = c.g + Math.hypot(dx, dz) * 2.5;
      const k = key(x, z);
      const j = open.get(k);
      if (j !== undefined && nodes[j].g <= cost) continue;
      const m = { x, z, g: cost, h: goal.h(x, y, z), p: i };
      nodes.push(m);
      open.set(k, nodes.length - 1);
      heap.push([cost + m.h * 1.1, nodes.length - 1]);
    }
  }
  const path = [];
  for (let i = best; i >= 0; i = nodes[i].p) path.push({ x: nodes[i].x + 0.5, z: nodes[i].z + 0.5 });
  return path.reverse();
}

export class Boat {
  constructor(ctx) {
    this.ctx = ctx;
    this.bot = ctx.bot;
  }

  async launch(cell) {
    const { bot } = this;
    const it = item(bot, BOAT);
    if (!it) return null;
    await bot.equip(it, "hand");
    const old = new Set(Object.keys(bot.entities));
    for (let k = 0; k < 3; k += 1) {
      await bot.lookAt(new Vec3(cell.x + 0.5, cell.y + 0.9, cell.z + 0.5), true);
      await tick(bot, 3);
      bot.activateItem();
      for (let t = 0; t < 12; t += 1) {
        await tick(bot);
        const e = Object.values(bot.entities).find((q) => /boat|raft/.test(q.name || "") && !old.has(String(q.id)));
        if (e) return e;
      }
    }
    return null;
  }

  async board(e) {
    const { bot } = this;
    for (let k = 0; k < 4 && !bot.vehicle; k += 1) {
      await bot.lookAt(e.position.offset(0, 0.3, 0), true);
      bot.mount(e);
      for (let t = 0; t < 10 && !bot.vehicle; t += 1) await sleep(50);
    }
    return !!bot.vehicle;
  }

  /** Плыть по пути, пока впереди вода. @returns {{ok, dist}} */
  async sail(goal, { maxMs = 240000, stop = null } = {}) {
    const { bot, ctx } = this;
    const boat = bot.vehicle;
    const pos = boat.position.clone();
    let yaw = null;
    let vx = 0;
    let vz = 0;
    let turn = 0;
    const t0 = Date.now();
    const from = pos.clone();
    let route = [];
    let k = 0;
    let planned = 0;
    let still = 0;
    const y0 = Math.floor(pos.y);
    const g0 = new Grid(bot);
    let wy = y0;
    for (const dy of [0, -1, 1]) if (g0.f(Math.floor(pos.x), y0 + dy, Math.floor(pos.z)) & F.WATER && !(g0.f(Math.floor(pos.x), y0 + dy + 1, Math.floor(pos.z)) & F.WATER)) wy = y0 + dy;
    const level = wy + 0.8889 - 0.3656; // равновесие лодки на воде
    let next = performance.now();
    let why = "end";
    while (Date.now() - t0 < maxMs && bot.vehicle) {
      next += 50;
      const wait = next - performance.now();
      if (wait > 0) await sleep(wait);
      else if (wait < -200) next = performance.now();
      if (stop?.()) {
        why = "stop";
        break;
      }
      const left = route.length - k;
      if (left < 8 && Date.now() - planned > 1500) {
        const c = { x: Math.floor(pos.x), y: wy, z: Math.floor(pos.z) };
        const r = waterRoute(bot, c, goal);
        planned = Date.now();
        route = r;
        k = Math.min(1, r.length - 1);
        if (r.length < 4) {
          why = "shore";
          break;
        }
      }
      while (k < route.length - 1 && Math.hypot(route[k].x - pos.x, route[k].z - pos.z) < 2.2) k += 1;
      const w = route[Math.min(k + 1, route.length - 1)];
      if (k >= route.length - 1 && Math.hypot(w.x - pos.x, w.z - pos.z) < 2.5) {
        why = "arrived";
        break;
      }
      const want = Math.atan2(-(w.x - pos.x), w.z - pos.z); // курс в осях игры
      if (yaw === null) yaw = want;
      let d = want - yaw;
      while (d > Math.PI) d -= 2 * Math.PI;
      while (d < -Math.PI) d += 2 * Math.PI;
      const deg = Math.PI / 180;
      turn *= 0.9;
      const right = d > 2 * deg;
      const leftK = d < -2 * deg;
      if (right) turn += deg;
      if (leftK) turn -= deg;
      if (Math.abs(turn) > Math.abs(d)) turn = d;
      yaw += turn;
      const up = Math.abs(d) < 0.7;
      vx *= 0.9;
      vz *= 0.9;
      const f = up ? 0.04 : right !== leftK ? 0.005 : 0;
      vx += Math.sin(-yaw) * f;
      vz += Math.cos(yaw) * f;
      const g = new Grid(bot);
      const hit = (x, z) => {
        for (const ox of [-0.69, 0, 0.69]) for (const oz of [-0.69, 0, 0.69]) {
          const cx = Math.floor(x + ox);
          const cz = Math.floor(z + oz);
          const a = g.f(cx, wy, cz);
          if (!(a & F.WATER) && !(a & F.PASS)) return true;
          if (!(g.f(cx, wy + 1, cz) & F.PASS)) return true;
        }
        return false;
      };
      if (hit(pos.x + vx, pos.z)) vx = 0;
      if (hit(pos.x + vx, pos.z + vz)) vz = 0;
      if (Math.hypot(vx, vz) < 0.02) {
        still += 1;
        if (still > 60) {
          why = "stuck";
          break;
        }
        if (still === 30) route = [];
      } else still = 0;
      pos.x += vx;
      pos.z += vz;
      pos.y += Math.max(-0.05, Math.min(0.05, level - pos.y));
      const deg2 = (yaw * 180) / Math.PI;
      bot._client.write("look", { yaw: deg2, pitch: 0, onGround: false, flags: { onGround: false } });
      bot._client.write("steer_vehicle", { sideways: leftK ? 1 : right ? -1 : 0, forward: up ? 1 : 0, jump: 0 });
      bot._client.write("steer_boat", { leftPaddle: up || right, rightPaddle: up || leftK });
      bot._client.write("vehicle_move", { x: pos.x, y: pos.y, z: pos.z, yaw: deg2, pitch: 0 });
      boat.position.set(pos.x, pos.y, pos.z);
      bot.entity.position.set(pos.x, pos.y + 0.2, pos.z);
    }
    const dist = Math.hypot(pos.x - from.x, pos.z - from.z);
    ctx.log(`[boat] ${why}: проплыл ${dist.toFixed(0)} м за ${((Date.now() - t0) / 1000).toFixed(0)} с`);
    return { ok: dist > 5, dist, why };
  }

  async leave({ keep = true } = {}) {
    const { bot } = this;
    const e = bot.vehicle;
    for (let k = 0; k < 5 && bot.vehicle; k += 1) {
      bot._client.write("entity_action", { entityId: bot.entity.id, actionId: 0, jumpBoost: 0 });
      bot._client.write("steer_vehicle", { sideways: 0, forward: 0, jump: 2 });
      for (let t = 0; t < 8 && bot.vehicle; t += 1) await sleep(50);
      bot._client.write("entity_action", { entityId: bot.entity.id, actionId: 1, jumpBoost: 0 });
    }
    await tick(bot, 4);
    if (keep && e) {
      for (let k = 0; k < 6 && bot.entities[e.id]; k += 1) {
        await bot.lookAt(e.position.offset(0, 0.3, 0), true);
        bot.attack(e);
        await tick(bot, 13);
      }
      for (let t = 0; t < 30 && !item(bot, BOAT); t += 1) {
        const d = Object.values(bot.entities).find((q) => q.name === "item" && BOAT.test(q.getDroppedItem?.()?.name || ""));
        if (d) {
          bot.lookAt(d.position, true);
          bot.setControlState("forward", true);
          bot.setControlState("jump", !!bot.entity.isInWater);
        }
        await tick(bot, 2);
      }
      stopMoving(bot);
    }
    return !bot.vehicle;
  }
}

export { count };
