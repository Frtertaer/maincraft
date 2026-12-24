// Тело: броня, еда, бой, ночлег. Общие для всех этапов рефлексы.
import { Vec3 } from "vec3";
import { F, Grid } from "./nav/blocks.js";
import { startCell, stopMoving, tick } from "./nav/walk.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const count = (bot, re) => bot.inventory.items().reduce((n, i) => n + ((re instanceof RegExp ? re.test(i.name) : i.name === re) ? i.count : 0), 0);
export const item = (bot, re) => bot.inventory.items().find((i) => (re instanceof RegExp ? re.test(i.name) : i.name === re)) || null;

const FOOD = { golden_carrot: 14, cooked_beef: 13, cooked_porkchop: 13, cooked_mutton: 10, cooked_salmon: 10, baked_potato: 7, bread: 8, cooked_chicken: 9, cooked_rabbit: 8, cooked_cod: 8, carrot: 5, apple: 5, melon_slice: 3, beetroot: 3, dried_kelp: 1, sweet_berries: 2, cookie: 2, pumpkin_pie: 9, mushroom_stew: 9, beef: 4, porkchop: 4, mutton: 3, rabbit: 4, cod: 3, salmon: 3, potato: 1, rotten_flesh: 2 };

const MELEE = /^(zombie|husk|drowned|zombie_villager|spider|cave_spider|silverfish|endermite|vindicator|slime|magma_cube|hoglin|zoglin|piglin_brute|wither_skeleton|vex|zombified_piglin|piglin|enderman|warden|ravager)$/;
const RANGED = /^(skeleton|stray|bogged|pillager|witch|blaze|ghast|illusioner|evoker|breeze|shulker)$/;
const NEUTRAL = /^(enderman|zombified_piglin|piglin|spider|cave_spider)$/;

const name = (e) => String(e?.name || "").toLowerCase();

export class Body {
  constructor(bot, { log = () => {} } = {}) {
    this.bot = bot;
    this.log = log;
    this.lastHit = 0;
    this.lastHurt = 0;
    this.lastHp = bot.health;
    this.angry = new Map(); // нейтральные мобы, которые уже напали
    this.kills = {};
    bot.on("health", () => {
      if (bot.health < this.lastHp - 0.4) {
        this.lastHurt = Date.now();
        const near = this.hostiles(5).at(0);
        if (near) this.angry.set(near.e.id, Date.now());
      }
      this.lastHp = bot.health;
    });
    bot.on("entityDead", (e) => {
      if (this.target === e.id) this.kills[name(e)] = (this.kills[name(e)] || 0) + 1;
    });
  }

  see(e) {
    const bot = this.bot;
    const from = bot.entity.position.offset(0, bot.entity.eyeHeight, 0);
    const to = e.position.offset(0, (e.height || 1.8) * 0.8, 0);
    const v = to.minus(from);
    const len = v.norm();
    if (len < 0.5) return true;
    const g = new Grid(bot);
    const steps = Math.ceil(len * 2);
    for (let i = 1; i < steps; i += 1) {
      const p = from.offset((v.x * i) / steps, (v.y * i) / steps, (v.z * i) / steps);
      const f = g.f(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z));
      if (!(f & (F.PASS | F.LOW))) return false;
    }
    return true;
  }

  /** Враждебные мобы ближе r, ближайшие первыми. */
  hostiles(r) {
    const me = this.bot.entity?.position;
    if (!me) return [];
    const out = [];
    for (const e of Object.values(this.bot.entities)) {
      if (e === this.bot.entity || !e.position || e.isValid === false) continue;
      const n = name(e);
      const creeper = n === "creeper";
      if (!creeper && !MELEE.test(n) && !RANGED.test(n) && n !== "phantom") continue;
      if (NEUTRAL.test(n) && !this.angry.has(e.id) && !(n === "spider" && !this.day())) {
        if (n !== "piglin") continue;
        if (this.wearsGold()) continue;
      }
      const d = e.position.distanceTo(me);
      if (d <= r) out.push({ e, n, d, dy: e.position.y - me.y, creeper, ranged: RANGED.test(n) });
    }
    return out.sort((a, b) => a.d - b.d);
  }

  day() {
    const t = this.bot.time?.timeOfDay ?? 6000;
    return t < 12700 || t > 23300;
  }

  wearsGold() {
    return [5, 6, 7, 8].some((s) => /^golden_/.test(this.bot.inventory.slots[s]?.name || ""));
  }

  /** Причина прервать дорогу или null. */
  danger() {
    const bot = this.bot;
    if ((bot.health ?? 20) <= 0) return "dead";
    const g = new Grid(bot);
    const p = bot.entity.position;
    const feet = g.f(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z));
    if (bot.entity.isInLava || feet & F.LAVA) return "lava";
    if (bot.oxygenLevel != null && bot.oxygenLevel < 7 && bot.entity.isInWater) return "air";
    for (const h of this.hostiles(16)) {
      if (h.creeper && h.d < 5 && Math.abs(h.dy) < 4 && this.see(h.e)) return "creeper";
      if (!h.creeper && h.d < 3.4 && Math.abs(h.dy) < 2.6) return "melee";
      if (h.ranged && h.d < 7 && Date.now() - this.lastHurt < 2500 && this.see(h.e)) return "ranged";
    }
    if (this.hungry()) return "eat";
    return null;
  }

  hungry() {
    const { food = 20, health = 20 } = this.bot;
    if (!this.food()) return false;
    if (Date.now() < (this.noEat || 0)) return false;
    return food <= 13 || (health < 13 && food < 20);
  }

  food() {
    let best = null;
    for (const i of this.bot.inventory.items()) {
      const v = FOOD[i.name];
      if (v && (!best || v > best.v)) best = { v, i };
    }
    return best?.i || null;
  }

  async eat() {
    const bot = this.bot;
    const it = this.food();
    if (!it || bot.food >= 20) return false;
    stopMoving(bot);
    bot.setControlState("jump", !!bot.entity.isInWater);
    try {
      await bot.equip(it, "hand");
      await Promise.race([bot.consume(), sleep(2600).then(() => Promise.reject(new Error("eat timeout")))]);
      return true;
    } catch {
      try {
        bot.deactivateItem();
      } catch { /* не ели */ }
      this.noEat = Date.now() + 1500;
      return false;
    }
  }

  async wear() {
    const bot = this.bot;
    const tier = ["netherite", "diamond", "iron", "chainmail", "golden", "leather", "turtle"];
    for (const [slot, part, dest] of [[5, "helmet", "head"], [6, "chestplate", "torso"], [7, "leggings", "legs"], [8, "boots", "feet"]]) {
      const cur = bot.inventory.slots[slot];
      const curRank = cur ? tier.findIndex((t) => cur.name.startsWith(t)) : 99;
      const best = bot.inventory.items().filter((i) => i.name.endsWith(`_${part}`)).map((i) => ({ i, r: tier.findIndex((t) => i.name.startsWith(t)) })).filter((q) => q.r >= 0).sort((a, b) => a.r - b.r)[0];
      if (best && best.r < curRank) await bot.equip(best.i, dest).catch(() => {});
    }
    const sh = item(bot, "shield");
    if (sh && !bot.inventory.slots[45]) await bot.equip(sh, "off-hand").catch(() => {});
  }

  weapon() {
    const order = ["netherite_sword", "diamond_sword", "netherite_axe", "iron_sword", "diamond_axe", "stone_sword", "iron_axe", "golden_sword", "wooden_sword", "stone_axe"];
    for (const n of order) {
      const w = item(this.bot, n);
      if (w) return w;
    }
    return null;
  }

  hasShield() {
    return this.bot.inventory.slots[45]?.name === "shield";
  }

  block(on) {
    if (on === !!this.blocking) return;
    if (on && !this.hasShield()) return;
    this.blocking = on;
    if (on) this.bot.activateItem(true);
    else this.bot.deactivateItem();
  }

  /** Удар по цели, если рука остыла. Точка прицела — ближайшая часть тела, не голова. */
  strike(e, { aim = 0.4 } = {}) {
    const bot = this.bot;
    const w = bot.heldItem?.name || "";
    const cool = /_axe$/.test(w) ? 1100 : /_sword$/.test(w) ? 650 : 350;
    if (Date.now() - this.lastHit < cool) return false;
    const eye = bot.entity.position.offset(0, bot.entity.eyeHeight, 0);
    const half = (e.width || 0.6) / 2;
    const near = new Vec3(
      Math.max(e.position.x - half, Math.min(eye.x, e.position.x + half)),
      Math.max(e.position.y, Math.min(eye.y, e.position.y + (e.height || 1.8))),
      Math.max(e.position.z - half, Math.min(eye.z, e.position.z + half))
    );
    if (near.distanceTo(eye) > 2.95) return false;
    this.block(false);
    bot.lookAt(e.position.offset(0, (e.height || 1.8) * aim, 0), true);
    this.target = e.id;
    bot.attack(e);
    this.lastHit = Date.now();
    return true;
  }

  /** Отбиться от тех, кто рядом. Возвращается, когда рядом чисто или время вышло. */
  async fight({ radius = 4.5, maxMs = 15000 } = {}) {
    const bot = this.bot;
    const t0 = Date.now();
    stopMoving(bot);
    const w = this.weapon();
    if (w) await bot.equip(w, "hand").catch(() => {});
    let quiet = 0;
    while (Date.now() - t0 < maxMs && bot.health > 0) {
      const list = this.hostiles(Math.max(radius, 9));
      const creeper = list.find((h) => h.creeper && h.d < 6.5);
      const foe = creeper || list.find((h) => h.d < radius && Math.abs(h.dy) < 3) || list.find((h) => h.ranged && h.d < 9 && this.see(h.e));
      if (!foe) {
        quiet += 1;
        if (quiet > 6) break;
        await tick(bot);
        continue;
      }
      quiet = 0;
      const { e, d } = foe;
      const g = new Grid(bot);
      bot.lookAt(e.position.offset(0, (e.height || 1.8) * 0.5, 0), true);
      if (foe.creeper) {
        // ударил — отскочил; загорелся — щит и назад
        const hit = d < 3.2 && this.strike(e);
        const back = d < 4.2;
        this.block(!hit && d < 5 && Date.now() - this.lastHit > 150);
        this._backOrForward(g, e, back ? -1 : 0);
        await tick(bot);
        continue;
      }
      if (foe.ranged) {
        this._backOrForward(g, e, d > 2.4 ? 1 : 0);
        this.block(d > 3.2);
        this.strike(e);
        await tick(bot);
        continue;
      }
      this.strike(e);
      const cooling = Date.now() - this.lastHit < 400;
      this._backOrForward(g, e, d < 2.1 || (cooling && d < 2.9) ? -1 : d > 2.9 ? 1 : 0);
      await tick(bot);
    }
    this.block(false);
    stopMoving(bot);
    return Date.now() - t0 < maxMs;
  }

  // шаг к цели или от неё, если там есть пол и нет лавы
  _backOrForward(g, e, dir) {
    const bot = this.bot;
    const p = bot.entity.position;
    if (!dir) {
      bot.setControlState("forward", false);
      bot.setControlState("back", false);
      return;
    }
    const dx = (e.position.x - p.x) * dir;
    const dz = (e.position.z - p.z) * dir;
    const l = Math.hypot(dx, dz) || 1;
    const x = Math.floor(p.x + (dx / l) * 1.1);
    const z = Math.floor(p.z + (dz / l) * 1.1);
    const y = Math.floor(p.y + 0.01);
    const ok = [0, 1, -1, -2].some((dy) => g.standable(x, y + dy, z)) && !g.lavaNear(x, y, z);
    bot.setControlState("forward", ok && dir > 0);
    bot.setControlState("back", ok && dir < 0);
    bot.setControlState("sprint", ok && dir > 0);
    bot.setControlState("jump", ok && dir > 0 && g.standable(x, y + 1, z) && !g.standable(x, y, z) && bot.entity.onGround);
  }

  /** Убежище: яма в два блока и крышка. Ждём, пока не станет светло и здоровье не вернётся. */
  async bunker(hands, { until, maxMs = 660000 } = {}) {
    const bot = this.bot;
    stopMoving(bot);
    const t0 = Date.now();
    let c = startCell(bot);
    for (let i = 0; i < 3; i += 1) {
      const g = new Grid(bot);
      c = startCell(bot, g);
      const sides = g.f(c.x + 1, c.y - 1, c.z) | g.f(c.x - 1, c.y - 1, c.z) | g.f(c.x, c.y - 1, c.z + 1) | g.f(c.x, c.y - 1, c.z - 1) | g.f(c.x, c.y - 2, c.z);
      if (sides & (F.LAVA | F.WATER) || !(g.f(c.x, c.y - 2, c.z) & F.STAND) || !(g.f(c.x, c.y - 1, c.z) & F.DIG)) break;
      if (!(await hands.dig(c.x, c.y - 1, c.z))) break;
      for (let t = 0; t < 12; t += 1) {
        await tick(bot);
        if (bot.entity.onGround && bot.entity.position.y < c.y - 0.5) break;
      }
    }
    // закрыть дыры вокруг тела и над головой
    const seal = async () => {
      c = startCell(bot);
      for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [1, 1, 0], [-1, 1, 0], [0, 1, 1], [0, 1, -1], [0, 2, 0]]) {
        const g = new Grid(bot);
        if (g.f(c.x + dx, c.y + dy, c.z + dz) & (F.PASS | F.REPL)) await hands.place(c.x + dx, c.y + dy, c.z + dz);
      }
      const g = new Grid(bot);
      return !(g.f(c.x, c.y + 2, c.z) & F.PASS);
    };
    const closed = await seal();
    this.log(`[body] укрытие ${closed ? "закрыто" : "не закрыто"} на ${c.x},${c.y},${c.z}`);
    while (Date.now() - t0 < maxMs && bot.health > 0) {
      if (this.food() && bot.food < 20 && (bot.food <= 17 || bot.health < 20)) await this.eat();
      if (until ? until() : this.day() && bot.health >= 18) break;
      if (Date.now() - this.lastHurt < 1500) {
        await this.fight({ radius: 3.5, maxMs: 4000 });
        await seal();
      }
      await tick(bot, 10);
    }
    return closed;
  }
}
