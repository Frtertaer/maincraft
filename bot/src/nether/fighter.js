/**
 * Melee with a shield, one decision per tick. The caller owns the loop:
 *
 *   const did = f.step();   // "hit" | "shield" | "wait" | "idle"
 *   await c.tick();
 *
 * Knows only what a player knows: positions of visible mobs, his own cooldown, projectiles in the air.
 */
import vec3 from "vec3";
import { Grid } from "../nav/blocks.js";
import { eyeOf, hitPoint, myEye, seesMe } from "./rays.js";

const SHOT = /^(small_fireball|fireball|arrow|spectral_arrow|wither_skull)$/;
const SHOOTER = /^(blaze|skeleton|ghast|piglin|stray)$/;

const DAMAGE = { sword: { wooden: 4, golden: 4, stone: 5, iron: 6, diamond: 7, netherite: 8 }, axe: { wooden: 7, golden: 7, stone: 9, iron: 9, diamond: 9, netherite: 10 } };
const power = (n = "") => { const [t, k] = [n.split("_")[0], n.split("_").pop()]; return DAMAGE[k]?.[t] ?? 2; };
const HP = { blaze: 20, piglin: 18, piglin_brute: 60, hoglin: 40, zoglin: 40, wither_skeleton: 20, skeleton: 20, magma_cube: 16, zombified_piglin: 20, enderman: 40 };

export class Fighter {
  constructor(c, { targets = /^blaze$/, minor = /^(wither_skeleton|skeleton|magma_cube|piglin|piglin_brute|hoglin)$/, shield = SHOOTER } = {}) {
    this.shield = shield; // whose look brings the shield up
    this.c = c;
    this.targets = targets;
    this.minor = minor;
    this.up = false;
    this.last = -100; // last blow or change of the item in hand: the charge starts from there
    this.hand = null;
    this.score = new Map(); // mob id -> blows
    this.track = new Map(); // projectile id -> {d, t}
    this.stats = { hits: 0, kills: 0, seen: 0, ticks: 0, hurt: 0 };
    this.hp = c.bot.health;
    this.onDead = (e) => { e.died = c.ticks; };
    c.bot.on("entityDead", this.onDead);
    this.rods = new Set();
    this.onRod = (e) => { if (this.rods.has(e.id) || c.act.dropName(e) !== "blaze_rod") return; this.rods.add(e.id); c.journal.log("loot", { id: e.id, at: this.from(e.position) }); };
    c.bot.on("itemDrop", this.onRod);
    this.onGone = (e) => {
      const q = this.score.get(e.id);
      if (this.rods.delete(e.id)) c.journal.log("loot", { id: e.id, gone: this.from(e.position) });
      if (q) c.journal.log("kill", { name: e.name, died: e.died ? c.ticks - e.died : null, blows: q.n, dealt: +q.dealt.toFixed(1), ago: c.ticks - q.t, at: this.from(e.position), hp: e.metadata?.[9] ?? null });
      if (q && e.position.distanceTo(c.bot.entity.position) < 8) this.stats.kills++; this.score.delete(e.id); this.track.delete(e.id); this.glow?.delete(e.id);
    };
    this.from = (q) => { const p = c.bot.entity.position; return `${(q.x - p.x).toFixed(1)}/${(q.y - p.y).toFixed(1)}/${(q.z - p.z).toFixed(1)}`; };
    this.onHp = () => { const h = c.bot.health; if (h < this.hp - 0.01) {
      this.stats.hurt += this.hp - h;
      if (this.phase) {
        // what the farm costs, blow by blow: the phase, the shield, the way it looked and who was near
        const p = c.bot.entity.position, shot = this.incoming();
        const way = (q) => `${(q.x - p.x).toFixed(1)}/${(q.y - p.y).toFixed(1)}/${(q.z - p.z).toFixed(1)}`;
        c.journal.log("blow", { phase: this.phase(), lost: +(this.hp - h).toFixed(1), hp: +h.toFixed(1), fire: !!(Number(c.bot.entity.metadata?.[0] ?? 0) & 1), shield: c.bot.inventory.slots[45]?.name !== "shield" ? -2 : this.up ? c.ticks - this.upAt : -1, look: `${(-Math.sin(c.bot.entity.yaw)).toFixed(1)}/${(-Math.cos(c.bot.entity.yaw)).toFixed(1)}`, y: +p.y.toFixed(1), shot: shot ? way(shot.e.position) : "", near: this.mobs(/^(blaze|wither_skeleton|skeleton|magma_cube|piglin|zombified_piglin)$/, 5).map((e) => `${e.name[0]}${way(e.position)}${this.glow?.has(e.id) ? "*" : ""}`).join(" ") });
      }
      this.hurtAt = c.ticks;
      if (this.hp - h > 2 && this.mobs(/^zombified_piglin$/, 2.6).length) this.angry = c.ticks;
    } this.hp = h; };
    c.bot.on("entityGone", this.onGone);
    c.bot.on("health", this.onHp);
  }
  close() { this.c.bot.removeListener("entityDead", this.onDead); this.c.bot.removeListener("itemDrop", this.onRod); this.c.bot.removeListener("entityGone", this.onGone); this.c.bot.removeListener("health", this.onHp); this.lower(); }

  /** Something needs an answer every tick. */
  get busy() { return this.up || (this.hurtAt && this.c.ticks - this.hurtAt < 60) || !!this.incoming(); }
  get bare() { return new Grid(this.c.bot); }
  /** `plates`: () => Map of the thin things in the way, see nether/hatch.js */
  get grid() { const g = this.bare; if (this.plates) g.plates = this.plates(); return g; }
  mobs(re, r) {
    const me = this.c.bot.entity.position;
    return Object.values(this.c.bot.entities).filter((e) => e.isValid && re.test(e.name ?? "") && e.position.distanceTo(me) <= r);
  }

  /** A shield breaks after some fifty hits: the next one from the bag, without waiting. */
  rearm() {
    if (this.arming || this.c.bot.inventory.slots[45]?.name === "shield" || !this.c.inv.find("shield")) return;
    this.arming = true;
    this.c.inv.wear().catch(() => {}).finally(() => { this.arming = false; this.last = this.c.ticks; });
  }
  raise() { this.rearm(); if (this.up && this.c.bot.inventory.slots[45]?.name !== "shield") this.up = false; if (this.up || this.c.bot.inventory.slots[45]?.name !== "shield") return; this.c.bot.activateItem(true); this.up = true; this.upAt = this.c.ticks; }
  lower() { if (this.up && this.c.bot.inventory.slots[45]?.name !== "shield") this.up = false; if (!this.up) return; this.c.bot.deactivateItem(); this.up = false; }

  /** Take a hotbar item without waiting; false when it is not on the bar. */
  grip(item) {
    const { bot } = this.c;
    if (!item) return false;
    if (bot.heldItem?.name === item.name) return true;
    for (let s = 0; s < 9; s++) if (bot.inventory.slots[bot.QUICK_BAR_START + s]?.name === item.name) { bot.setQuickBarSlot(s); this.last = this.c.ticks; return true; }
    return false;
  }
  fetch(item) {
    if (this.fetching) return;
    this.fetching = true;
    this.stats.fetched = (this.stats.fetched ?? 0) + 1;
    this.c.act.hold(item).catch(() => {}).finally(() => { this.fetching = false; this.last = this.c.ticks; });
  }
  charge() {
    const n = this.c.bot.heldItem?.name ?? "";
    const speed = /_sword$/.test(n) ? 1.6 : /^(wooden|stone)_axe$/.test(n) ? 0.8 : /^iron_axe$/.test(n) ? 0.9 : /_axe$/.test(n) ? 1 : /_pickaxe$/.test(n) ? 1.2 : 4;
    return Math.ceil(20 / speed) + 1;
  }

  /**
   * An axe first: three blows instead of four, so the target is thrown about less, and no sweep that would hit a peaceful
   * zombified piglin next to it and bring the whole pack.
   */
  weapon() {
    const { inv } = this.c;
    const axe = inv.items.filter((i) => /^(netherite|diamond|iron|stone)_axe$/.test(i.name) && inv.usesLeft(i) > 12).sort((a, b) => power(b.name) - power(a.name))[0];
    return axe ?? inv.weapon();
  }

  /** Behind a door every tick in sight counts: four blows of a sword fit in fifty, of an axe only two. */
  blade() { return ["netherite_sword", "diamond_sword", "iron_sword"].map((n) => this.c.inv.find(n)).find((i) => i && this.c.inv.usesLeft(i) > 6) ?? this.weapon(); }

  /** Fire in the bot's own cells is put out with a hand, as a player does. True when it took this tick. */
  douse() {
    const { bot, cells: C } = this.c;
    const p = bot.entity.position;
    C.refresh();
    const seen = new Set();
    for (const dy of [0.05, 1, 1.7]) for (const [ox, oz] of [[0, 0], [0.29, 0.29], [-0.29, 0.29], [0.29, -0.29], [-0.29, -0.29]]) {
      const x = Math.floor(p.x + ox), y = Math.floor(p.y + dy), z = Math.floor(p.z + oz);
      const k = `${x},${y},${z}`;
      if (seen.has(k)) continue;
      seen.add(k);
      if (!/^(soul_)?fire$/.test(C.name(x, y, z))) continue;
      this.lower();
      const at = new vec3.Vec3(x, y, z);
      bot.lookAt(at.offset(0.5, 0.3, 0.5), true);
      bot._client.write("block_dig", { status: 0, location: at, face: 1, sequence: bot._nextSequence() });
      bot.swingArm();
      this.last = this.c.ticks;
      this.stats.doused = (this.stats.doused ?? 0) + 1;
      return true;
    }
    return false;
  }

  /** Projectile on its way to us, with the ticks left. */
  incoming() {
    const { bot, ticks } = this.c;
    const me = myEye(bot);
    let best = null;
    for (const e of Object.values(bot.entities)) {
      if (!SHOT.test(e.name ?? "")) continue;
      const d = Math.hypot(e.position.x - me.x, e.position.y - me.y, e.position.z - me.z);
      if (d > 24) continue;
      const was = this.track.get(e.id);
      if (!was || was.t !== ticks) this.track.set(e.id, { d, t: ticks, v: was ? (was.d - d) / Math.max(1, ticks - was.t) : null });
      const v = this.track.get(e.id).v;
      if (v !== null && v <= 0.02) continue; // flies away or stuck in a wall
      const eta = d / Math.max(0.3, v ?? 0.8);
      if (!best || eta < best.eta) best = { e, eta };
    }
    return best;
  }

  /** True when the shield must stay up this very tick, whatever else there is to do. */
  underFire() { const shot = this.incoming(); return (shot && shot.eta < 9) || !!this.volley(); }

  /** Who sees us right now, the most dangerous first. */
  watchers(r = 32) {
    const g = this.grid;
    const { bot } = this.c;
    const me = bot.entity.position;
    return this.mobs(this.shield, r).filter((e) => seesMe(g, bot, e)).map((e) => ({ e, d: e.position.distanceTo(me), hot: e.name === "blaze" && !!(Number(e.metadata?.[16] ?? 0) & 1) })).sort((a, b) => (b.hot - a.hot) * 20 + a.d - b.d);
  }

  /** A blaze glows for three seconds and then lets three fireballs go in one second: that second belongs to the shield. */
  volley() {
    const { ticks, bot } = this.c;
    this.glow ??= new Map();
    for (const e of this.mobs(/^blaze$/, 32)) {
      if (Number(e.metadata?.[16] ?? 0) & 1) { if (!this.glow.has(e.id)) this.glow.set(e.id, ticks); } else this.glow.delete(e.id);
    }
    // closer than two blocks it bites instead; and a threat that does not come true within two seconds is no threat
    this.aimed ??= new Map();
    const list = this.watchers().filter((w) => w.e.name === "blaze" && this.glow.has(w.e.id) && ticks - this.glow.get(w.e.id) > 44 && w.e.position.distanceTo(bot.entity.position) > 2.05);
    for (const id of this.aimed.keys()) if (!list.some((w) => w.e.id === id)) this.aimed.delete(id);
    for (const w of list) if (!this.aimed.has(w.e.id)) this.aimed.set(w.e.id, ticks);
    return list.filter((w) => ticks - this.aimed.get(w.e.id) < 45).sort((x, y) => x.d - y.d)[0]?.e ?? null;
  }

  /** Damage of a blow struck after `t` ticks of charge. */
  blow(t) { const T = this.charge() - 1; const k = Math.min(1, (t + 0.5) / T); return power(this.c.bot.heldItem?.name) * (0.2 + 0.8 * k * k); }
  /** Is it time to strike: a full charge, or enough of it to finish a wounded one (hurt mobs shrug off blows for 10 ticks). */
  ready(e) {
    const t = this.c.ticks - this.last;
    if (t >= this.charge()) return true;
    const s = this.score.get(e.id);
    return !!s && this.c.ticks - s.t >= 11 && s.dealt + this.blow(t) >= (HP[e.name] ?? 20) + 0.6;
  }

  target() {
    const g = this.grid;
    const { bot } = this.c;
    let best = null;
    for (const e of this.mobs(/./, 6.5)) {
      const angry = e.name === "zombified_piglin" && this.angry && this.c.ticks - this.angry < 600;
      const major = angry || this.targets.test(e.name ?? ""), minor = this.minor?.test(e.name ?? "");
      if (!major && !minor) continue;
      const p = hitPoint(g, bot, e);
      if (!p) continue;
      const s = (major || p.len < 1.6 ? 0 : 50) - (this.score.get(e.id)?.n ?? 0) * 3 + p.len;
      if (!best || s < best.s) best = { e, p, s };
    }
    return best;
  }

  face(p) { const q = this.c.bot.entity.position.clone(); q.x = p.x; q.y = p.y; q.z = p.z; this.c.bot.lookAt(q, true); }

  /** The blow itself at { e, p }. */
  strike(t) {
    const c = this.c;
    this.face(t.p);
    const was = this.score.get(t.e.id);
    this.score.set(t.e.id, { n: (was?.n ?? 0) + 1, dealt: (was?.dealt ?? 0) + this.blow(c.ticks - this.last), t: c.ticks });
    c.bot.attack(t.e);
    this.last = c.ticks;
    this.stats.hits++;
  }

  /** `guest` is a mob in the bot's own column: its bites are worse than any fireball, so it gets the shield and every blow. */
  step({ weapon = this.weapon(), guest = null, bite = false } = {}) {
    const c = this.c;
    this.stats.ticks++;
    const shot = this.incoming();
    const look = this.watchers();
    if (look.length) this.stats.seen++;
    const t = this.target();
    const melee = look.find((w) => w.d < 2.1);
    const volley = this.volley();
    const danger = guest ? null : shot && shot.eta < 9 ? shot.e.position : volley ? eyeOf(volley) : null;
    if (t) {
      if (weapon && !this.grip(weapon)) {
        // a blow with a steak in the hand is no blow: fetch the weapon from the bag first
        this.fetch(weapon);
        if (danger || look.length) { this.face(danger ?? eyeOf(look[0].e)); this.raise(); return "shield"; }
        return "wait";
      }
      const left = this.charge() - (c.ticks - this.last);
      if (this.ready(t.e) && !danger) {
        if (this.up) { this.lower(); return "wait"; } // hand first off the shield, the blow comes next tick
        this.strike(t);
        return "hit";
      }
      if (danger) { this.face(danger); this.raise(); return "shield"; }
      if (left > 2 && guest) { this.face(eyeOf(guest)); this.raise(); return "shield"; }
      if (bite && !melee) { if (left > 1) this.lower(); this.face(t.p); return "wait"; } // the shield would cost a tick of every blow
      if (left > 2 && look.length) { const w = melee ?? look[0]; this.face(eyeOf(w.e)); this.raise(); return "shield"; }
      if (left <= 1) this.lower();
      return "wait";
    }
    if (danger) { this.face(danger); this.raise(); return "shield"; }
    if (bite && !melee) { this.lower(); return "idle"; }
    if (look.length) { this.face(eyeOf(look[0].e)); this.raise(); return "shield"; }
    this.lower();
    return "idle";
  }
}
