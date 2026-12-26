/**
 * Doors and a trapdoor instead of open windows. A door stands on the bot's side of its cell, so a shut one hides the bot
 * completely. A blaze that sees its prey glows for sixty ticks before the first ball: the door is shut before that. Through
 * the trapdoor overhead the sword reaches those who sit on the roof and on the railing, where no window ever looked.
 * (A click on a door swings the arm, and the charge of the blow starts from there, as for any player.)
 */
import vec3 from "vec3";
import { hitPoint, seesMe } from "./rays.js";
import { starving } from "../stages/supper.js";
const { Vec3 } = vec3;

// Off until it beats the plain windows: on the stand it cost 5 to 9 hearts' halves a kill, windows with a shield 2 to 4.
// The balls come from the glimpses (the door shuts a tick or two late) and the bites from doors opened on purpose after a long wait.
const DOORS = process.env.DOORS === "1";
const OPEN = 160, FORGET = 340; // ticks
const T = 3 / 16;
// which side of its cell the plate stands on
const SIDE = { west: [0, 0, 0, T, 1, 1], east: [1 - T, 0, 0, 1, 1, 1], north: [0, 0, 0, 1, 1, T], south: [0, 0, 1 - T, 1, 1, 1] };
const BACK = { east: "west", west: "east", south: "north", north: "south" };
const LEFT = { east: "north", west: "south", south: "east", north: "west" };
const yes = (v) => v === true || v === "true";

/** The solid part of a door or a trapdoor in the given state, in parts of its cell. */
export function plate(name, p, open = yes(p.open)) {
  if (/_trapdoor$/.test(name)) return open ? SIDE[BACK[p.facing]] : p.half === "top" ? [0, 1 - T, 0, 1, 1, 1] : [0, 0, 0, 1, T, 1];
  // shut: at the back of its facing, towards the one who placed it; open: turned about the hinge
  return !open ? SIDE[BACK[p.facing]] : SIDE[p.hinge === "right" ? BACK[LEFT[p.facing]] : LEFT[p.facing]];
}

/** Empty slots for what the farm gives: with a full bag five rods lay under the bot's feet and it walked over them. */
const USELESS = /_wool$|_carpet$|^(soul_sand|soul_soil|sandstone|red_sandstone|weeping_vines|twisting_vines|nether_wart_block|warped_wart_block|shroomlight|raw_gold|gold_nugget|glowstone_dust|quartz|stone_sword|wooden_sword|crimson_fungus|warped_fungus|crimson_roots|warped_roots|nether_sprouts|crimson_nylium|warped_nylium|magma_block|bone_block|gravel|sand|dirt|coarse_dirt)$/;
export async function room(c, n = 3) {
  const { inv, bot } = c, t0 = c.ticks;
  for (let k = 0; k < 16 && inv.freeSlots() < n; k++) {
    const blocks = inv.items.filter((i) => /^(netherrack|basalt|tuff|andesite|diorite|granite)$/.test(i.name)).sort((a, b) => a.count - b.count);
    const total = blocks.reduce((s, i) => s + i.count, 0);
    const it = inv.items.find((i) => USELESS.test(i.name)) ?? (blocks.length && total - blocks[0].count >= 128 ? blocks[0] : null);
    if (!it) break;
    await c.quietly("toss", () => bot.tossStack(it), 40);
    await c.tick(2);
  }
  if (inv.freeSlots() < n) await inv.tidy({ keepFree: n });
  if (c.ticks > t0) c.journal.log("note", { text: `free slots ${inv.freeSlots()}` });
  return inv.freeSlots() > 0;
}

/** Doors and hatches out of the wood in the bag: three doors are six planks, two trapdoors as many. */
export async function hatches(c) {
  if (!DOORS) return;
  const { inv, act } = c;
  for (const [kind, want] of [["door", 3], ["trapdoor", 1]]) {
    const re = new RegExp(`_${kind}$`);
    if (inv.count(re) >= want) continue;
    if (inv.count(/_planks$/) + 4 * inv.count(/_log$|^(crimson|warped)_stem$/) < 14) break; // sticks for the pickaxes come first
    const planks = await act.planks(6);
    if (!planks) break;
    const name = planks.replace("_planks", `_${kind}`);
    if (!c.nav.sealed()) await c.nav.bunker();
    await act.craft(name, want, { keepTable: kind === "door" && !inv.has(/_trapdoor$/) });
  }
  c.journal.log("note", { text: `doors ${inv.count(/_door$/)}, hatches ${inv.count(/_trapdoor$/)}, wood ${inv.items.filter((i) => /_(log|planks|stem)$/.test(i.name)).map((i) => `${i.count} ${i.name}`).join(", ")}${act.why ? `, ${act.why}` : ""}` });
}

export const Hatch = {
  /** Every door and trapdoor of the shell with its state; a click counts at once, as it does on a player's screen. */
  ports() {
    const c = this.c, { x, y, z, win, shut } = this.L;
    if (this._ports?.t === c.ticks) return this._ports.list;
    const list = [];
    for (const s of [...win, ...shut, { x, z, lid: true }]) {
      const at = new Vec3(s.x, s.lid ? y + 1 : y, s.z), b = c.bot.blockAt(at);
      if (!b || !(s.lid ? /_trapdoor$/ : /_door$/).test(b.name)) continue;
      const p = b.getProperties(), k = `${at.x},${at.y},${at.z}`, g = this.guess?.get(k);
      const open = g && c.ticks - g.t < 6 ? g.open : yes(p.open);
      list.push({ ...s, at, k, name: b.name, p, open });
    }
    this._ports = { t: c.ticks, list };
    return list;
  },
  plates(assume = null) {
    const m = new Map();
    for (const q of this.ports()) {
      const box = plate(q.name, q.p, assume ? q.k === assume : q.open);
      m.set(q.k, box);
      if (!q.lid) m.set(`${q.at.x},${q.at.y + 1},${q.at.z}`, box); // the upper half
    }
    return m;
  },
  ported() { return this.ports().filter((q) => !q.lid).length >= 2; },

  /** Right click on the plate where it is seen from the bot's eyes. */
  toggle(q, open) {
    const c = this.c, b = plate(q.name, q.p, q.open), eye = c.bot.entity.position.offset(0, c.bot.entity.eyeHeight ?? 1.62, 0);
    const mid = [0, 1, 2].map((k) => (b[k] + b[k + 3]) / 2), thin = [0, 1, 2].find((k) => b[k + 3] - b[k] < 0.5);
    const base = [q.at.x, q.at.y, q.at.z], e = [eye.x, eye.y, eye.z];
    if (q.lid && thin !== 1) mid[1] = 0.25;
    const s = e[thin] < base[thin] + mid[thin] ? -1 : 1;
    mid[thin] = s < 0 ? b[thin] : b[thin + 3];
    const face = new Vec3(...[0, 1, 2].map((k) => (k === thin ? s : 0)));
    this.f.lower();
    c.bot.setControlState("sneak", false);
    c.bot.lookAt(new Vec3(base[0] + mid[0], base[1] + mid[1], base[2] + mid[2]), true);
    c.act.clickFace(q.at, face, { x: mid[0], y: mid[1], z: mid[2] });
    (this.guess ??= new Map()).set(q.k, { open, t: c.ticks });
    this._ports = null;
  },
  /** All of them shut. True when there was something to shut. */
  async close_() {
    let did = false;
    for (let k = 0; k < 12; k++) {
      const q = this.ports().find((w) => w.open);
      if (!q) return did;
      did = true;
      this.toggle(q, false);
      await this.c.tick(k > 3 ? 4 : 1);
    }
    return did;
  },

  /** Put them in place of the blocks of the finished shell, one after the other, when nobody is in the way. */
  async install() {
    const c = this.c, { act, inv } = c, { x, y, z, win, shut } = this.L;
    const has = (re) => inv.find(re);
    const busy = () => this.f.underFire() || this.f.watchers(12).some((w) => w.hot);
    for (const s of [...win, ...shut, { x, z, lid: true }]) {
      const re = s.lid ? /_trapdoor$/ : /_door$/, yy = s.lid ? y + 1 : y;
      if (re.test(c.cells.refresh().name(s.x, yy, s.z) ?? "")) continue;
      if (!has(re)) continue;
      if (s.lid && !this.ported()) continue;
      const shoulder = [...shut, ...win].find((q) => this.solid(q.x, y + 1, q.z) && !/_door$/.test(c.cells.name(q.x, y + 1, q.z) ?? ""));
      if (s.lid ? !shoulder : this.solid(s.x, y + 1, s.z) || !this.solid(s.x, y - 1, s.z)) continue;
      const taken = () => this.taken(s.x, yy, s.z) || this.taken(s.x, yy + 1, s.z);
      for (let t = 0; t < 200 && (taken() || busy()); t++) { this.f.step(); await c.tick(); }
      if (taken()) continue;
      this.f.lower();
      if (this.solid(s.x, yy, s.z) && !(await act.dig(new Vec3(s.x, yy, s.z)))) continue;
      const item = has(re);
      let ok = false;
      for (let t = 0; t < 14 && !ok; t++) {
        if (t % 5 === 0 && this.f.grip(item)) {
          // the hatch hangs on the side of the shoulder, on the lower half of it: then it lies flat right over the head
          const r = s.lid ? new Vec3(shoulder.x, y + 1, shoulder.z) : new Vec3(s.x, y - 1, s.z);
          const face = s.lid ? new Vec3(x - shoulder.x, 0, z - shoulder.z) : new Vec3(0, 1, 0);
          const cur = { x: 0.5 + face.x * 0.5, y: s.lid ? 0.2 : 1, z: 0.5 + face.z * 0.5 };
          c.bot.lookAt(new Vec3(r.x + cur.x, r.y + cur.y, r.z + cur.z), true);
          c.act.clickFace(r, face, cur);
        } else if (t % 5 === 0) this.f.fetch(item);
        await c.tick();
        ok = re.test(c.cells.refresh().name(s.x, yy, s.z) ?? "");
      }
      this._ports = null;
      if (!ok) for (let k = 0; k < 8 && !this.solid(s.x, yy, s.z); k++) await act.place(new Vec3(s.x, yy, s.z), { tries: 1 });
    }
    c.journal.log("cell", { what: "doors", at: this.ports().map((q) => `${q.lid ? "lid" : `${q.x - x},${q.z - z}`}:${q.p.facing}/${q.p.hinge ?? q.p.half}/${q.open ? "open" : "shut"}`).join(" "), hp: +c.bot.health.toFixed(1) });
    return this.ported();
  },

  /** The best blow to be had by opening one of them: where to stand, what to open, whom to strike. */
  aim(bold = false) {
    const c = this.c, { bot } = c, { x, z } = this.L, p = bot.entity.position;
    const mobs = this.f.mobs(/./, 6).filter((e) => this.f.targets.test(e.name) || this.f.minor?.test(e.name));
    if (!mobs.length) return null;
    const g = this.f.bare;
    let best = null;
    for (const q of this.ports()) {
      g.plates = this.plates(q.k);
      // one that sits right behind the door bites in the very tick it opens
      if ((!bold || bot.health < 17) && mobs.some((e) => e.name === "blaze" && e.position.distanceTo(p) < 2.2 && (q.lid ? seesMe(g, bot, e) : (e.position.x - x - 0.5) * q.dx + (e.position.z - z - 0.5) * q.dz > 0.45))) continue;
      for (const [ox, oz] of [[0, 0], [0.17, 0.17], [-0.17, 0.17], [0.17, -0.17], [-0.17, -0.17]]) {
        const a = { x: x + 0.5 + ox, y: p.y + (bot.entity.eyeHeight ?? 1.62), z: z + 0.5 + oz };
        for (const e of mobs) {
          const over = Math.max(Math.abs(e.position.x - x - 0.5), Math.abs(e.position.z - z - 0.5)) < 0.24;
          if (q.lid && over && !bold) continue; // it would sink through the hole onto the head
          const h = hitPoint(g, bot, e, 2.9, a);
          if (!h) continue;
          const s = h.len + Math.hypot(a.x - p.x, a.z - p.z) * 0.5 - (this.f.score.get(e.id)?.n ?? 0) * 3 + (this.f.targets.test(e.name) ? 0 : 20) + (q.lid ? 0.5 : 0);
          if (!best || s < best.s) best = { s, q, e, x: a.x, z: a.z };
        }
      }
    }
    return best;
  },
  /** The door behind which most of them would see the bot, and nobody close enough to bite. */
  lure() {
    const { bot } = this.c, { x, z } = this.L, p = bot.entity.position, g = this.f.bare;
    const mobs = this.f.mobs(/^blaze$/, 10);
    let best = null;
    for (const q of this.ports()) {
      g.plates = this.plates(q.k);
      if (mobs.some((e) => e.position.distanceTo(p) < 2.2 && (q.lid ? seesMe(g, bot, e) : (e.position.x - x - 0.5) * q.dx + (e.position.z - z - 0.5) * q.dz > 0.45))) continue;
      const n = mobs.filter((e) => seesMe(g, bot, e)).length;
      if (n && (!best || n > best.n)) best = { n, k: q.k };
    }
    return best?.k ?? null;
  },
  /** One tick of a walk to a spot inside the own cell. Returns the distance left. */
  shift(t) {
    const { bot } = this.c, p = bot.entity.position, dx = t.x - p.x, dz = t.z - p.z, left = Math.hypot(dx, dz);
    if (left < 0.07) { this.c.nav.halt(); return left; }
    const yaw = bot.entity.yaw, f = -Math.sin(yaw) * dx - Math.cos(yaw) * dz, r = Math.cos(yaw) * dx - Math.sin(yaw) * dz;
    bot.setControlState("sneak", true);
    bot.setControlState("forward", f > 0.04);
    bot.setControlState("back", f < -0.04);
    bot.setControlState("right", r > 0.04);
    bot.setControlState("left", r < -0.04);
    return left;
  },

  /** The fight from behind doors. Same answers as fight(). */
  async snipe({ limit = 12000, stale = 900 } = {}) {
    const c = this.c, { bot } = c, f = this.f;
    this.phase = "fight";
    await this.bar();
    this.blowAt ??= c.ticks;
    let from = c.ticks, plan = null;
    const t0 = c.ticks;
    while (c.ticks - t0 < limit) {
      const missing = this.need();
      if (missing <= 0) { await this.close_(); c.nav.halt(); return "enough"; }
      if ((c.ticks - from) >= 400) { from = c.ticks; this.report(); }
      if (await this.column()) continue;
      if (await this.close_()) continue;
      if (f.douse()) { await c.tick(); continue; }
      const drops = this.drops();
      for (const e of drops) e.seenAt ??= c.ticks;
      if (bot.food < 18 && c.inv.food()) { c.nav.halt(); await c.act.eat(); continue; }
      if (starving(c, 17)) return "weak";
      if (bot.health < 13.5) { c.nav.halt(); this.blowAt++; await c.tick(); continue; } // nobody sees the bot: the hearts come back here
      const old = drops.some((e) => c.ticks - e.seenAt > 500);
      if (drops.length && bot.health >= 16 && (drops.length >= Math.min(missing, 3) || old) && (!this.below() || drops.some((e) => c.ticks - e.seenAt > 1100))) return "collect";
      if (c.ticks - this.blowAt > stale) return drops.length ? "collect" : "stale";
      if (!plan || c.ticks % 3 === 0 || !bot.entities[plan.e.id]) plan = this.aim(c.ticks - this.blowAt > 300);
      const w = f.blade();
      if (w && !f.grip(w)) { f.fetch(w); await c.tick(); continue; }
      if (!plan) {
        c.nav.halt();
        // nobody in reach: a blaze that has just lost sight of its prey comes nearer for a moment, so a glimpse now and then draws them in
        const k = c.ticks - this.blowAt > 60 && bot.health >= 15 && c.ticks - (this.peekAt ?? -1e9) >= 14 ? this.lure() : null;
        if (k) await this.glimpse(k); else await c.tick();
        continue;
      }
      const left = this.shift(plan), shot = f.incoming();
      if (left > 0.1 || (shot && shot.eta < 6)) { await c.tick(); continue; }
      // the ones that are loaded and would see the bot now: they shoot at the first glimpse
      const g = f.bare;
      g.plates = this.plates(plan.q.k);
      const loaded = f.mobs(/^blaze$/, 20).some((e) => Number(e.metadata?.[16] ?? 0) & 1 && seesMe(g, bot, e));
      if (loaded && c.ticks - (this.shutAt ?? -1e9) < FORGET) { c.nav.halt(); await c.tick(); continue; } // unseen for fifteen seconds they forget
      if (loaded) { c.nav.halt(); await this.glimpse(plan.q.k); continue; }
      c.nav.halt();
      await this.burst(plan);
      plan = null;
    }
    await this.close_();
    return "time";
  },
  /**
   * A struck blaze remembers for fifteen seconds and all its kin with it, loaded and ready. It lets one ball go at every
   * glimpse, three in all, and then rests for five seconds. So it gets its glimpses, two ticks each, and the balls get the door.
   */
  async glimpse(k) {
    const c = this.c;
    if (c.ticks - (this.peekAt ?? -1e9) < 14) { await c.tick(); return; }
    const q = this.ports().find((v) => v.k === k);
    if (!q) return;
    this.peekAt = c.ticks;
    this.stats.peeks = (this.stats.peeks ?? 0) + 1;
    this.toggle(q, true);
    await c.tick();
    await this.close_();
  },

  /** One door open until somebody in sight has glowed for two seconds: every blow that fits in, the shield only against those who bite. */
  async burst(plan) {
    const c = this.c, f = this.f, h0 = f.stats.hits, k0 = f.stats.kills, hp = c.bot.health, w = f.blade();
    const q = this.ports().find((v) => v.k === plan.q.k);
    if (!q || q.open) return;
    this.toggle(q, true);
    f.last = c.ticks;
    const t0 = c.ticks;
    let idle = 0, seen = false;
    await c.tick();
    while (c.ticks - t0 < OPEN && c.bot.health > 11) {
      const did = f.step({ weapon: w, bite: true });
      if (f.watchers(16).length) seen = true;
      if (did === "hit") this.blowAt = c.ticks;
      idle = f.target() ? 0 : idle + 1;
      if (idle > (seen ? 16 : 40)) break;
      await c.tick();
      if (f.volley()) break;
      // somebody has come within its bite, and neither the blow nor the shield is ready: the door is quicker
      const near = f.watchers(3).find((v) => v.e.name === "blaze" && v.d < 2.1);
      if (near && !(f.up && c.ticks - f.upAt >= 5) && !f.ready(near.e)) break;
    }
    f.lower();
    await this.close_();
    if (seen) this.shutAt = c.ticks;
    this.stats.bursts = (this.stats.bursts ?? 0) + 1;
    if (f.stats.hits === h0) this.blanks = (this.blanks ?? 0) + 1;
    c.journal.log("cell", { what: "burst", at: q.lid ? "lid" : `${q.x - this.L.x},${q.z - this.L.z}`, ticks: c.ticks - t0, hits: f.stats.hits - h0, kills: f.stats.kills - k0, lost: +(hp - c.bot.health).toFixed(1), near: f.mobs(/^blaze$/, 6).length });
  },
  report() {
    const c = this.c, S = this.L.S, f = this.f;
    c.journal.log("cell", { what: "fight", rods: `${c.inv.count("blaze_rod")}+${this.drops().length}`, hits: f.stats.hits, kills: f.stats.kills, hurt: +f.stats.hurt.toFixed(1), hp: +c.bot.health.toFixed(1), doors: this.ports().length, mobs: f.mobs(/^(blaze|wither_skeleton|skeleton|magma_cube)$/, 16).map((e) => `${e.name[0]}${(e.position.x - S.x - 0.5).toFixed(1)}/${(e.position.y - S.y).toFixed(1)}/${(e.position.z - S.z - 0.5).toFixed(1)}`).join(" ") });
  },
};
