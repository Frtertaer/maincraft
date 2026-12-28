/**
 * A closed cell at the blaze spawner.
 *
 * The bot comes from below, inside the brick pillar, and stands one block lower than the platform floor, diagonally from
 * the spawner. The head is level with the floor cells, a lid is above it, and two windows one block high look to the
 * platform from under a ledge. The line from a blaze's eyes to the bot's eyes hits the ledge while the blaze is closer
 * than ~3.6 blocks, and on the 5x5 platform nothing stands farther. A blaze without a clear line neither shoots nor bites,
 * but its legs are seen through the window and an honest sword hit reaches them.
 * Rods fall on the platform floor; the bot takes them from below by pulling out the floor block under each one.
 *
 *            y+1   L  L  .  .      L ledge / lid      S spawner
 *   head     y     #  o  S  .      o window           . platform air
 *   feet     y-1   @  =  =  =      = platform floor   @ bot
 */
import vec3 from "vec3";
import { F } from "../core/cells.js";
import { goal } from "../core/nav.js";
import { Fail } from "../core/errors.js";
import { Fighter } from "./fighter.js";
import { hitPoint, seesMe } from "./rays.js";
import { Hatch, room } from "./hatch.js";
import { faces, hull } from "./tube.js";
import { enoughHearts, starving } from "../stages/supper.js";
const { Vec3 } = vec3;

const V = (x, y, z) => new Vec3(x, y, z);
const SOLID = ["cobblestone", "cobbled_deepslate", "nether_bricks", "stone", "blackstone", "deepslate", "andesite", "diorite", "granite", "tuff", "basalt", "netherrack"]; // netherrack last: fire on it never goes out

/**
 * Four ways to stand around the spawner, best first: solid masonry below, open platform in front of the windows, and the
 * side of the stairs: the shell closes one cell of the entrance and the bot fills the rest (`gate`), so that the platform
 * becomes a pen. Without it the blazes walk away down the stairs, six of them stay near and the spawner goes silent.
 */
export function layouts(c, S) {
  const C = c.cells.refresh();
  const solid = (x, y, z) => (C.at(x, y, z) & F.STAND) !== 0;
  const free = (x, y, z) => (C.at(x, y, z) & F.PASS) !== 0;
  const out = [];
  const entrance = [];
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    if (!free(S.x + dx * 3, S.y, S.z + dz * 3) || !free(S.x + dx * 2, S.y, S.z + dz * 2)) continue;
    for (const s of [0, 1, -1]) { const x = S.x + dx * 2 + dz * s, z = S.z + dz * 2 + dx * s; if (free(x, S.y, z) && solid(x, S.y - 1, z)) entrance.push({ x, z }); }
  }
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    const x = S.x + sx, z = S.z + sz, y = S.y;
    const L = { S, x, y, z, low: y - 3, win: [{ x: S.x, z, dx: -sx, dz: 0 }, { x, z: S.z, dx: 0, dz: -sz }], shut: [{ x: x + sx, z, dx: sx, dz: 0 }, { x, z: z + sz, dx: 0, dz: sz }] };
    let score = 0;
    for (let d = 1; d <= 4; d++) if (solid(x, y - d, z)) score += 3;
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) for (const d of [2, 3]) if (solid(x + dx, y - d, z + dz)) score += 1;
    for (const w of L.win) {
      if (solid(w.x, y - 1, w.z)) score += 2;
      for (let q = 1; q <= 2; q++) for (let s = -1; s <= 1; s++) {
        const cx = w.x + w.dx * q + (w.dz ? s : 0), cz = w.z + w.dz * q + (w.dx ? s : 0);
        if (solid(cx, y - 1, cz) && free(cx, y, cz) && free(cx, y + 1, cz)) score += 1;
      }
    }
    const same = (q) => (p) => p.x === q.x && p.z === q.z;
    L.gate = entrance.filter((q) => !L.shut.some(same(q)));
    if (L.gate.length < entrance.length) score += 6;
    L.score = score;
    out.push(L);
  }
  return out.sort((a, b) => b.score - a.score);
}

/**
 * The farm. `L` is the column the bot works in: the cell, or for a short time the pit in the opposite corner, where the
 * cell's windows do not reach.
 */
const GATE = process.env.GATE === "1";
const GUEST = /^(blaze|piglin|piglin_brute|wither_skeleton|skeleton|magma_cube|hoglin)$/; // who falls into an open hole
const PIT_FIRST = process.env.PIT_FIRST === "1";
const BLIND = process.env.BLIND !== "0";
const STALE = 900; // ticks without a single blow

export class Farm {
  constructor(c, S, { need = () => 0 } = {}) {
    this.c = c;
    // a shell that stands since the last visit is worth more than any view
    const built = (L) => (L.shut.every((q) => this.solid(q.x, L.y, q.z)) && this.solid(L.x, L.y + 1, L.z) ? 60 : 0);
    const all = layouts(c, S).map((L) => ({ ...L, score: L.score + built(L) })).sort((p, q) => q.score - p.score);
    this.cell = this.L = all[0];
    this.far = all.find((q) => q.x !== all[0].x && q.z !== all[0].z);
    this.need = need; // () => rods still missing
    this.f = new Fighter(c);
    this.f.phase = () => this.phase ?? "";
    this.f.plates = () => this.plates();
    this.pokes = 0;
    this.naps = 0;
    this.stats = { trips: 0, shells: 0, ducks: 0, pits: 0, lost: 0 };
  }
  close() { this.f.close(); this.c.nav.halt(); }

  solid(x, y, z) { return (this.c.cells.refresh().at(x, y, z) & (F.PASS | F.REPL | F.LAVA)) === 0; }
  get y() { return Math.floor(this.c.bot.entity.position.y + 0.01); }
  block() { return SOLID.map((n) => this.c.inv.find(n)).find(Boolean) ?? null; }
  /** What a single click can put down right now: only the hotbar counts. A cell stayed open for sixty ticks because the stone was in the bag. */
  ready() {
    const { bot } = this.c, at = (n) => [...Array(9).keys()].map((k) => bot.inventory.slots[bot.QUICK_BAR_START + k]).find((i) => i?.name === n);
    return SOLID.map(at).find(Boolean) ?? at("netherrack") ?? null;
  }

  /** Sword, pickaxe, blocks and food on the hotbar: in a fight there is no time for the inventory. */
  async bar() {
    const { bot, inv } = this.c;
    this.f.lower();
    // looked up anew for every slot: a swap moves the others about
    const want = [() => this.f.weapon(), () => inv.items.filter((i) => /_pickaxe$/.test(i.name)).sort((a, b) => b.maxDurability - a.maxDurability)[0], () => this.block(), () => inv.food({ safe: true }), () => inv.find("netherrack"), () => inv.find(/_door$/), () => inv.find(/_trapdoor$/)];
    const done = new Set();
    for (let i = 0; i < want.length; i++) {
      const it = want[i]();
      if (!it || done.has(it.name)) continue;
      done.add(it.name);
      const dst = bot.QUICK_BAR_START + i;
      const cur = bot.inventory.slots[dst];
      if (it.slot === dst || (cur?.type === it.type && cur.count >= Math.min(12, it.count))) continue;
      await this.c.quietly("bar", () => bot.moveSlotItem(it.slot, dst), 60);
      await this.c.tick();
    }
    if (this.f.weapon() && !this.f.grip(this.f.weapon())) this.c.journal.note(`the weapon is not at hand: ${[...Array(9).keys()].map((k) => bot.inventory.slots[bot.QUICK_BAR_START + k]?.name ?? "-").join(" ")}`);
  }

  // ---- one tick placements -----------------------------------------------------------------------------------------

  /** Click a block into the cell from a given side, without waiting for the answer. `from` points to the support. */
  click(x, y, z, from, item = this.ready()) {
    const c = this.c;
    if (c.ticks - (this.placedAt ?? -9) < 4) return false; // the game itself repeats a held right button every 4 ticks
    this.f.lower();
    if (!this.f.grip(item)) { const b = item ?? this.block() ?? this.c.inv.find("netherrack"); if (b) this.f.fetch(b); return false; }
    const r = V(x + from[0], y + from[1], z + from[2]), face = V(-from[0], -from[1], -from[2]);
    c.bot.lookAt(V(r.x + 0.5 + face.x * 0.5, r.y + 0.5 + face.y * 0.5, r.z + 0.5 + face.z * 0.5), true);
    c.act.clickFace(r, face);
    this.placedAt = c.ticks;
    return true;
  }
  /** Is a mob standing in the cell, so that a block cannot go there? */
  taken(x, y, z) {
    return Object.values(this.c.bot.entities).some((e) => e !== this.c.bot.entity && e.name !== "item" && (e.height ?? 0) > 0.3 && e.position.x + e.width / 2 > x && e.position.x - e.width / 2 < x + 1 && e.position.z + e.width / 2 > z && e.position.z - e.width / 2 < z + 1 && e.position.y < y + 1 && e.position.y + e.height > y);
  }

  async center(tol = 0.1) { return this.c.nav.trip.walker.center(this.L.x, this.L.z, tol, 30); }

  /** Jump and put a block under the feet. */
  async rise() {
    const { bot } = this.c;
    const { x, z } = this.L;
    const y = this.y;
    await this.center();
    // a roof that the bot put over itself on an earlier way out
    if (y + 2 <= this.L.y && this.solid(x, y + 2, z) && !(await this.c.act.dig(V(x, y + 2, z)))) return false;
    for (let k = 0; k < 6; k++) {
      for (let w = 0; w < 120 && (this.taken(x, y + 1, z) || this.taken(x, y + 2, z)); w++) { this.f.step(); await this.c.tick(); }
      this.f.lower();
      const soft = this.c.inv.find("netherrack") ?? this.block(); // a way down through soft rock takes three ticks, not fifteen
      this.f.grip(soft);
      bot.setControlState("jump", true);
      for (let i = 0; i < 12; i++) {
        await this.c.tick();
        if (bot.entity.position.y >= y + 1.0) { this.placedAt = -9; this.click(x, y, z, [0, -1, 0], soft); break; }
      }
      bot.setControlState("jump", false);
      for (let i = 0; i < 14; i++) { await this.c.tick(); if (bot.entity.onGround) break; }
      if (this.solid(x, y, z) && bot.entity.position.y > y + 0.9) return true;
    }
    return false;
  }
  async sink() {
    const { bot, act } = this.c;
    await this.column();
    for (let w = 0; w < 60 && this.f.underFire(); w++) { this.f.step(); await this.c.tick(); }
    const { x, z } = this.L;
    const y = this.y;
    this.f.lower();
    if (this.f.douse()) await this.c.tick();
    await this.center(0.12);
    if (!(await act.dig(V(x, y - 1, z)))) return false;
    for (let i = 0; i < 24; i++) {
      await this.c.tick();
      if (bot.entity.onGround && this.y < y) return true;
      if (i > 6 && bot.entity.onGround) await this.center(0.08);
    }
    return this.y < y;
  }

  // ---- building ----------------------------------------------------------------------------------------------------

  parts() {
    const { x, y, z, win, shut } = this.L;
    const out = [];
    for (const s of [...win, ...shut]) if (!this.solid(s.x, y, s.z)) out.push({ s, y, row: 0 });
    // the head stays below the lid, so over the walls one block is enough: the lid leans on it
    if (!this.solid(x, y + 1, z)) {
      if (![...win, ...shut].some((s) => this.solid(s.x, y + 1, s.z))) out.push({ s: shut.find((q) => !this.taken(q.x, y + 1, q.z)) ?? shut[0], y: y + 1, row: 1 });
      out.push({ s: { x, z }, y: y + 1, row: 2 });
    }
    // the gate goes up before the walls hide it; never waited for
    if (this.gating) {
      const g = this.L.gate.filter((s) => !this.taken(s.x, y, s.z) && !this.taken(s.x, y + 1, s.z));
      if (out[0]?.row === 0) out.unshift(...g.filter((s) => !this.solid(s.x, y, s.z)).map((s) => ({ s, y, row: 0 })));
      else if (out[0]?.row === 1) out.unshift(...g.filter((s) => this.solid(s.x, y, s.z) && !this.solid(s.x, y + 1, s.z)).map((s) => ({ s, y: y + 1, row: 1 })));
    }
    return out;
  }

  /** A mob that got into the masonry and stands on the bot's level with a clear line. */
  intruder() {
    const y = this.c.bot.entity.position.y;
    const g = this.f.grid;
    return this.f.mobs(/^(blaze|wither_skeleton|skeleton|magma_cube|piglin|zombified_piglin)$/, 5).find((e) => Math.abs(e.position.y - y) < 1.4 && (e.name !== "zombified_piglin" || (this.f.angry && this.c.ticks - this.f.angry < 600)) && seesMe(g, this.c.bot, e)) ?? null;
  }
  /** Under the floor there is nowhere to run and no need to: one on one, the axe is faster. */
  async repel() {
    const first = this.intruder();
    if (!first) return false;
    const t0 = this.c.ticks, hp = this.c.bot.health;
    this.c.nav.halt();
    while (this.intruder() && this.c.ticks - t0 < 400) { if (!this.f.douse()) this.f.step(); await this.c.tick(); }
    this.stats.guests = (this.stats.guests ?? 0) + 1;
    this.skipHoles = null;
    this.leaky = true;
    this.c.journal.log("cell", { what: "guest", mob: first.name, phase: this.phase, at: `${(first.position.x - this.L.S.x - 0.5).toFixed(1)}/${(first.position.y - this.L.S.y).toFixed(1)}/${(first.position.z - this.L.S.z - 0.5).toFixed(1)}`, lost: +(hp - this.c.bot.health).toFixed(1), holes: this.holes().join(" ") });
    return true;
  }
  /** Whoever bites in a tunnel is answered before anything else. True when there was somebody. */
  async shake() { const a = await this.column(), b = await this.repel(); return a || b; }
  /** Where the gallery lost its walls: passable cells of the outer ring at the level of the gallery, relative to the spawner. */
  holes() {
    const { S, low } = this.L;
    const out = [];
    for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) for (const y of [low, low + 1, low + 2]) if (!this.solid(S.x + dx, y, S.z + dz)) out.push(`${dx},${y - S.y},${dz}`);
    return out;
  }
  /** Is the way down open for a rod that has lain there for so long? One guest in the gallery is a duel, three were the end of a run with six rods in the bag: a rod lies five minutes, they drift about. */
  clear(age) { const n = this.below(), hp = this.c.bot.health; return n === 0 || (n === 1 ? age > 160 && hp >= 14 : age > 3000 && hp >= 18); }
  /** How many wait in the gallery: the way down through the floor would be under their bites. */
  below() {
    const { S, low } = this.L;
    return this.f.mobs(GUEST, 6).filter((e) => Math.max(Math.abs(e.position.x - S.x - 0.5), Math.abs(e.position.z - S.z - 0.5)) < 2.2 && e.position.y > low - 0.6 && e.position.y < low + 1.9).length;
  }
  /** Blazes that are close enough to the current column to lean over it the moment the floor opens. */
  zone(r = 3.6) {
    const { x, y, z } = this.L;
    return this.f.mobs(/^blaze$/, 9).filter((e) => Math.hypot(e.position.x - x - 0.5, e.position.z - z - 0.5) < r && e.position.y > y - 1.2 && e.position.y < y + 4);
  }
  /** A blaze that sank into the bot's own column takes five points every second: digging down under it is death, the axe is not. */
  async column() {
    const c = this.c, me = () => c.bot.entity.position;
    const mad = () => this.f.angry && c.ticks - this.f.angry < 600;
    const inside = () => this.f.mobs(/./, 3).find((e) => (GUEST.test(e.name) || (e.name === "zombified_piglin" && mad())) && Math.abs(e.position.x - me().x) < 0.85 && Math.abs(e.position.z - me().z) < 0.85 && e.position.y > me().y - 1 && e.position.y < me().y + (this.ports().some((q) => q.lid) ? 1.95 : 2.3)); // on a shut hatch it only sits
    if (!inside() || c.ticks < (this.notHere ?? 0)) return false;
    const hp = c.bot.health, t0 = c.ticks, who = inside().name;
    c.bot.setControlState("jump", false);
    let idle = 0;
    while (inside() && c.ticks - t0 < 200) {
      const did = this.f.step({ guest: inside() });
      idle = did === "idle" ? idle + 1 : 0;
      if (idle > 12) { this.notHere = c.ticks + 100; return false; } // it leans on the other side of a door
      await c.tick();
    }
    c.journal.log("cell", { what: "column", mob: who, ticks: c.ticks - t0, lost: +(hp - c.bot.health).toFixed(1), hp: +c.bot.health.toFixed(1) });
    return true;
  }
  /** Is the bot already in the gallery? */
  under() {
    const { S, low } = this.L;
    const f = this.c.nav.feet();
    return Math.abs(f.x - S.x) <= 1 && Math.abs(f.z - S.z) <= 1 && f.y >= low && f.y <= low + 2;
  }

  /** Close every way from the inner 3x3 of the gallery to the outside: the bot's own entrance first of all. */
  async seal() {
    const { S, low } = this.L;
    const C = this.c.cells;
    const inner = (x, z) => Math.abs(x - S.x) <= 1 && Math.abs(z - S.z) <= 1;
    const open = (x, y, z) => (C.at(x, y, z) & (F.PASS | F.LOW | F.REPL)) !== 0;
    let closed = 0;
    for (let round = 0; round < 12; round++) {
      C.refresh();
      let hole = null;
      for (let dx = -1; dx <= 1 && !hole; dx++) for (let dz = -1; dz <= 1 && !hole; dz++) for (const y of [low, low + 1]) {
        const x = S.x + dx, z = S.z + dz;
        if (hole || !open(x, y, z)) continue;
        for (const [ax, ay, az] of [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, -1, 0]]) {
          const h = V(x + ax, y + ay, z + az);
          if ((ay === 0 && inner(h.x, h.z)) || (ay < 0 && y !== low) || !open(h.x, h.y, h.z) || this.skipHoles?.has(`${h}`)) continue;
          hole = { h, x, z };
          break;
        }
      }
      if (!hole) { // the floor of the platform over the gallery: a window without it cannot be shut
        for (let dx = -1; dx <= 1 && !hole; dx++) for (let dz = -1; dz <= 1 && !hole; dz++) {
          const h = V(S.x + dx, low + 2, S.z + dz);
          if ((dx || dz) && (h.x !== this.L.x || h.z !== this.L.z) && open(h.x, h.y, h.z) && !this.skipHoles?.has(`${h}`)) hole = { h, x: h.x, z: h.z };
        }
      }
      if (!hole) return closed;
      const there = await this.walk(hole.x, hole.z, { timeout: 200, soft: true });
      if (there && (await this.c.act.place(hole.h))) closed++;
      else (this.skipHoles ??= new Set()).add(`${hole.h}`);
    }
    return closed;
  }

  /** The bot's own blocks left in a column of the gallery, after a way down that was cut short: out with them. */
  async clear(x, z) {
    const { S, low } = this.L;
    const full = () => [low + 1, low].filter((y) => this.solid(x, y, z));
    const f = this.c.nav.feet();
    if (!full().length || (f.x === x && f.z === z) || Math.abs(x - S.x) > 1 || Math.abs(z - S.z) > 1) return;
    if (Math.abs(f.x - x) + Math.abs(f.z - z) !== 1) {
      const side = [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([dx, dz]) => ({ x: x + dx, z: z + dz })).filter((q) => Math.abs(q.x - S.x) <= 1 && Math.abs(q.z - S.z) <= 1 && !this.solid(q.x, low, q.z) && !this.solid(q.x, low + 1, q.z));
      if (side.length) await this.c.nav.go(goal.any(side.map((q) => goal.at(V(q.x, low, q.z)))), { timeout: 200, plan: { minY: low, maxY: low }, soft: true });
    }
    for (const y of full()) await this.c.act.dig(V(x, y, z));
  }

  /** Walk in the gallery, fighting whoever is met. */
  async walk(x, z, { timeout = 400, soft = false } = {}) {
    const { low } = this.L;
    await this.clear(x, z);
    for (let k = 0; k < 6; k++) {
      await this.repel();
      const ok = await this.c.nav.go(goal.at(V(x, low, z)), { timeout, plan: { minY: low, maxY: low }, soft: true, until: () => !!this.intruder() });
      const f = this.c.nav.feet();
      if (f.x === x && f.z === z) return true;
      if (!ok && !this.intruder()) break;
    }
    if (soft) return false;
    throw new Fail("cell_walk");
  }

  /**
   * A blaze that has lost sight of the bot keeps its charge for three seconds and shoots at the first glimpse. Under the
   * floor the bot waits until the glow is gone: after that every one of them starts its three second windup anew.
   */
  async calm() {
    for (let w = 0; w < 110; w++) {
      if (await this.repel()) continue;
      if (!this.f.mobs(/^blaze$/, 12).some((e) => Number(e.metadata?.[16] ?? 0) & 1)) return;
      await this.c.tick();
    }
  }

  /** What the shell lacks, open windows aside. */
  missing() {
    const { x, y, z, win, shut } = this.L;
    const out = shut.filter((s) => !this.solid(s.x, y, s.z)).map((s) => [s.x, y, s.z]);
    if (!this.solid(x, y + 1, z)) out.push([x, y + 1, z]);
    return out;
  }

  /**
   * The four walls from under the floor, unseen. Each is put from its own column: the floor block out, the wall clicked
   * against its neighbour right over the hole, and nobody has had more than three ticks to look down. The cell itself is
   * filled with netherrack for that time: the outer walls lean on it, and it hides the bot until the last moment.
   * Building in the open took three hundred ticks and thirty hearts' halves. True when all four stand.
   */
  async blind() {
    const c = this.c, { act } = c, { S, x, y, z, low, win, shut } = this.L;
    const t0 = c.ticks, hp = c.bot.health;
    this.phase = "blind";
    const lean = (p) => [[1, 0], [-1, 0], [0, 1], [0, -1]].find(([dx, dz]) => {
      const q = { x: p.x + dx, z: p.z + dz };
      return this.solid(q.x, y, q.z) && ((q.x === S.x && q.z === S.z) || (q.x === x && q.z === z) || win.some((w) => w.x === q.x && w.z === q.z));
    });
    const inner = (p) => Math.abs(p.x - S.x) <= 1 && Math.abs(p.z - S.z) <= 1;
    const above = (p) => this.f.mobs(/./, 9).some((e) => e.name !== "item" && Math.abs(e.position.x - p.x - 0.5) < 1.1 && Math.abs(e.position.z - p.z - 0.5) < 1.1 && e.position.y > y - 0.9 && e.position.y < y + 2.2);
    const niche = async (p) => {
      if (!(await this.walk(x, z, { soft: true }))) return false;
      for (const q of [low + 1, low]) if (this.solid(p.x, q, p.z) && !(await act.dig(V(p.x, q, p.z)))) return false;
      if (!this.solid(p.x, low - 1, p.z) && !(await act.place(V(p.x, low - 1, p.z)))) return false;
      // the far side from here, the two beside it from inside: behind them may be open air
      const wall = async () => { for (const [dx, dz] of [[p.x - x, p.z - z], [p.z - z, p.x - x], [z - p.z, x - p.x]]) for (const q of [low, low + 1]) if (!this.solid(p.x + dx, q, p.z + dz)) await act.place(V(p.x + dx, q, p.z + dz), { tries: 2 }); };
      await wall();
      await c.nav.go(goal.at(V(p.x, low, p.z)), { timeout: 160, plan: { minY: low, maxY: low }, soft: true });
      const f = c.nav.feet();
      if (f.x === p.x && f.z === p.z) await wall();
      return f.x === p.x && f.z === p.z;
    };
    let bad = 0;
    for (const p of [...win, { x, z, own: true }, ...shut]) {
      if (this.solid(p.x, y, p.z)) continue;
      const from = lean(p);
      if (!from) { bad++; continue; }
      const deep = !inner(p);
      if (!(deep ? await niche(p) : await this.walk(p.x, p.z, { soft: true }))) { bad++; c.journal.log("cell", { what: "blind.way", at: `${p.x - S.x},${p.z - S.z}`, me: `${c.nav.feet()}` }); continue; }
      await this.bar();
      await c.nav.center();
      for (let k = 0; k < 3 && !this.solid(p.x, y, p.z); k++) {
        await this.calm();
        for (let w = 0; w < 300 && above(p); w++) { await this.repel(); await c.tick(); }
        if (this.solid(p.x, y - 1, p.z) && !(await act.dig(V(p.x, y - 1, p.z)))) break;
        const item = p.own ? (c.inv.find("netherrack") ?? undefined) : undefined;
        for (let t = 0; t < 24 && !this.solid(p.x, y, p.z); t++) {
          if (t === 0) this.placedAt = -9;
          if (this.taken(p.x, y, p.z)) this.f.step(); else this.click(p.x, y, p.z, [from[0], 0, from[1]], item);
          await c.tick();
        }
        if (!this.solid(p.x, y, p.z)) await act.place(V(p.x, y - 1, p.z)); // somebody is in the way: shut the hole and try again
      }
      if (!this.solid(p.x, y, p.z)) bad++;
      if (!p.own && !this.solid(p.x, y - 1, p.z)) await act.place(V(p.x, y - 1, p.z));
      if (deep) {
        await this.walk(x, z, { soft: true });
        for (const q of [low, low + 1]) if (!this.solid(p.x, q, p.z)) await act.place(V(p.x, q, p.z));
      }
    }
    await this.walk(x, z, { soft: true });
    // one of them is missing: the rest goes the old way, and that needs the cell open
    if (bad && this.solid(x, y, z) && c.cells.name(x, y, z) === "netherrack") { await this.calm(); if (this.solid(x, y - 1, z)) await act.dig(V(x, y - 1, z)); if (this.y < y - 2) await this.rise(); await act.dig(V(x, y, z)); }
    c.journal.log("cell", { what: "blind", bad, ticks: c.ticks - t0, lost: +(hp - c.bot.health).toFixed(1), hp: +c.bot.health.toFixed(1), walls: [...win, ...shut].map((q) => +this.solid(q.x, y, q.z)).join("") });
    return !bad;
  }

  /** Raise the shell from below. Every tick either strikes, shields or puts the next block. */
  async build({ limit = 1200 } = {}) {
    const c = this.c;
    const { bot } = c;
    const { S, x, y, z, win } = this.L;
    this.phase = "build";
    this.stats.shells++;
    c.journal.log("cell", { what: "build", zone: this.zone().length, near: this.f.mobs(/^blaze$/, 14).length, hp: +bot.health.toFixed(1) });
    if (BLIND && this.y <= this.L.low) { await this.blind(); this.phase = "build"; }
    await this.bar();
    await this.center(0.08);
    if (!this.solid(x, y - 1, z) && this.y < y - 2) { /* the lid is already open */ } else if (this.y < y - 2 && !(await c.act.dig(V(x, y - 1, z)))) throw new Fail("cell_floor");
    if (this.y < y - 2 && !(await this.rise())) throw new Fail("cell_rise");
    let t0 = c.ticks;
    // a wall in the entrance keeps the walkers out, but it takes ten seconds in full view of the blazes: only when they are away
    this.gating = GATE && !this.f.mobs(/^blaze$/, 12).length;
    let jumping = 0, risen = this.y >= y - 1;
    while (c.ticks - t0 < limit) {
      if (await this.column()) continue;
      if (bot.health < 12.5) return false; // burning goes on for five more hearts on the way down
      if (c.ticks - t0 > 500 || bot.health < 12) this.gating = false;
      if (this.f.douse()) { await c.tick(); continue; }
      const parts = this.parts();
      const high = this.y >= y - 1 || jumping;
      if (!parts.length && this.y >= y - 1) { c.journal.log("cell", { what: "shell", at: `${x - S.x},${z - S.z}`, gate: this.L.gate.map((q) => +this.solid(q.x, y, q.z) + +this.solid(q.x, y + 1, q.z)).join(""), ticks: c.ticks - t0, hurt: +this.f.stats.hurt.toFixed(1), hits: this.f.stats.hits }); return true; }
      const walls = parts.filter((p) => p.row === 0);
      const near = this.f.mobs(/^(blaze|wither_skeleton|skeleton|magma_cube)$/, 6).filter((e) => Math.hypot(e.position.x - x - 0.5, e.position.z - z - 0.5) < 1.9 && e.position.y > y - 1.5 && e.position.y < y + 2.2);
      // somebody leans over the hole: he gets the sword before anything else
      const blocked = this.gating && walls.length && bot.health > 13 && this.L.gate.some((s) => this.taken(s.x, y, s.z));
      const t = near.length || blocked ? this.f.target() : null;
      if (!risen && !this.gating) {
        // from under the floor, where nobody sees the bot: the windows lean on the spawner, the other two walls go up in short
        // jumps. A blaze needs a second of clear view to shoot, a jump gives it a quarter of that
        if (t) { bot.setControlState("jump", false); this.f.step(); await c.tick(); continue; }
        const w = win.find((s) => !this.solid(s.x, y, s.z) && !this.taken(s.x, y, s.z));
        if (w && bot.entity.onGround) { bot.setControlState("jump", false); this.click(w.x, y, w.z, [S.x - w.x, 0, S.z - w.z]); await c.tick(); continue; }
        const s = this.L.shut.find((q) => !this.solid(q.x, y, q.z) && !this.taken(q.x, y, q.z));
        if (s) {
          bot.setControlState("jump", bot.entity.onGround);
          if (bot.entity.position.y - (y - 2) > 0.6) this.click(s.x, y, s.z, [0, -1, 0]);
          await c.tick();
          continue;
        }
        bot.setControlState("jump", false);
        if ([...win, ...this.L.shut].some((q) => !this.solid(q.x, y, q.z)) || !bot.entity.onGround) { this.f.step(); await c.tick(); continue; }
        // the walls stand, the lid is still to come, and over it the near ones reach the bot: let them drift away first
        const lean = this.f.mobs(/^blaze$/, 8).filter((e) => Math.hypot(e.position.x - x - 0.5, e.position.z - z - 0.5) < 2.7 && e.position.y > y - 1 && e.position.y < y + 3).length;
        // one or two are a risk worth ten seconds, a crowd is death: four of them had twenty hearts' halves out of the open lid in three seconds.
        // Down here nobody sees the bot, and it has time
        if (lean && (this.lidWait = (this.lidWait ?? 0) + 1) < [0, 260, 600][lean] || (lean > 2 && this.lidWait < 1600)) { t0++; this.f.step(); await c.tick(); continue; }
        if (lean > 2 && this.crowd().length && (c.lidPits = (c.lidPits ?? 0) + 1) <= 5) {
          c.journal.log("cell", { what: "lid", lean, waited: this.lidWait });
          this.lidWait = 0;
          await this.pit({ limit: 500 }); // they will not go: from the corner behind the cage the sword thins them out
          return false;
        }
        this.lidWait = 0;
        // still under the plug: up only when nobody is loaded and no walker stands by, the rest takes a second and a half
        if (this.solid(x, y, z)) {
          await this.calm();
          // two wither skeletons stood over the plug for half a minute, then it was opened all the same: they fell in, three blows and the end
          for (let w = 0; w < 2400 && this.walkers(2.6).length; w++) await c.tick();
          if (this.walkers(2.6).length) { c.journal.log("cell", { what: "guarded", mobs: this.walkers(2.6).map((e) => e.name).join(" ") }); return false; }
        }
        if (!(await this.rise())) throw new Fail("cell_rise");
        risen = true;
        continue;
      }
      if (t || this.f.underFire()) { bot.setControlState("jump", false); jumping = 0; this.f.step(); await c.tick(); continue; }
      if (!high) {
        // eyes just under the floor: the two window cells lean on the spawner, its sides are visible from here
        const w = win.find((s) => !this.solid(s.x, y, s.z) && !this.taken(s.x, y, s.z));
        if (w) { this.click(w.x, y, w.z, [S.x - w.x, 0, S.z - w.z]); await c.tick(); continue; }
        if (near.length) { this.f.step(); await c.tick(); continue; }
        if (!(await this.rise())) throw new Fail("cell_rise");
        continue;
      }
      if (this.gating && this.y >= y - 1 && this.L.gate.some((s) => (!this.solid(s.x, y, s.z) || (!walls.length && !this.solid(s.x, y + 1, s.z))) && (this.taken(s.x, y, s.z) || this.taken(s.x, y + 1, s.z)))) {
        // somebody stands in the entrance: the walls wait, or it will never be closed
        this.f.step();
        await c.tick();
        continue;
      }
      if (walls.length) {
        const w = walls.find((p) => !this.taken(p.s.x, y, p.s.z));
        if (w) this.click(w.s.x, y, w.s.z, [0, -1, 0]); else this.f.step();
        await c.tick();
        continue;
      }
      const upper = parts.filter((p) => p.row === 1);
      const lid = parts.find((p) => p.row === 2);
      if (upper.length) {
        const h = bot.entity.position.y - (y - 1);
        bot.setControlState("jump", bot.entity.onGround);
        jumping = 1;
        const p = upper.find((q) => !this.taken(q.s.x, y + 1, q.s.z));
        if (h > 0.5 && p) this.click(p.s.x, y + 1, p.s.z, [0, -1, 0]);
        else if (!p) this.f.step();
        await c.tick();
        continue;
      }
      jumping = 0;
      bot.setControlState("jump", false);
      if (lid) {
        if (bot.entity.onGround) { const s = [...this.L.shut, ...win].find((q) => this.solid(q.x, y + 1, q.z)); this.click(x, y + 1, z, [s.x - x, 0, s.z - z]); }
        await c.tick();
      }
    }
    return false;
  }

  /** Down to the gallery and close the floor overhead. */
  async duck() {
    if (this.y <= this.L.low) await this.repel();
    if (this.y <= this.L.low && this.solid(this.L.x, this.L.y - 1, this.L.z)) return true;
    const { x, y, z, low } = this.L;
    // several guests under the floor: the way down leads into their arms. Behind shut windows they forget the bot and drift out again
    if (this.y >= y - 1 && this.below() >= 2 && !this.missing().length && (await this.shutter())) {
      const t0 = this.c.ticks, n = this.below();
      for (; this.c.ticks - t0 < 1600 && this.below() >= 2; ) { if (this.c.bot.food < 18 && this.c.inv.food()) await this.c.act.eat(); if (await this.column()) break; await this.c.tick(5); }
      this.c.journal.log("cell", { what: "cellar", n, left: this.below(), ticks: this.c.ticks - t0, hp: +this.c.bot.health.toFixed(1) });
    }
    this.phase = "duck";
    this.stats.ducks++;
    this.c.bot.setControlState("jump", false);
    for (let i = 0; i < 4 && this.y > low; i++) if (!(await this.sink())) break;
    for (let k = 0; k < 12 && !this.solid(x, y - 1, z); k++) {
      for (const s of [...this.L.win, ...this.L.shut]) if (this.solid(s.x, y - 1, s.z) && this.click(x, y - 1, z, [s.x - x, 0, s.z - z])) break;
      await this.c.tick(3);
    }
    return this.solid(x, y - 1, z);
  }

  /** Both windows shut from inside: two clicks, and nobody sees the bot any more. Much quicker than the way down through the floor. */
  async shutter() {
    if (this.ported()) { await this.close_(); return this.y >= this.L.y - 1; }
    const c = this.c, { y, win } = this.L;
    if (this.y < y - 1 || this.missing().length) return false;
    this.phase = "shutter";
    c.nav.halt();
    const open = () => win.filter((w) => !this.solid(w.x, y, w.z));
    let clicks = 0, busy = 0, t = 0;
    for (; t < 60 && open().length; t++) {
      const w = open().find((q) => !this.taken(q.x, y, q.z));
      // the floor under a window can be gone: then the block is put against the cage itself, which stands beside every window
      const under = w && this.solid(w.x, y - 1, w.z) ? [0, -1, 0] : w && [this.L.S.x - w.x, 0, this.L.S.z - w.z];
      if (!w) { busy++; this.f.step(); } else if (this.click(w.x, y, w.z, under)) clicks++;
      await c.tick();
    }
    const left = open();
    if (win.some((w) => !this.solid(w.x, y - 1, w.z))) this.leaky = true;
    if (left.length || t > 20) c.journal.log("cell", { what: "shutter", ok: !left.length, ticks: t, clicks, busy, held: c.bot.heldItem?.name ?? "", block: this.ready()?.name ?? "", left: left.map((w) => `${w.dx ?? w.x - this.L.x},${w.dz ?? w.z - this.L.z}:${c.cells.name(w.x, y, w.z)}/${c.cells.name(w.x, y - 1, w.z)}`).join(" ") });
    return !left.length;
  }
  /** Behind shut windows: eat, wait for the hearts and until the ones outside have let their charge go. */
  async recover(ticks = 0) {
    const c = this.c, t0 = c.ticks;
    this.phase = "recover";
    while (c.ticks - t0 < 1200) {
      if (this.f.douse()) { await c.tick(); continue; }
      const eats = c.bot.food < 18 && c.inv.food();
      if (eats) await c.act.eat();
      const full = c.bot.health >= 19 || (c.bot.food < 18 && !eats);
      if (full && c.ticks - t0 >= ticks) break;
      await c.tick(5);
    }
    if (starving(c, enoughHearts(c))) return false;
    for (let w = 0; w < 110 && this.f.mobs(/^blaze$/, 12).some((e) => Number(e.metadata?.[16] ?? 0) & 1); w++) await c.tick();
    await this.open();
    return true;
  }

  async open() {
    this.phase = "open";
    if (this.ported() || this.c.inv.has(/_door$/, 2)) {
      await this.bar();
      if (await this.install()) return;
    }
    // whoever kept his charge shoots at the first glimpse, and a pickaxe in the hand is no shield: after each window a look
    // around with the shield up, and the next one only when nobody is about to let go
    const loaded = () => this.f.underFire() || this.f.watchers(12).some((w) => w.hot && w.d > 2.05);
    for (const w of this.L.win) {
      if (!this.solid(w.x, this.L.y, w.z)) continue;
      for (let t = 0; t < 160 && loaded(); t++) { this.f.step(); await this.c.tick(); }
      this.f.lower();
      if (!(await this.c.act.dig(V(w.x, this.L.y, w.z)))) throw new Fail("cell_window");
      for (let t = 0; t < 8 || (t < 120 && loaded()); t++) { this.f.step(); await this.c.tick(); }
    }
  }

  // ---- the farm ----------------------------------------------------------------------------------------------------

  /** Rods that lie on the platform floor, where the gallery reaches them. */
  drops() {
    const { S } = this.L;
    return Object.values(this.c.bot.entities).filter((e) => e.name === "item" && !e.lost && Math.max(Math.abs(e.position.x - S.x - 0.5), Math.abs(e.position.z - S.z - 0.5)) < 2.5 && e.position.y > S.y - 0.3 && e.position.y < S.y + 0.9 && this.c.act.dropName(e) === "blaze_rod");
  }

  /** Blazes that stand on the platform within the sword's reach of the pit in the far corner. */
  crowd() {
    const { S, x, z } = this.far;
    return this.f.mobs(/^blaze$/, 12).filter((e) => Math.max(Math.abs(e.position.x - S.x - 0.5), Math.abs(e.position.z - S.z - 0.5)) < 2.8 && Math.abs(e.position.y - S.y) < 1.3 && Math.hypot(e.position.x - x - 0.5, e.position.z - z - 0.5) < 2.4);
  }

  /**
   * The corner behind the spawner, from below: only the top of the head comes near the floor level. Blazes farther than
   * 2.5 blocks do not see it, the near ones cannot bite so deep down and meet the sword and the shield.
   */
  async pit({ limit = 700 } = {}) {
    const c = this.c;
    this.stats.pits++;
    this.phase = "pit";
    for (let i = 0; i < 4 && this.y > this.L.low; i++) if (!(await this.sink())) throw new Fail("cell_sink");
    this.L = this.far;
    const { x, y, z, low } = this.L;
    const k0 = this.f.stats.kills;
    try {
      await this.walk(x, z);
      await this.bar();
      await this.calm();
      if (this.solid(x, y - 1, z) && !(await c.act.dig(V(x, y - 1, z)))) return;
      if (this.y < y - 2 && !(await this.rise())) return;
      const t0 = c.ticks;
      let idle = 0;
      while (c.ticks - t0 < limit && idle < 50 && c.bot.health >= 12.5) {
        idle = this.f.target() ? 0 : idle + 1;
        if (!this.f.douse()) this.f.step();
        await c.tick();
      }
    } finally {
      if (!c.dead && !c.gone) {
        await this.duck();
        c.journal.log("cell", { what: "pit", kills: this.f.stats.kills - k0, hp: +c.bot.health.toFixed(1), hurt: +this.f.stats.hurt.toFixed(1) });
      }
      this.L = this.cell;
    }
  }

  /**
   * An outer wall of the cell taken away for a few blows: for a blaze that sits on the fence or hovers just behind it, where the
   * two windows do not look. Returns true when a blow was struck.
   */
  async wider() {
    const c = this.c, { bot } = c;
    const { x, y, z, shut } = this.L;
    const eye = { x: x + 0.5, y: y + 0.62, z: z + 0.5 };
    const near = this.f.mobs(/^blaze$/, 5);
    for (const s of shut) {
      if (!this.solid(s.x, y, s.z)) continue;
      const hit = near.some((e) => {
        const ax = (e.position.x - eye.x) * s.dx + (e.position.z - eye.z) * s.dz, side = Math.abs((e.position.x - eye.x) * s.dz) + Math.abs((e.position.z - eye.z) * s.dx);
        if (ax < 1.2 || ax > 3.2 || side - 0.3 > ax * 0.35) return false;
        const r = 1.5 / ax, lo = (e.position.y - eye.y) * r, hi = (e.position.y + 1.8 - eye.y) * r;
        return hi > -0.5 && lo < 0.3;
      });
      if (!hit) continue;
      const h0 = this.f.stats.hits;
      await c.act.dig(V(s.x, y, s.z));
      for (let t = 0, idle = 0; t < 140 && idle < 24 && bot.health > 12.5; t++) {
        idle = this.f.target() ? 0 : idle + 1;
        if (!this.f.douse()) this.f.step();
        await c.tick();
      }
      this.f.lower();
      for (let k = 0; k < 8 && !this.solid(s.x, y, s.z); k++) { if (this.taken(s.x, y, s.z)) { this.f.step(); await c.tick(3); } else if (!(await c.act.place(V(s.x, y, s.z), { tries: 1 }))) await c.tick(2); }
      this.stats.wide = (this.stats.wide ?? 0) + 1;
      if (this.f.stats.hits > h0) return true;
    }
    return this.roof();
  }
  /**
   * The ones that sit on the railing and on the roof see nobody and leave of their own will never, and the spawner counts them.
   * The lid off for two seconds: the sword reaches them from below before the first of them has glowed long enough to shoot.
   */
  async roof() {
    const c = this.c, { bot } = c, { x, y, z, shut, win } = this.L, k = `${x},${y + 1},${z}`;
    const shoulder = [...shut, ...win].some((q) => this.solid(q.x, y + 1, q.z));
    if (!shoulder || !this.solid(x, y + 1, z) || c.ticks - Math.max(this.blowAt ?? 0, this.roofAt ?? -1e9) < 260 || this.crowded() < 5) return false;
    const g = this.f.bare;
    g.plates = new Map([[k, [2, 2, 2, 2, 2, 2]]]); // as if it were open already
    const over = (e) => Math.abs(e.position.x - x - 0.5) < 0.55 && Math.abs(e.position.z - z - 0.5) < 0.55 && e.position.y > y + 1.5 && e.position.y < y + 3.5;
    const list = this.f.mobs(/^blaze$/, 5);
    if (list.some(over) || !list.some((e) => e.position.y > y + 0.9 && hitPoint(g, bot, e))) return false;
    if (list.some((e) => Number(e.metadata?.[16] ?? 0) & 1)) return false;
    this.roofAt = c.ticks;
    const h0 = this.f.stats.hits, k0 = this.f.stats.kills, hp = bot.health, was = this.phase;
    if (!(await c.act.dig(V(x, y + 1, z)))) return false;
    this.phase = "roof";
    for (let t = 0, idle = 0; t < 64 && idle < 14 && bot.health > 12.5 && !this.f.volley(); t++) {
      idle = this.f.target() ? 0 : idle + 1;
      if (!this.f.douse()) this.f.step();
      await c.tick();
    }
    this.f.lower();
    for (let q = 0; q < 30 && !this.solid(x, y + 1, z); q++) { if (this.taken(x, y + 1, z)) { this.f.step(); await c.tick(2); } else if (!(await c.act.place(V(x, y + 1, z), { tries: 1 }))) await c.tick(2); }
    this.phase = was;
    this.stats.roofs = (this.stats.roofs ?? 0) + 1;
    c.journal.log("cell", { what: "roof", hits: this.f.stats.hits - h0, kills: this.f.stats.kills - k0, lost: +(hp - bot.health).toFixed(1), shut: this.solid(x, y + 1, z), ticks: c.ticks - this.roofAt, box: this.crowded() });
    return this.f.stats.hits > h0;
  }

  /** Blazes the spawner counts: with six of them within four blocks it makes no more. */
  crowded() {
    const { S } = this.L;
    return this.f.mobs(/^blaze$/, 12).filter((e) => Math.abs(e.position.x - S.x - 0.5) < 4.8 && Math.abs(e.position.z - S.z - 0.5) < 4.8 && e.position.y - S.y > -5.8 && e.position.y - S.y < 5).length;
  }
  /** Blazes that hang close to the outer side of the masonry: out of every window's sight, and yet counted by the spawner. */
  hangers() {
    const { S } = this.L;
    return this.f.mobs(/^blaze$/, 9).map((e) => ({ e, dx: e.position.x - S.x - 0.5, dy: e.position.y - S.y, dz: e.position.z - S.z - 0.5 })).filter((q) => {
      const a = Math.max(Math.abs(q.dx), Math.abs(q.dz)), b = Math.min(Math.abs(q.dx), Math.abs(q.dz));
      return a > 2.4 && a < 4.1 && b < 1.7 && q.dy > -6 && q.dy < 0.1; // they bob up and down, sooner or later past the slit
    });
  }
  /** From the gallery through a slit in its wall: strike the ones that hang right behind it. Returns the number of blows. */
  async poke() {
    const c = this.c;
    if (!(await this.duck())) return 0;
    const { S, low } = this.L;
    const h0 = this.f.stats.hits, k0 = this.f.stats.kills, hp = c.bot.health;
    let slits = 0;
    for (let n = 0; n < 5 && c.bot.health > 13; n++) {
      const q = this.hangers().filter((w) => (w.e.poked ?? 0) < 5).sort((a, b) => Math.hypot(a.dx, a.dz) - Math.hypot(b.dx, b.dz))[0];
      if (!q) break;
      q.e.poked = (q.e.poked ?? 0) + 1;
      const alongX = Math.abs(q.dx) >= Math.abs(q.dz), one = (v) => Math.max(-1, Math.min(1, Math.round(v)));
      const ix = S.x + (alongX ? Math.sign(q.dx) : one(q.dx)), iz = S.z + (alongX ? one(q.dz) : Math.sign(q.dz));
      const wx = ix + (alongX ? Math.sign(q.dx) : 0), wz = iz + (alongX ? 0 : Math.sign(q.dz));
      if (!(await this.walk(ix, iz, { timeout: 200, soft: true }))) continue;
      await this.bar();
      await this.calm();
      const rows = [low + 1, low + 2].filter((r) => this.solid(wx, r, wz));
      if (!rows.length) continue;
      slits++;
      for (const r of rows) await c.act.dig(V(wx, r, wz));
      this.phase = "poke";
      for (let t = 0, idle = 0; t < 260 && idle < 90 && c.bot.health > 12.5 && c.bot.entities[q.e.id]; t++) {
        idle = this.f.target() ? 0 : idle + 1;
        if (!this.f.douse()) this.f.step();
        await c.tick();
      }
      this.f.lower();
      for (const r of rows) for (let k = 0; k < 4 && !this.solid(wx, r, wz); k++) if (!(await c.act.place(V(wx, r, wz)))) { this.f.step(); await c.tick(4); }
    }
    this.leaky = true;
    c.journal.log("cell", { what: "poke", slits, hits: this.f.stats.hits - h0, kills: this.f.stats.kills - k0, lost: +(hp - c.bot.health).toFixed(1), hp: +c.bot.health.toFixed(1), box: this.crowded() });
    return this.f.stats.hits - h0;
  }

  /** Walkers on the platform: one of them on the head in a hole one block wide killed two runs. They stroll on when they see nobody. */
  walkers(r = 4.5) {
    const { x, y, z } = this.L;
    return this.f.mobs(/^(piglin|zombified_piglin|piglin_brute|hoglin|wither_skeleton|skeleton|magma_cube)$/, 12).filter((e) => Math.hypot(e.position.x - x - 0.5, e.position.z - z - 0.5) < r && e.position.y > y - 1.3 && e.position.y < y + 3);
  }

  /** From the gallery into the current cell. False when the shell could not be raised. */
  async enter() {
    const { x, y, z } = this.L;
    await this.walk(x, z);
    await this.calm();
    if (!BLIND && this.missing().length && this.walkers().length) {
      const t0 = this.c.ticks, who = this.walkers()[0].name;
      for (let free = 0; this.c.ticks - t0 < 1500 && free < 40; ) { await this.repel(); free = this.walkers().length ? 0 : free + 1; await this.c.tick(); }
      this.c.journal.log("cell", { what: "walker", mob: who, ticks: this.c.ticks - t0, left: this.walkers().length });
    }
    if (this.missing().length) {
      // whoever already stands on the platform bites over the unfinished wall: first the sword from the deep pit thins them out
      for (let k = 0; PIT_FIRST && k < 6 && this.need() > 0 && this.zone().length >= 2 && this.crowd().length; k++) {
        if (this.c.bot.health < 17) await this.heal();
        if (this.c.bot.health < 15) break;
        const k0 = this.f.stats.kills;
        await this.pit({ limit: 500 });
        const got = this.f.stats.kills - k0;
        if (this.drops().length) await this.collect(); // a rod in the fire does not last
        if (this.c.bot.health < 17) await this.heal();
        await this.walk(x, z);
        await this.calm();
        if (!got) break;
      }
      if (this.need() <= 0) return true;
      if (!(await this.build())) return false;
      await this.open();
      return true;
    }
    if (this.solid(x, y - 1, z) && !(await this.c.act.dig(V(x, y - 1, z)))) throw new Fail("cell_floor");
    this.phase = "enter";
    await this.bar();
    for (let i = 0; i < 4 && this.y < y - 1; i++) if (!(await this.rise())) throw new Fail("cell_rise");
    if (this.ports().length < 4 && this.c.inv.has(this.ported() ? /_(trap)?door$/ : /_door$/)) await this.open();
    return true;
  }

  /**
   * The cell is wider than the bot by 0.4 of a block. From another corner of it the windows show other places, so when
   * nobody is in line the bot steps to the spot from where somebody is.
   */
  lean() {
    const { bot, ticks } = this.c;
    const { x, z } = this.L;
    const p = bot.entity.position;
    if (ticks % 4 === 0 || !this.spot) {
      this.spot = null;
      const g = this.f.grid;
      const list = this.f.mobs(/^blaze$/, 5);
      let best = null;
      for (const [ox, oz] of [[0, 0], [0.18, 0.18], [-0.18, 0.18], [0.18, -0.18], [-0.18, -0.18]]) {
        const a = { x: x + 0.5 + ox, y: p.y + (bot.entity.eyeHeight ?? 1.62), z: z + 0.5 + oz };
        for (const e of list) {
          const h = hitPoint(g, bot, e, 2.95, a);
          if (!h) continue;
          const s = h.len + Math.hypot(a.x - p.x, a.z - p.z);
          if (!best || s < best.s) best = { s, x: a.x, z: a.z };
        }
      }
      this.spot = best;
    }
    const t = this.spot;
    if (!t || Math.hypot(t.x - p.x, t.z - p.z) < 0.06) { this.c.nav.halt(); return; }
    const yaw = bot.entity.yaw, dx = t.x - p.x, dz = t.z - p.z;
    const f = -Math.sin(yaw) * dx - Math.cos(yaw) * dz, r = Math.cos(yaw) * dx - Math.sin(yaw) * dz;
    bot.setControlState("sneak", true);
    bot.setControlState("forward", f > 0.04);
    bot.setControlState("back", f < -0.04);
    bot.setControlState("right", r > 0.04);
    bot.setControlState("left", r < -0.04);
  }

  /** Strike from the windows. Returns "enough" | "collect" | "weak" | "pit" | "time". */
  async fight({ limit = 12000 } = {}) {
    if (this.ported()) return this.snipe({ limit });
    const c = this.c;
    const { bot } = c;
    this.phase = "fight";
    await this.bar();
    const t0 = c.ticks;
    let quiet = 0;
    let lastHit = c.ticks;
    while (c.ticks - t0 < limit) {
      const missing = this.need();
      if (missing <= 0) { c.nav.halt(); return "enough"; }
      const drops = this.drops();
      for (const e of drops) e.seenAt ??= c.ticks;
      for (const e of Object.values(bot.entities)) if (e.name === "item" && !e.told && c.act.dropName(e) === "blaze_rod") { // where they come down says what the farm loses
        e.told = true;
        e.bornAt ??= c.ticks;
        const { S } = this.L, q = e.position;
        c.journal.log("cell", { what: "rod", at: [q.x - S.x - 0.5, q.y - S.y, q.z - S.z - 0.5].map((v) => +v.toFixed(1)).join("/"), v: e.velocity ? [e.velocity.x, e.velocity.y, e.velocity.z].map((v) => +v.toFixed(2)).join("/") : "", kills: this.f.stats.kills });
      }
      // the last ones wanted lie there: nothing else counts any more. One run fought on for a thousand ticks beside its seventh rod, and died hungry on the way home
      const age = drops.length ? c.ticks - Math.max(...drops.map((e) => e.seenAt)) : 0;
      if (drops.length >= missing && bot.health >= 8 && !this.f.underFire() && age > 12 && this.clear(age)) return "collect";
      if (bot.health < 12.5) return "weak"; // one hit and the fire after it take eight
      if (starving(c, enoughHearts(c))) return "weak"; // hearts do not come back any more, and the way home takes some
      const did = this.f.douse() ? "wait" : this.f.step();
      quiet = did === "idle" ? quiet + 1 : 0;
      if (did === "hit" || this.blowAt === undefined) this.blowAt = c.ticks;
      if (did === "hit") { lastHit = c.ticks; this.naps = 0; }
      // six blazes that see nobody hang about behind the walls, and the spawner makes no more of them
      const safe = !this.f.underFire() && !this.f.target();
      if (c.ticks - this.blowAt > STALE && safe) return drops.length && bot.health >= 17 && this.clear(age) ? "collect" : "stale";
      if (safe && !drops.length && bot.health >= 17 && c.ticks - Math.max(lastHit, t0) > 80 && c.ticks - (this.widerAt ?? -1e9) > 160) {
        this.widerAt = c.ticks;
        if (await this.wider()) { lastHit = this.blowAt = c.ticks; continue; }
      }
      // the hollow under the platform fills up with those who see nobody: they stay there for good, and one run waited for them twenty
      // thousand ticks. A blow through a slit throws them out of the count
      if (safe && !drops.length && bot.health >= 16 && c.ticks - Math.max(lastHit, this.blowAt, t0) > 240 && c.ticks - (this.jamAt ?? -1e9) > 700 && this.crowded() >= 6 && this.hangers().length) { this.jamAt = c.ticks; return "jam"; }
      // they look at the bot from where the sword does not reach and shoot now and then: out of sight for a while, they move
      if (c.ticks - Math.max(lastHit, t0) > 420 && safe && quiet < 100) return "hide";
      if (did === "idle" || did === "shield") this.lean(); else c.nav.halt();
      if (c.ticks - Math.max(lastHit, t0) > 600 && did !== "hit" && bot.health >= 17 && this.crowd().length >= (c.ticks - (this.pitAt ?? -1e9) > 2500 ? 1 : 2) && !this.below()) { this.pitAt = c.ticks; return "pit"; }
      // a rod on the floor burns in the first fire that a ball leaves there
      if (drops.length && did !== "hit" && (drops.length >= Math.min(missing, 3) || (safe && drops.some((e) => c.ticks - e.seenAt > 500))) && bot.health >= 17 && (!this.below() || (this.clear(age) && drops.some((e) => c.ticks - e.seenAt > 1100)))) return "collect";
      if (quiet > 12 && bot.food < 18 && !this.spot && c.inv.food()) { await c.act.eat(); quiet = 0; }
      if ((c.ticks - t0) % 400 === 0) c.journal.log("cell", { what: "fight", rods: `${c.inv.count("blaze_rod")}+${drops.length}`, hits: this.f.stats.hits, kills: this.f.stats.kills, seen: this.f.stats.seen, hurt: +this.f.stats.hurt.toFixed(1), hp: +bot.health.toFixed(1), mobs: this.f.mobs(/^(blaze|wither_skeleton|skeleton|magma_cube)$/, 16).map((e) => `${e.name[0]}${(e.position.x - S0(this).x).toFixed(1)}/${(e.position.y - S0(this).y).toFixed(1)}/${(e.position.z - S0(this).z).toFixed(1)}`).join(" ") });
      await c.tick();
    }
    return "time";
  }

  /**
   * Take the rods from below. The bot stays in the inner 3x3 of the masonry: the outer columns have open air behind them.
   * It opens the floor over its head, then the blocks towards the rod, lets the rod fall and closes everything.
   */
  async collect() {
    const c = this.c;
    const { act, nav, inv } = c;
    const { S, y, low } = this.L;
    this.phase = "collect";
    this.stats.trips++;
    if (inv.freeSlots() < 1) await room(c, 2);
    const n00 = inv.count("blaze_rod");
    for (let i = 0; i < 4 && this.y > low; i++) if (!(await this.sink())) throw new Fail("cell_sink");
    const clamp = (v) => Math.max(-1, Math.min(1, v));
    for (let k = 0; k < 16; k++) {
      const me = c.bot.entity.position;
      const e = this.drops().sort((a, b) => a.position.distanceTo(me) - b.position.distanceTo(me))[0];
      if (!e) break;
      const cx = Math.floor(e.position.x), cz = Math.floor(e.position.z);
      const ox = cx - S.x, oz = cz - S.z;
      const ux = S.x + clamp(ox), uz = S.z + clamp(oz);
      const n0 = inv.count("blaze_rod");
      const opened = [];
      const was = `${(e.position.x - S.x - 0.5).toFixed(1)}/${(e.position.y - S.y).toFixed(1)}/${(e.position.z - S.z - 0.5).toFixed(1)}`;
      const open = [[ux, uz]];
      if (ux !== cx && uz !== cz) open.push([cx, uz]);
      if (ux !== cx || uz !== cz) open.push([cx, cz]);
      const there = await this.walk(ux, uz, { timeout: 300, soft: true });
      if (there) {
        await nav.center();
        for (let w = 0; w < 100 && open.some(([a, b]) => this.taken(a, y, b)); w++) await c.tick(); // nobody falls on the head
        for (const [a, b] of open) { if (this.solid(a, y - 1, b)) await act.dig(V(a, y - 1, b)); opened.push([a - S.x, b - S.z, +!this.solid(a, y - 1, b)]); }
        for (let w = 0; w < 30 && inv.count("blaze_rod") === n0; w++) {
          await c.tick();
          if (w !== 10 || !c.bot.entities[e.id] || e.position.y < y - 0.3) continue;
          // it hangs on the edge of the next block: take that one out as well
          for (const [dx, dz] of [[0.13, 0], [-0.13, 0], [0, 0.13], [0, -0.13]]) {
            const a = Math.floor(e.position.x + dx), b = Math.floor(e.position.z + dz);
            if (!this.solid(a, y - 1, b) || Math.max(Math.abs(a - S.x), Math.abs(b - S.z)) > 2) continue;
            open.push([a, b]);
            opened.push([a - S.x, b - S.z, +(await act.dig(V(a, y - 1, b)))]);
          }
        }
        for (let w = 0; w < 14; w++) {
          const hole = [...open].reverse().find(([a, b]) => !this.solid(a, y - 1, b));
          if (!hole) break;
          const side = [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]].filter(([dx, , dz]) => this.solid(hole[0] + dx, y - 1, hole[1] + dz));
          if (side.length) this.click(hole[0], y - 1, hole[1], side[w % side.length]);
          await c.tick(4);
        }
      }
      if (inv.count("blaze_rod") === n0) { e.lost = true; this.stats.lost++; c.journal.log("cell", { what: "rod out of reach", at: was, there: !!there, now: c.bot.entities[e.id] ? `${(e.position.x - S.x - 0.5).toFixed(1)}/${(e.position.y - S.y).toFixed(1)}/${(e.position.z - S.z - 0.5).toFixed(1)}` : "gone", opened: opened.map((q) => q.join(",")).join(" ") }); }
    }
    const got = inv.count("blaze_rod") - n00;
    c.journal.log("cell", { what: "collect", got, rods: inv.count("blaze_rod"), left: this.drops().length });
    return got;
  }

  /** Rods that came down beside the platform or on a floor below it: four of nine in a world where the platform has no walls. */
  strays() {
    const { S } = this.L, c = this.c, inside = new Set(this.drops());
    return Object.values(c.bot.entities).filter((e) => e.name === "item" && !e.lost && !inside.has(e) && c.act.dropName(e) === "blaze_rod" && c.ticks - (e.bornAt ??= c.ticks) < 5400
      && Math.max(Math.abs(e.position.x - S.x - 0.5), Math.abs(e.position.z - S.z - 0.5)) < 8.5 && e.position.y > S.y - 9 && e.position.y < S.y + 0.9);
  }
  /**
   * Nobody hangs over the rod who would come down the hole after it. One went for his third rod with three blazes two blocks away: they were
   * in his tunnel before he had closed it, and twenty hearts' halves were gone in five seconds. The rod lies there for five minutes.
   */
  quiet(e) { const q = e.position; return !this.f.mobs(GUEST, 14).some((m) => Math.hypot(m.position.x - q.x, m.position.z - q.z) < 3 && m.position.y > q.y - 2.5 && m.position.y < q.y + 4.5); }
  /** Worth a trip now? Two at once, or all that is missing, or one that will not lie there much longer. */
  due() { const l = this.strays().filter((e) => this.quiet(e)); return l.length > 0 && this.c.bot.health >= 17 && (l.length >= Math.min(2, this.need()) || l.some((e) => this.c.ticks - e.bornAt > 2500)); }
  /**
   * A stray rod lies on a block. Through the rock to the place right under it, with walls where the rock ends, that block out,
   * and the rod falls into the pocket: nobody has seen who did it.
   */
  async foray() {
    const c = this.c, { act, nav, inv, bot } = c, { S, x, z, low } = this.L;
    if (!(await this.duck())) return 0;
    const n00 = inv.count("blaze_rod"), hp = bot.health, t0 = c.ticks, tube = c.tube, total = this.strays().length;
    if (inv.freeSlots() < 1) await room(c, 2);
    this.phase = "foray";
    c.tube = true;
    this.leaky = true;
    const plan = { cave: 20, openAir: 45, weight: 1.6, maxNodes: 20000 }, weak = () => bot.health < 12.5;
    try {
      for (let k = 0; k < 6 && bot.health >= 15 && c.ticks - t0 < 2400; k++) {
        const me = bot.entity.position, e = this.strays().filter((q) => this.quiet(q)).sort((a, b) => a.position.distanceTo(me) - b.position.distanceTo(me))[0];
        if (!e) break;
        const n0 = inv.count("blaze_rod"), at = `${(e.position.x - S.x - 0.5).toFixed(1)}/${(e.position.y - S.y).toFixed(1)}/${(e.position.z - S.z - 0.5).toFixed(1)}`;
        const cx = Math.floor(e.position.x), cz = Math.floor(e.position.z), fy = Math.floor(e.position.y - 0.02);
        await this.calm();
        const there = await nav.go(goal.at(V(cx, fy - 2, cz)), { mode: "mole", timeout: 700, stall: 260, soft: true, tries: 1, until: () => weak() || !bot.entities[e.id] || !!this.intruder(), plan: { ...plan, maxY: Math.max(low, fy - 2) } });
        if (await this.shake()) continue; // somebody came in after the bot: first him, then the rod
        const opened = [];
        let clear = there && !weak();
        if (clear) {
          if (faces(c).length) await hull(c);
          await nav.center();
          for (let w = 0; w < 160 && bot.entities[e.id] && !this.quiet(e) && !this.intruder(); w++) await c.tick();
          clear = !bot.entities[e.id] || this.quiet(e);
        }
        if (clear) {
          const out = async (a, b) => { if (this.solid(a, fy, b) && (await act.dig(V(a, fy, b)))) opened.push([a, b]); };
          await out(cx, cz);
          for (let w = 0; w < 30 && inv.count("blaze_rod") === n0; w++) {
            await c.tick();
            if (w !== 10 || !bot.entities[e.id] || e.position.y < fy + 0.7) continue;
            for (const [dx, dz] of [[0.13, 0], [-0.13, 0], [0, 0.13], [0, -0.13]]) await out(Math.floor(e.position.x + dx), Math.floor(e.position.z + dz));
          }
          for (const [a, b] of opened) for (let w = 0; w < 4 && !this.solid(a, fy, b); w++) if (!(await act.place(V(a, fy, b)))) await c.tick(3);
        }
        const got = inv.count("blaze_rod") > n0;
        if (!got && (clear || !there)) e.lost = true;
        c.journal.log("cell", { what: "stray", at, got, there: !!there, clear, hp: +bot.health.toFixed(1) });
        if (weak()) break;
      }
      let home = false;
      const back = () => { const f = nav.feet(); return f.x === x && f.y === low && f.z === z; };
      // one went home digging, with a blaze in his own tunnel at his back: twenty hearts' halves in four seconds and not a blow
      for (let k = 0; k < 6 && !home; k++) {
        await this.shake();
        const ok = await nav.go(goal.at(V(x, low, z)), { mode: "mole", timeout: 900, stall: 300, soft: true, until: () => !!this.intruder(), plan: { ...plan, maxY: low } });
        home = back();
        if (!ok && !home) break;
      }
      c.journal.log("cell", { what: "foray", got: inv.count("blaze_rod") - n00, of: total, rods: inv.count("blaze_rod"), lost: +(hp - bot.health).toFixed(1), ticks: c.ticks - t0, home: !!home });
      if (!home) throw new Fail("foray_lost");
    } finally { c.tube = tube; }
    return inv.count("blaze_rod") - n00;
  }
}

/**
 * The whole farm from the gallery under the platform until enough rods are in the pockets.
 * Expects survive.enabled = false: the farm eats, hides and fights by its own rules.
 */
Farm.prototype.work = async function work({ limit = 40000 } = {}) {
  const c = this.c;
  const t0 = c.ticks;
  let inside = false, lost = 0;
  const n = await this.seal();
  if (n) c.journal.log("cell", { what: "sealed", holes: n });
  while (this.need() > 0) {
    if (c.ticks - t0 > limit) throw new Fail("farm_slow", JSON.stringify(this.f.stats));
    if (!inside) {
      if (this.leaky && this.y <= this.L.low) { this.leaky = false; await this.seal(); }
      if (c.bot.health < 16) { await this.heal(); if (c.bot.health < 12 && ++lost > 6) throw new Fail("farm_weak"); }
      // five or six at the hole and no walls yet: that killed one run and cost the others twenty hearts' halves. They go when nobody is near
      if (!BLIND && this.zone().length >= 5 && this.y <= this.L.low && this.missing().length && (c.crowds = (c.crowds ?? 0) + 1) <= 3) { await this.seal(); c.journal.log("cell", { what: "crowd", n: c.crowds, zone: this.zone().length }); return "crowd"; }
      if (this.due()) { await this.foray(); continue; }
      inside = await this.enter();
      if (!inside) { await this.heal(); if (++lost > 8) throw new Fail("farm_shell"); continue; }
      lost = 0;
    }
    const why = await this.fight();
    if (why === "collect") { await this.collect(); inside = false; }
    else if (why === "pit") { await this.pit(); inside = false; if (this.drops().length) await this.collect(); }
    else if (why === "jam" && this.strays().some((e) => this.quiet(e)) && c.bot.health >= 17) { await this.foray(); inside = false; this.jamAt = c.ticks; }
    else if (why === "jam") {
      const h = await this.poke();
      inside = false;
      this.leaky = true;
      if (h) this.blowAt = c.ticks;
      this.jamAt = c.ticks;
    }
    else if (why === "stale" && this.naps < 3 && this.crowded() < 6 && (await this.shutter())) {
      // nobody in reach and nobody new: behind shut windows for a while, they lose interest, drift about and make room for others
      this.naps++;
      c.journal.log("cell", { what: "nap", n: this.naps, zone: this.zone(5.5).length });
      if (!(await this.recover(700))) { inside = false; await this.heal(); }
      this.blowAt = c.ticks;
    }
    else if (why === "stale") {
      // the ones that hang behind the wall keep the spawner silent: through a slit, and only then far away and back
      inside = false;
      if (!(await this.poke()) || ++this.pokes > 6) { await this.duck(); await this.seal(); return "stale"; }
      this.blowAt = c.ticks;
    }
    else if ((why === "weak" || why === "hide") && (await this.shutter())) {
      if (!(await this.recover(why === "hide" ? 140 : 0))) { inside = false; await this.heal(); }
    }
    else if (why === "weak") { inside = false; await this.heal(); }
    else if (why === "hide") { inside = false; await this.duck(); for (let t = 0; t < 140; t++) if (!(await this.repel())) await c.tick(); }
  }
  // leave nothing behind: rods still on the floor are cheap insurance
  if (this.drops().length) await this.collect();
  if (!(await this.duck())) throw new Fail("cell_duck");
  await this.heal(); // nobody goes on from here with three hearts
  return "enough";
};
Object.assign(Farm.prototype, Hatch);
/** Sit under the closed floor, eat, wait for the hearts. */
Farm.prototype.heal = async function heal() {
  const c = this.c;
  await this.duck();
  for (let i = 0; i < 80; i++) {
    await this.repel();
    if (c.bot.food < 18 && c.inv.food()) await c.act.eat();
    if (c.bot.health >= 19 || (c.bot.food < 18 && !c.inv.food())) break;
    if (!this.f.douse()) this.f.step();
    await c.tick(this.f.busy ? 1 : 10);
  }
  // hearts do not come back any more: home for meat, the cage does not run away
  if (starving(c, enoughHearts(c)) && this.drops().length && !this.lastly) { this.lastly = true; try { await this.collect(); } finally { this.lastly = false; } if (this.need() <= 0) return; }
  if (starving(c, enoughHearts(c))) { c.remember({ supper: true }); await this.seal(); throw new Fail("hungry", `hp ${c.bot.health.toFixed(1)} food ${c.bot.food}`); }
};
const S0 = (cell) => ({ x: cell.L.S.x + 0.5, y: cell.L.S.y, z: cell.L.S.z + 0.5 });
