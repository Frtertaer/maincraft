import fs from "node:fs";
// Тело бота: такт, взгляд с оглядкой на эндерменов, еда, блоки, ходьба, меч и лук.
import vec3 from "vec3";
import { World } from "./world.js";
import { cellOf, findPath, straightOk } from "./nav.js";
import { ENDERMAN_EYE, EYE, PHASE, anglesTo, contactZones, dirOf, dragonParts, flightPath, grow, inCloud, isSitting, overlap, playerBox, predictLanding, solvePitch, staresAt } from "./math.js";
const { Vec3 } = vec3;

export class Interrupt extends Error {
  constructor(kind, data = null) {
    super(`interrupt:${kind}`);
    this.kind = kind;
    this.data = data;
  }
}

const FOOD = ["golden_carrot", "cooked_beef", "cooked_porkchop", "cooked_mutton", "cooked_salmon", "cooked_chicken", "bread", "baked_potato", "cooked_cod", "cooked_rabbit", "apple", "carrot", "beef", "porkchop", "mutton"];
// Дракон ломает собой почти всё, кроме этих; для ступени берём их первыми.
const STURDY = /^(end_stone|obsidian|crying_obsidian|end_stone_bricks)$/;
const FILL = /^(cobblestone|cobbled_deepslate|end_stone|end_stone_bricks|stone|deepslate|blackstone|basalt|netherrack|dirt|andesite|diorite|granite|tuff|stone_bricks|nether_bricks|obsidian|.*_planks|.*_(log|stem)|(mossy_|cracked_)?stone_bricks|warped_wart_block)$/;

export class Body {
  constructor(bot, log = () => {}) {
    this.bot = bot;
    this.w = new World(bot);
    this.log = log;
    this.guard = null; // функция, которая бросает Interrupt; зовётся на каждом такте
    this.ticks = 0;
    this.lastHit = 0;
    this.lastHp = 20;
    this.hurtLog = [];
    this.dead = false;
    this.hot = new Map();
    this.faced = new Map();
    this.trail = []; // след дракона: скорость и поворот считаем сами, пакетам скорости верить нельзя
    this.onTick = () => {
      this.ticks += 1;
      const d = this.ents(/^ender_dragon$/)[0];
      if (d) {
        const last = this.trail.at(-1);
        if (!last || last.p.distanceTo(d.position) > 0.01) this.trail.push({ t: this.ticks, p: d.position.clone(), id: d.id });
        if (this.trail.length > 14) this.trail.shift();
        const phase = this.meta(d, "phase", 0);
        if (phase !== this.phase) {
          if (process.env.END_DEBUG) this.log(`· фаза ${this.phase ?? "?"} -> ${phase} (${this.ticks - (this.phaseAt ?? this.ticks)} тактов) дракон ${d.position.floored()}`);
          this.wasPhase = this.phase;
          this.phase = phase;
          this.phaseAt = this.ticks;
        }
        this.watchSight(d, phase);
        // урон сидящему копится от посадки к посадке; больше 50 — дракон взлетает, счёт заново
        const hp = this.meta(d, "health", 200);
        if (isSitting(phase) && this.dragonHp > hp) {
          this.sat = (this.sat || 0) + this.dragonHp - hp;
          if (this.sat > 50) {
            this.sat = 0;
            this.satAt = this.ticks;
          }
        }
        this.dragonHp = hp;
        if (process.env.DRAGON_TRACK) fs.appendFileSync(`${process.env.DRAGON_TRACK}-${process.env.MC_PORT}`, `${JSON.stringify([this.ticks, phase, ...[d.position.x, d.position.y, d.position.z, d.yaw].map((v) => Math.round(v * 1e4) / 1e4), bot.entity.position.x, bot.entity.position.y, bot.entity.position.z])}\n`);
        if (phase === PHASE.LANDING) {
          const p = d.position;
          const g = (this.glide ||= []);
          if (!g.length || p.distanceTo(g.at(-1)) > 0.01) g.push(Object.assign(p.clone(), { t: this.ticks, yaw: d.yaw }));
        } else this.glide = null;
        this.turnNeck(d, phase);
        this.yaws = [d.yaw, ...(this.yaws || [])].slice(0, 9);
      }
      this.noteAnger();
      // эндермен злится, если на него смотреть 5 тактов подряд; сам зашёл под взгляд — опускаем глаза
      this.stare = this.gazeBad(bot.entity.yaw, bot.entity.pitch) ? (this.stare || 0) + 1 : 0;
      if (this.stare >= 2) bot.look(bot.entity.yaw, bot.entity.pitch > -1 ? -1.35 : -0.7, true);
    };
    this._swing = (e) => {
      if (e?.name === "enderman") (this.swings ||= new Map()).set(e.id, this.ticks);
    };
    bot.on("entitySwingArm", this._swing);
    bot.on("physicsTick", this.onTick);
    // сервер вернул бота назад: шаг, который он не принял
    this.onForced = () => {
      this.pulls = (this.pulls || 0) + 1;
    };
    bot.on("forcedMove", this.onForced);
    this._damage = (p) => {
      if (p.entityId !== bot.entity?.id) return;
      const cause = bot.entities[p.sourceCauseId - 1]?.name || null;
      const direct = bot.entities[p.sourceDirectId - 1]?.name || null;
      if (cause === "enderman") (this.mine ||= new Set()).add(p.sourceCauseId - 1);
      this.lastDamage = { at: this.ticks, type: this.damageName(p.sourceTypeId), cause, direct };
    };
    bot._client.on("damage_event", this._damage);
    this.told = new Map(); // клетка -> такт, когда о ней сказал сам сервер
    this._change = (p) => this.told.set(`${p.location.x},${p.location.y},${p.location.z}`, this.ticks);
    this._changes = (p) => {
      const c = p.chunkCoordinates;
      if (!c) return;
      for (const r of p.records) this.told.set(`${c.x * 16 + (Number((BigInt(r) >> 8n) & 15n))},${c.y * 16 + Number(BigInt(r) & 15n)},${c.z * 16 + Number((BigInt(r) >> 4n) & 15n)}`, this.ticks);
    };
    bot._client.on("block_change", this._change);
    bot._client.on("multi_block_change", this._changes);
    this._health = () => {
      const hp = bot.health;
      if (hp < this.lastHp - 0.01) {
        const d = this.lastDamage && this.ticks - this.lastDamage.at < 6 ? this.lastDamage : null;
        const rec = { t: this.ticks, dmg: Math.round((this.lastHp - hp) * 10) / 10, hp: Math.round(hp * 10) / 10, by: d ? [d.type, d.cause, d.direct].filter(Boolean).join("/") : "?" };
        this.hurtLog.push(rec);
        const p = bot.entity.position;
        this.log(`урон ${rec.dmg} (${rec.by}) hp=${rec.hp} в ${p.x.toFixed(1)},${p.y.toFixed(1)},${p.z.toFixed(1)}`);
      }
      this.lastHp = hp;
    };
    bot.on("health", this._health);
    this._death = () => {
      this.dead = true;
    };
    bot.on("death", this._death);
  }

  /**
   * Видит ли нас севший дракон. Сервер проверяет прямую видимость один раз, на первом осмотре, и
   * больше к ней не возвращается: память зрения чистит serverAiStep, а дракон его не зовёт.
   * Кто в тот миг был за блоком, для осмотра и рёва невидим до конца боя.
   * null — ещё не проверял, true — видит, false — не видит.
   */
  watchSight(d, phase) {
    if (this.sightId !== `${d.id}:${this.bot.entity.id}`) {
      this.sightId = `${d.id}:${this.bot.entity.id}`;
      this.sees = null;
      this.nearFor = 0;
    }
    if (phase === PHASE.ROAR || phase === PHASE.FLAME) this.sees = true;
    // не нашёл цели за сто тактов: бросился в атаку — видит, просто взлетел — нет
    if (this.wasPhase === PHASE.SCAN && this.scanFor >= 94 && this.sees == null) {
      if (phase === PHASE.CHARGE) this.sees = true;
      if (phase === PHASE.TAKEOFF) this.sees = false;
    }
    if (phase === PHASE.SCAN) this.scanFor = this.ticks - this.phaseAt;
    else if (phase !== PHASE.TAKEOFF && phase !== PHASE.CHARGE) this.scanFor = 0;
    if (phase !== PHASE.SCAN) {
      this.nearFor = 0;
      return;
    }
    const p = this.bot.entity.position;
    const near = p.distanceTo(d.position) < 19 && Math.abs(p.y - d.position.y) < 9.5;
    this.nearFor = near ? (this.nearFor || 0) + 1 : 0;
    if (this.nearFor > 36 && this.sees !== true) this.sees = false; // видел бы — на 26-м такте заревел бы
  }
  // Шея повёрнута туда, куда дракон доворачивал в полёте: yRotA = 10 * поворот за такт, угол шеи = yRotA * 0.01.
  // Севший дракон, пока никого не видит, yRotA не меняет, и голова остаётся сбоку до самого взлёта.
  turnNeck(d, phase) {
    const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
    const y = this.yaws || [];
    if (!isSitting(phase)) {
      const k = Math.min(5, y.length - 1);
      const per = k > 0 ? wrap(d.yaw - y[k]) / (k + 1) : 0;
      this.neck = Math.max(-0.5, Math.min(0.5, per * 5.73));
      this.seatYaw = null;
      return;
    }
    if (this.seatYaw == null) {
      this.seatYaw = d.yaw;
      if (process.env.END_DEBUG) this.log(`· шея при посадке ${(this.neck * 57.3).toFixed(0)}°`);
    }
    // начал крутиться за ботом: доворот гаснет сам
    if (this.neck && Math.abs(wrap(d.yaw - this.seatYaw)) > 0.06) this.neck = 0;
  }
  dispose() {
    this.bot.removeListener("physicsTick", this.onTick);
    this.bot.removeListener("forcedMove", this.onForced);
    this.bot.removeListener("entitySwingArm", this._swing);
    this.bot.removeListener("health", this._health);
    this.bot.removeListener("death", this._death);
    this.bot._client.removeListener("damage_event", this._damage);
    this.bot._client.removeListener("block_change", this._change);
    this.bot._client.removeListener("multi_block_change", this._changes);
    this.stop();
  }

  damageName(id) {
    const r = this.bot.registry;
    return r.damageTypes?.[id]?.name || (this.bot.damageNames || [])[id] || `тип${id}`;
  }

  // ---------- такт ----------
  async tick(n = 1) {
    this.looks = 0;
    for (let i = 0; i < n; i += 1) {
      await new Promise((res) => {
        const done = () => {
          clearTimeout(t);
          this.bot.removeListener("physicsTick", done);
          res();
        };
        const t = setTimeout(done, 250); // мир не грузится — не висим
        this.bot.once("physicsTick", done);
      });
      if (this.dead) throw new Interrupt("death");
      if (this.guard) this.guard();
    }
  }
  // Кусок без прерываний: короткие действия, которые нельзя бросать на полпути.
  async calm(fn) {
    const g = this.guard;
    this.guard = null;
    try {
      return await fn();
    } finally {
      this.guard = g;
    }
  }

  // Журнал: кто из эндерменов разозлился и куда мы в этот миг смотрели.
  noteAnger() {
    this.angry = this.angry || new Map();
    this.mine = this.mine || new Set();
    const dir = dirOf(this.bot.entity.yaw, this.bot.entity.pitch);
    this.dirs = [{ q: dir, t: this.ticks, w: this.doing }, ...(this.dirs || [])].slice(0, 30);
    for (const e of this.ents(/^enderman$/)) {
      const mad = !!this.meta(e, "creepy", false);
      if (mad && !this.angry.get(e.id)) {
        const v = e.position.offset(0, ENDERMAN_EYE, 0).minus(this.eye);
        const d = v.norm();
        const seen = this.dirs.map((r) => ({ ...r, a: Math.acos(Math.max(-1, Math.min(1, v.dot(r.q) / d))) * 57.3 })).sort((x, y) => x.a - y.a)[0];
        const lim = Math.acos(1 - 0.025 / Math.max(d, 0.03)) * 57.3;
        // разозлиться он мог и на дракона (крыло, дыхание): наш — только тот, кому мы смотрели в глаза
        if (seen.a < lim * 1.6 && this.ticks - seen.t < 14) this.mine.add(e.id);
        this.anger = (this.anger || 0) + 1;
        if (process.env.END_DEBUG || this.mine.has(e.id)) this.log(`эндермен ${e.id} разозлился${this.mine.has(e.id) ? " на нас" : ""}: d=${d.toFixed(1)} ближе всего взгляд был на ${seen.a.toFixed(1)}° от глаз ${this.ticks - seen.t} тактов назад (порог ${lim.toFixed(1)}°), занят: ${seen.w || "?"} -> ${this.doing || "?"}; удар ${this.ticks - this.lastHit} тактов назад`);
      }
      if (!mad) this.mine.delete(e.id);
      else if (!this.mine.has(e.id)) {
        // злой на дракона тоже бежит к середине острова, мимо нас; наш смотрит на нас, а дракон в другой стороне
        const d = e.position.distanceTo(this.pos);
        const was = this.enderD?.get(e.id);
        const look = e.headYaw ?? e.yaw;
        const side = (p) => Math.abs(Math.atan2(Math.sin(Math.atan2(-(p.x - e.position.x), -(p.z - e.position.z)) - look), Math.cos(Math.atan2(-(p.x - e.position.x), -(p.z - e.position.z)) - look)));
        const dr = this.ents(/^ender_dragon$/)[0];
        const ours = side(this.pos) < 0.35 && (!dr || side(dr.position) > 0.6);
        const n = ours && d < 6 ? (this.faced.get(e.id) || 0) + 1 : 0;
        this.faced.set(e.id, n);
        if ((n >= 6 && was != null && was - d > 0.05) || (d < 2 && n >= 3)) this.mine.add(e.id);
      }
      (this.enderD ||= new Map()).set(e.id, e.position.distanceTo(this.pos));
      this.angry.set(e.id, mad);
    }
  }

  get pos() {
    return this.bot.entity.position;
  }
  get eye() {
    return this.pos.offset(0, this.bot.entity.eyeHeight || EYE, 0);
  }
  get cell() {
    return cellOf(this.pos);
  }
  ents(re) {
    // сторож: цикл, который столько раз осмотрелся и не отдал ни одного такта, запер бы весь процесс
    if ((this.looks = (this.looks || 0) + 1) > 30000) {
      this.looks = 0;
      throw new Interrupt("цикл", { note: new Error().stack.split("\n").slice(2, 6).map((l) => l.trim().replace(/\(?file:.*\//, "(")).join(" < ") });
    }
    return Object.values(this.bot.entities).filter((e) => e !== this.bot.entity && e.position && re.test(e.name || ""));
  }
  meta(e, name, dflt = null) {
    const keys = this.bot.registry.entitiesByName[e.name]?.metadataKeys;
    const i = keys ? keys.indexOf(name) : -1;
    const v = i >= 0 ? e.metadata?.[i] : undefined;
    return v === undefined ? dflt : v;
  }

  // ---------- кто вокруг ----------
  dragon() {
    const e = this.ents(/^ender_dragon$/)[0];
    if (!e) return null;
    const phase = this.meta(e, "phase", e.metadata?.[16] ?? 0);
    return { e, id: e.id, pos: e.position, yaw: e.yaw, neck: this.neck || 0, phase, hp: this.meta(e, "health", 200), sitting: isSitting(phase) };
  }
  // Где дракон будет через k тактов: средняя скорость последних тактов плюс поворот.
  dragonAhead(k) {
    const h = this.trail.filter((r) => this.ticks - r.t <= 13);
    const d = this.dragon();
    if (!d) return null;
    if (h.length < 3) return d.pos.clone();
    const a = h[0];
    const m = h[h.length >> 1];
    const z = h.at(-1);
    const v1 = m.p.minus(a.p).scaled(1 / Math.max(1, m.t - a.t));
    const v2 = z.p.minus(m.p).scaled(1 / Math.max(1, z.t - m.t));
    const dt = Math.max(1, (z.t - a.t) / 2);
    let turn = (Math.atan2(v2.z, v2.x) - Math.atan2(v1.z, v1.x)) / dt;
    if (Math.abs(turn * dt) > Math.PI) turn -= (Math.sign(turn) * 2 * Math.PI) / dt;
    turn = Math.max(-0.08, Math.min(0.08, turn));
    const p = z.p.clone();
    let a0 = Math.atan2(v2.z, v2.x) + (turn * dt) / 2;
    const sp = Math.hypot(v2.x, v2.z);
    const n = k + (this.ticks - z.t);
    for (let i = 0; i < n; i += 1) {
      a0 += turn;
      p.x += Math.cos(a0) * sp;
      p.z += Math.sin(a0) * sp;
      p.y += v2.y;
    }
    return p;
  }
  // Где сядет дракон, который уже снижается: за сотню тактов ошибка в угле пара градусов.
  landing(topY) {
    const g = this.glide;
    if (!g || g.length < 5) return null;
    if (this._land?.n === g.length && this._land.g === g) return this._land.p;
    const p = predictLanding(g, { x: 0.5, y: topY, z: 0.5 });
    this._land = { n: g.length, g, p };
    return p;
  }
  // Дракон ещё докручивается после посадки: место у головы считать рано.
  spinning() {
    if (this.sees === false) return false;
    const y = this.yaws || [];
    if (y.length < 6 || this.ticks - (this.phaseAt ?? 0) < 8) return true;
    const a = y[0] - y[5];
    return Math.abs(Math.atan2(Math.sin(a), Math.cos(a))) > 0.17;
  }
  // Сколько тактов до выдоха: осмотр 25, рёв 40, облако появляется на 10-м такте.
  toFlame() {
    if (this.sees === false) return 999;
    const el = this.ticks - (this.phaseAt ?? this.ticks);
    if (this.phase === PHASE.SCAN) return 75 - el;
    if (this.phase === PHASE.ROAR) return 50 - el;
    return this.phase === PHASE.FLAME ? 10 - el : 999;
  }
  crystals() {
    return this.ents(/^end(er)?_crystal$/);
  }
  clouds() {
    return this.ents(/^area_effect_cloud$/).map((e) => ({ x: e.position.x, y: e.position.y, z: e.position.z, r: Number(this.meta(e, "radius", 3)) || 3, e }));
  }
  // Куда вот-вот упадёт огненный шар или только что упал.
  hotSpots() {
    for (const [id, h] of this.hot) if (h.until < this.ticks) this.hot.delete(id);
    return [...this.hot.values()];
  }
  angryEndermen(maxD = 24) {
    return this.ents(/^enderman$/)
      // «stared_at» — ещё не злость: взгляд короче 5 тактов прощается, злой только «creepy»
      .filter((e) => this.meta(e, "creepy", false) && this.mine?.has(e.id) && e.position.distanceTo(this.pos) < maxD)
      .sort((a, b) => a.position.distanceTo(this.pos) - b.position.distanceTo(this.pos));
  }

  // ---------- взгляд ----------
  gazeBad(yaw, pitch, k) {
    const d = dirOf(yaw, pitch);
    const eye = this.eye;
    for (const e of this.ents(/^enderman$/)) {
      if (e.position.distanceTo(eye) > 66) continue;
      if (this.meta(e, "creepy", false)) continue; // уже злой, терять нечего
      if (staresAt(eye, d, e.position, k)) return e;
    }
    return null;
  }
  // Взгляд для ходьбы: направление важно только по горизонтали, наклон выбираем безопасный.
  face(yaw, prefer = -0.45) {
    for (const p of [prefer, prefer - 0.25, prefer - 0.5, prefer + 0.25, -1.3, 0.9]) {
      if (!this.gazeBad(yaw, p)) {
        this.bot.look(yaw, p, true);
        return true;
      }
    }
    this.bot.look(yaw, -1.4, true);
    return false;
  }
  lookAtPoint(p) {
    const a = anglesTo(this.eye, p);
    this.bot.look(a.yaw, a.pitch, true);
    return a;
  }

  // ---------- инвентарь ----------
  items() {
    return this.bot.inventory.items();
  }
  count(re) {
    const off = this.bot.inventory.slots[45];
    return this.items().concat(off ? [off] : []).filter((i) => re.test(i.name)).reduce((s, i) => s + i.count, 0);
  }
  find(re) {
    return this.items().find((i) => re.test(i.name));
  }
  async hold(re) {
    const h = this.bot.heldItem;
    if (h && re.test(h.name)) return true;
    const it = this.find(re);
    if (!it) return false;
    await this.limit(this.bot.equip(it, "hand"), 700);
    return !!this.bot.heldItem && re.test(this.bot.heldItem.name);
  }
  // Вызов библиотеки, который может зависнуть: ждём не дольше ms и не падаем.
  async limit(promise, ms) {
    let t;
    await Promise.race([Promise.resolve(promise).catch(() => {}), new Promise((r) => (t = setTimeout(r, ms)))]);
    clearTimeout(t);
  }
  weapon() {
    for (const m of ["netherite", "diamond", "iron", "stone", "golden", "wooden"]) {
      const s = this.items().filter((i) => i.name === `${m}_sword`).sort((a, q) => this.usesLeft(q) - this.usesLeft(a))[0];
      if (s) return s;
    }
    return this.find(/_axe$/);
  }
  blockItem({ sturdy = false } = {}) {
    const all = this.items().filter((i) => FILL.test(i.name));
    return (sturdy && all.find((i) => STURDY.test(i.name))) || all.sort((a, b) => b.count - a.count)[0] || null;
  }
  hasShield() {
    return this.bot.inventory.slots[45]?.name === "shield";
  }
  blocks() {
    return this.items().filter((i) => FILL.test(i.name)).reduce((s, i) => s + i.count, 0);
  }
  foodItem() {
    for (const n of FOOD) {
      const f = this.items().find((i) => i.name === n);
      if (f) return f;
    }
    return null;
  }
  async dress() {
    for (const [slot, re] of [["head", /_helmet$/], ["torso", /_chestplate$/], ["legs", /_leggings$/], ["feet", /_boots$/]]) {
      if (this.bot.inventory.slots[this.bot.getEquipmentDestSlot(slot)]) continue;
      const it = this.find(re);
      if (it) await this.bot.equip(it, slot).catch(() => {});
    }
    if (!this.bot.inventory.slots[45]) {
      const s = this.find(/^shield$/);
      if (s) await this.bot.equip(s, "off-hand").catch(() => {});
    }
  }

  // ---------- еда ----------
  needFood() {
    if (this.bot.food >= 20 || !this.foodItem()) return false;
    // еды мало, а в Краю её взять негде: тратим только на лечение и когда уже не побежать
    const few = this.items().filter((i) => FOOD.includes(i.name)).reduce((n, i) => n + i.count, 0) < 8;
    return few ? (this.bot.health < 14 && this.bot.food < 18) || this.bot.food <= 7 : this.bot.health < 19 || this.bot.food <= 14;
  }
  async eat() {
    const f = this.foodItem();
    if (!f || this.bot.food >= 20) return false;
    this.stop();
    if (!(await this.hold(new RegExp(`^${f.name}$`)))) return false;
    const before = this.bot.food;
    this.face(this.bot.entity.yaw);
    this.bot.activateItem();
    try {
      for (let i = 0; i < 40; i += 1) {
        await this.tick();
        if (this.bot.food > before) return true;
      }
    } finally {
      this.bot.deactivateItem();
    }
    return false;
  }

  // ---------- движение ----------
  stop() {
    for (const c of ["forward", "back", "left", "right", "jump", "sprint", "sneak"]) this.bot.setControlState(c, false);
  }
  steer(to, { sprint = true, jump = false } = {}) {
    const p = this.pos;
    this.face(Math.atan2(-(to.x - p.x), -(to.z - p.z)));
    this.bot.setControlState("forward", true);
    this.bot.setControlState("sprint", sprint);
    this.bot.setControlState("jump", jump);
  }

  // Опасные места: облака дыхания, край острова, места эндерменов.
  cellCost(x, y, z) {
    let c = 0;
    const p = { x: x + 0.5, y, z: z + 0.5 };
    for (const k of this._hz || []) if (inCloud(p, k, 0.8)) c += 25;
    for (const e of this._em || []) {
      const d = Math.hypot(e.x - p.x, e.z - p.z);
      if (d < 2.5 && Math.abs(e.y - y) < 3) c += (2.6 - d) * 4;
    }
    // середина острова — место посадки: без нужды туда не заходим
    if (this.keepOut && Math.hypot(p.x - 0.5, p.z - 0.5) < 11.5) c += this.keepOut;
    if (this._dz) {
      const me = grow(playerBox(p), 0.25);
      if (this._dz.bite.some((b) => overlap(b, me))) c += 60;
      if (this._dz.push.some((b) => overlap(b, me))) c += 40;
    }
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) if (this.w.drop(x + dx, y, z + dz) >= 6) c += 3;
    return c;
  }
  hazards() {
    this._hz = this.clouds().concat(this.hotSpots().flatMap((h) => [h, { ...h, y: h.y + 1 }, { ...h, y: h.y - 1 }]));
    this._em = this.ents(/^enderman$/).map((e) => e.position);
    const d = this.dragon();
    this._dz = d?.sitting ? contactZones(dragonParts(d.pos, d.yaw, true, d.neck)) : null;
  }

  startCell() {
    const c = this.cell;
    if (this.w.solid(c.x, c.y - 1, c.z)) return c;
    // стоим на краю блока: опора в соседней клетке
    for (const [dx, dz] of [[0.31, 0], [-0.31, 0], [0, 0.31], [0, -0.31], [0.31, 0.31], [-0.31, 0.31], [0.31, -0.31], [-0.31, -0.31]]) {
      const q = cellOf(this.pos.offset(dx, 0, dz));
      if (this.w.solid(q.x, q.y - 1, q.z) && this.w.open(q.x, q.y, q.z)) return q;
    }
    return c;
  }

  /**
   * Идти, пока goal(x,y,z) не истинно для клетки ног. until() — досрочный успех.
   * Возвращает true, если дошёл.
   */
  async go(goal, h, { dig = true, place = true, maxTicks = 600, until = null, sprint = true, limit = 6000, cost = null } = {}) {
    const t0 = this.ticks;
    let fails = 0;
    while (this.ticks - t0 < maxTicks) {
      if (until?.()) {
        this.stop();
        return true;
      }
      for (let i = 0; i < 20 && !this.bot.entity.onGround; i += 1) await this.tick();
      const s = this.startCell();
      if (goal(s.x, s.y, s.z)) {
        this.stop();
        return true;
      }
      this.hazards();
      const keep = place ? Math.max(0, this.blocks() - 2) : 0;
      const r = findPath(this.w, s, goal, h, { dig, place: keep, cost: cost || ((x, y, z) => this.cellCost(x, y, z)), limit });
      if (process.env.END_DEBUG && (!r.done || fails)) this.log(`· путь: готов=${r.done} шагов=${r.path.length} раскрыто=${r.expanded} срывов=${fails} из ${s} ${r.path[0] ? JSON.stringify(r.path[0]) : ""}`);
      if (!r.path.length) {
        fails += 1;
        this.stop();
        if (fails > 3) return false;
        await this.tick(5);
        continue;
      }
      const t1 = this.ticks;
      const ok = await this.follow(r.path, { until, sprint, budget: Math.min(maxTicks - (this.ticks - t0), r.done ? 400 : 160) });
      if (!ok) {
        fails += 1;
        if (fails > 6) {
          this.stop();
          return false;
        }
      } else if (r.done) fails = 0;
      else if (r.path.length < 2) fails += 1;
      if (this.ticks === t1) await this.tick();
    }
    this.stop();
    return false;
  }
  near(x, y, z, r = 1.5, opts = {}) {
    return this.go((a, b, c) => Math.hypot(a + 0.5 - x, c + 0.5 - z) <= r && (y == null || Math.abs(b - y) <= 2), (a, b, c) => Math.hypot(a + 0.5 - x, c + 0.5 - z) + (y == null ? 0 : Math.abs(b - y) * 0.7), opts);
  }

  async follow(path, { until = null, sprint = true, budget = 400 } = {}) {
    let i = 0;
    const pulls0 = this.pulls || 0;
    let stuck = 0;
    let lastP = this.pos.clone();
    const t0 = this.ticks;
    while (i < path.length) {
      if (until?.()) return true;
      if (this.ticks - t0 > budget) return false;
      const n = path[i];
      if (n.digs) {
        this.stop();
        for (const [x, y, z] of n.digs) if (!this.w.open(x, y, z) && !(await this.dig(x, y, z))) return false;
      }
      if (n.put && !this.w.solid(...n.put)) {
        if (!(await this.bridge(n))) return false;
      }
      if (n.kind !== "up" && !this.w.solid(n.x, n.y - 1, n.z)) return false; // мир изменился под маршрутом
      // срезаем по прямой на ровных местах
      let j = i;
      if (!n.digs && !n.put && Math.abs(this.pos.y - n.y) < 0.1) {
        while (j + 1 < path.length && j - i < 12 && path[j + 1].y === n.y && !path[j + 1].digs && !path[j + 1].put && straightOk(this.w, this.pos, { x: path[j + 1].x + 0.5, z: path[j + 1].z + 0.5 }, n.y)) j += 1;
        i = j;
      }
      const t = path[i];
      const target = new Vec3(t.x + 0.5, t.y, t.z + 0.5);
      const d = Math.hypot(target.x - this.pos.x, target.z - this.pos.z);
      const last = i === path.length - 1;
      const next = path[i + 1];
      const careful = !!(t.put || next?.put || next?.digs);
      if (d < (last || careful ? 0.25 : 0.45) && Math.abs(this.pos.y - t.y) < 0.6 && (this.bot.entity.onGround || !careful)) {
        i += 1;
        if (last || careful) this.stop();
        continue;
      }
      const up = t.y > this.pos.y + 0.55;
      const jump = up && d < 1.6 && this.bot.entity.onGround;
      const slow = careful || (last && d < 1.2);
      this.steer(target, { sprint: sprint && !slow && !up, jump });
      // крадучись с края не сойти: вниз шагаем в полный рост
      if (slow && d < 0.7 && t.y > this.pos.y - 0.4) this.bot.setControlState("sneak", true);
      else this.bot.setControlState("sneak", false);
      await this.tick();
      if (this.pos.distanceTo(lastP) < 0.03) stuck += 1;
      else stuck = Math.max(0, stuck - 1);
      lastP = this.pos.clone();
      if (stuck > 14) {
        // упёрлись: прыжок в сторону цели, потом новый путь
        if (process.env.END_DEBUG) this.log(`· застрял в ${this.pos.x.toFixed(2)},${this.pos.y.toFixed(2)},${this.pos.z.toFixed(2)} по пути в ${t.x},${t.y},${t.z} ${t.kind || ""}; возвратов сервера ${this.pulls || 0}, скорость ${this.bot.entity.velocity}, на земле ${this.bot.entity.onGround}; там ${[0, 1, 2].map((k) => this.w.name(t.x, t.y + k, t.z)).join("/")}, нажато ${Object.entries(this.bot.controlState).filter(([, v]) => v).map(([k]) => k).join("+")}, взгляд ${this.bot.entity.yaw.toFixed(2)}/${this.bot.entity.pitch.toFixed(2)}`);
        if ((this.pulls || 0) - pulls0 > 8) await this.resync(t);
        this.bot.setControlState("jump", true);
        await this.tick(4);
        this.stop();
        return false;
      }
      if (this.pos.y < t.y - 2.5 && !this.bot.entity.onGround) return false;
    }
    return true;
  }

  // ---------- блоки ----------
  // Чем этот блок ломается быстрее всего; any — подойдёт и топор (доски, брёвна).
  digger(block, any) {
    const good = this.items().filter((i) => (any ? /_(pickaxe|axe|shovel)$/ : /_pickaxe$/).test(i.name) && this.usesLeft(i) > 2);
    let best = null;
    for (const i of good) {
      const t = block.digTime(i.type, false, false, false, [], {});
      if (!best || t < best.t - 1 || (t < best.t + 1 && this.usesLeft(i) < this.usesLeft(best.i))) best = { i, t };
    }
    return best?.i || null;
  }
  // Полная сумка не принимает ни добытый камень, ни сделанный меч. В Краю хлам уже не пригодится.
  async clearBag(free = 8) {
    const USEFUL = /_(sword|pickaxe|axe|helmet|chestplate|leggings|boots|planks|log|stem|ingot)$|^(shield|bow|arrow|stick|string|coal|charcoal|raw_iron|furnace|crafting_table|water_bucket|ender_pearl|golden_apple|enchanted_golden_apple)$/;
    const junk = this.items().filter((i) => !FOOD.includes(i.name) && !FILL.test(i.name) && (!USEFUL.test(i.name) || this.usesLeft(i) <= 2));
    for (const i of junk) {
      if (this.bot.inventory.emptySlotCount() >= free) break;
      await this.limit(this.bot.tossStack(i), 700);
      await this.tick();
    }
    return junk.length;
  }
  /**
   * Сервер тянет назад, а у нас там пусто: наша карта разошлась с его. На щелчок по блоку он всегда отвечает
   * настоящим состоянием этого блока и соседнего, поэтому прощёлкиваем мечом клетки вокруг.
   */
  async resync(t) {
    const w = this.weapon();
    if (w) await this.hold(new RegExp(`^${w.name}$`));
    if (FILL.test(this.bot.heldItem?.name || "")) return;
    const c = this.cell;
    const cells = new Map();
    for (const q of [c, t]) for (let dx = -1; dx <= 1; dx += 1) for (let dz = -1; dz <= 1; dz += 1) for (const dy of [0, 2]) cells.set(`${q.x + dx},${q.y + dy},${q.z + dz}`, new Vec3(q.x + dx, q.y + dy, q.z + dz));
    let n = 0;
    for (const location of cells.values()) {
      if (location.distanceTo(this.pos) > 4) continue;
      this.bot._client.write("block_place", { location, direction: 1, hand: 0, heldItem: undefined, cursorX: 0.5, cursorY: 1, cursorZ: 0.5, insideBlock: false, sequence: this.bot._nextSequence?.() ?? 0, worldBorderHit: false });
      if ((n += 1) % 6 === 0) await this.tick();
    }
    await this.tick(6);
    if (process.env.END_DEBUG) this.log(`· сверил блоки с сервером: ${n}`);
  }
  usesPick() {
    return this.items().filter((i) => /_pickaxe$/.test(i.name)).reduce((s, i) => s + this.usesLeft(i), 0);
  }
  usesLeft(i) {
    const max = this.bot.registry.itemsByName[i.name]?.maxDurability;
    return max ? max - (i.durabilityUsed || 0) : Infinity;
  }
  async dig(x, y, z, { maxTicks = 200, any = false } = {}) {
    const b = this.bot.blockAt(new Vec3(x, y, z));
    if (!b || this.w.open(x, y, z)) return true;
    const pick = this.digger(b, any);
    if (pick && this.bot.heldItem !== pick) await this.limit(this.bot.equip(pick, "hand"), 700);
    let done = false;
    const c = b.position.offset(0.5, 0.5, 0.5);
    this.lookAtPoint(c);
    const key = `${x},${y},${z}`;
    this.told.delete(key);
    const was = b.stateId;
    // Библиотека убирает блок у себя, не дожидаясь сервера. Если сервер тогда не согласен, перед ботом
    // остаётся невидимая стена. Поэтому блок возвращаем и ждём слова сервера.
    const p = this.bot.dig(b, "ignore").then(
      () => {
        done = true;
        if (!this.told.has(key)) this.bot.world.setBlockStateId(b.position, was);
      },
      () => (done = true)
    );
    try {
      for (let i = 0; i < maxTicks && !done; i += 1) await this.tick();
    } finally {
      if (!done) this.bot.stopDigging();
      void p;
    }
    // отложенный слом сервер доводит сам, когда досчитает свои такты
    for (let i = 0; i < 30 && !this.w.open(x, y, z); i += 1) await this.tick();
    if (!this.w.open(x, y, z)) this.log(`· сервер не дал сломать ${b.name} в ${key}`);
    return this.w.open(x, y, z);
  }

  // Поставить блок в клетку, опираясь на соседа, чья грань видна из глаз.
  async put(x, y, z, { sturdy = false, item = null } = {}) {
    if (!this.w.open(x, y, z)) return true;
    const it = item || this.blockItem({ sturdy });
    if (!it) return false;
    if (!(await this.hold(new RegExp(`^${it.name}$`)))) return false;
    const ref = this.refFace(x, y, z);
    if (!ref) return false;
    const { base, face, at } = ref;
    this.lookAtPoint(at);
    await this.tick();
    const block = this.bot.blockAt(base);
    await this.bot._genericPlace(block, face, { swingArm: "right", forceLook: "ignore", delta: at.minus(base) }).catch(() => {});
    for (let i = 0; i < 8; i += 1) {
      await this.tick();
      if (!this.w.open(x, y, z)) return true;
    }
    return false;
  }
  // Столб под собой: n прыжков с блоком под ноги. С высоты 3 эндермен (рост 2.9) уже не достаёт.
  async pillar(n, { sturdy = true, until = null } = {}) {
    for (let k = 0; k < n; k += 1) {
      if (until?.()) return false;
      const it = this.blockItem({ sturdy });
      if (!it || !(await this.hold(new RegExp(`^${it.name}$`)))) return false;
      this.stop();
      for (let i = 0; i < 12 && !this.bot.entity.onGround; i += 1) await this.tick();
      const c = this.startCell();
      if (!this.w.open(c.x, c.y + 2, c.z) || !this.w.full(c.x, c.y - 1, c.z)) return false;
      // встать в середину клетки, иначе блок не поставится
      for (let i = 0; i < 12 && Math.hypot(this.pos.x - c.x - 0.5, this.pos.z - c.z - 0.5) > 0.18; i += 1) {
        this.steer({ x: c.x + 0.5, z: c.z + 0.5 }, { sprint: false });
        this.bot.setControlState("sneak", true);
        await this.tick();
      }
      this.stop();
      const y0 = c.y;
      this.bot.look(this.bot.entity.yaw, -Math.PI / 2 + 0.01, true);
      this.bot.setControlState("jump", true);
      let ok = false;
      try {
        for (let i = 0; i < 12; i += 1) {
          await this.tick();
          if (i > 1) this.bot.setControlState("jump", false);
          if (this.pos.y - y0 >= 1.02) {
            const base = this.bot.blockAt(new Vec3(c.x, y0 - 1, c.z));
            await this.bot._genericPlace(base, new Vec3(0, 1, 0), { swingArm: "right", forceLook: "ignore" }).catch(() => {});
            ok = true;
            break;
          }
        }
      } finally {
        this.bot.setControlState("jump", false);
      }
      for (let i = 0; i < 14 && !(this.bot.entity.onGround && i > 2); i += 1) await this.tick();
      if (!ok || this.pos.y < y0 + 0.9) {
        if (this._pf > 2) {
          this._pf = 0;
          return false;
        }
        this._pf = (this._pf || 0) + 1;
        k -= 1;
      } else this._pf = 0;
    }
    return true;
  }
  refFace(x, y, z, eye = this.eye) {
    let best = null;
    for (const [dx, dy, dz] of [[0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0]]) {
      const bx = x + dx;
      const by = y + dy;
      const bz = z + dz;
      if (!this.w.full(bx, by, bz)) continue;
      const face = new Vec3(-dx, -dy, -dz);
      // точка на грани, чуть сдвинутая к глазам
      for (const [u, v] of [[0.5, 0.5], [0.5, 0.2], [0.5, 0.8], [0.2, 0.5], [0.8, 0.5]]) {
        const at = new Vec3(bx, by, bz).plus(dx ? new Vec3(face.x > 0 ? 1 : 0, u, v) : dy ? new Vec3(u, face.y > 0 ? 1 : 0, v) : new Vec3(u, v, face.z > 0 ? 1 : 0));
        const to = at.minus(eye);
        const d = to.norm();
        if (d > 4.4) continue;
        if (to.dot(face) >= -0.01) continue; // грань с обратной стороны
        const block = this.w.hit(eye, at.plus(face.scaled(0.03)));
        if (block) continue;
        if (!best || d < best.d) best = { base: new Vec3(bx, by, bz), face, at, d };
      }
    }
    return best;
  }
  // Мост: подойти крадучись к краю, чтобы была видна боковая грань, и поставить блок.
  async bridge(n) {
    const [px, py, pz] = n.put;
    const c = this.startCell();
    const dir = new Vec3(Math.sign(px - c.x), 0, Math.sign(pz - c.z));
    const edge = new Vec3(c.x + 0.5 + dir.x * 0.76, c.y, c.z + 0.5 + dir.z * 0.76);
    this.stop();
    this.bot.setControlState("sneak", true);
    try {
      for (let i = 0; i < 40; i += 1) {
        const d = (edge.x - this.pos.x) * dir.x + (edge.z - this.pos.z) * dir.z;
        if (this.refFace(px, py, pz)) break;
        if (d <= 0.02) break;
        this.steer(edge, { sprint: false });
        this.bot.setControlState("sneak", true);
        await this.tick();
      }
      this.bot.setControlState("forward", false);
      await this.tick(2);
      for (let k = 0; k < 3; k += 1) if (await this.put(px, py, pz)) return true;
      return false;
    } finally {
      this.stop();
    }
  }

  // ---------- меч ----------
  cooldown() {
    const w = this.bot.heldItem?.name || "";
    return /_sword$/.test(w) ? 13 : /(iron|stone)_axe$/.test(w) ? 23 : /_axe$/.test(w) ? 21 : 6;
  }
  ready() {
    return this.ticks - this.lastHit >= this.cooldown();
  }
  strike(id) {
    this.bot._client.write("use_entity", { target: id, mouse: 1, sneaking: this.bot.getControlState("sneak") });
    this.bot.swingArm();
    this.lastHit = this.ticks;
    if (this.bot.entities[id]?.name === "enderman") this.mine?.add(id);
  }

  // ---------- лук ----------
  arrows() {
    return this.count(/^(arrow|spectral_arrow|tipped_arrow)$/);
  }
  hasBow() {
    return !!this.find(/^bow$/) && this.arrows() > 0;
  }
  // Углы, при которых стрела из точки глаз долетает до цели и ни во что не упирается.
  solveShot(eye, target, { passBars = null, maxT = 130, lob = true } = {}) {
    const d = target.minus(eye);
    const D = Math.hypot(d.x, d.z);
    const yaw = Math.atan2(-d.x, -d.z);
    const out = [];
    for (const s of solvePitch(D, d.y + 0.1)) {
      if (s.t > maxT || (!lob && s.t > 45)) continue;
      const pts = flightPath(eye, yaw, s.pitch, s.t);
      let blocked = null;
      for (let i = 0; i + 1 < pts.length && !blocked; i += 1) {
        const last = i + 2 >= pts.length;
        const b = last ? target : pts[i + 1];
        blocked = this.w.hit(pts[i], b, { ignore: passBars });
      }
      // касание самого последнего блока у цели (пьедестал) не помеха, если цель уже достигнута
      if (blocked && blocked.at.distanceTo(target) > 0.9) continue;
      out.push({ yaw, pitch: s.pitch, t: s.t, slope: s.slope, D });
    }
    return out.sort((a, b) => a.t - b.t);
  }

  // Один выстрел. aim(ticksToRelease) -> {yaw,pitch,t} пересчитывается на каждом такте натяга.
  async shoot(aim, { draw = 22, move = null } = {}) {
    if (!(await this.hold(/^bow$/))) return false;
    if (!move) this.stop();
    let a = aim(draw);
    if (!a) return false;
    this.face(a.yaw, a.pitch);
    this.bot.activateItem();
    let released = false;
    try {
      for (let i = 0; i < draw + 14; i += 1) {
        await this.tick();
        a = aim(Math.max(0, draw - i));
        if (!a) return false;
        const bad = this.gazeBad(a.yaw, a.pitch, 0.05);
        if (bad) this.face(a.yaw, a.pitch - 0.3);
        else this.bot.look(a.yaw, a.pitch, true);
        if (i >= draw && !bad) {
          await this.tick(); // взгляд должен уйти на сервер раньше, чем тетива
          this.bot.deactivateItem();
          released = true;
          return a;
        }
      }
      return false;
    } finally {
      if (!released) {
        // сбросить натяг без выстрела: смена предмета
        const other = this.weapon();
        if (other) await this.bot.equip(other, "hand").catch(() => {});
        this.bot.usingHeldItem = false;
      }
    }
  }

  // ---------- угрозы ----------
  cloudHere(margin = 0.4) {
    return this.clouds().find((c) => inCloud(this.pos, c, margin)) || null;
  }
  // Дракон вот-вот заденет: зоны касания с опережением на несколько тактов.
  dragonNear(ahead = 8, pad = 0.6) {
    const d = this.dragon();
    if (!d || d.sitting || d.phase === PHASE.DYING) return null;
    if (d.pos.distanceTo(this.pos) > 45) return null;
    const me = grow(playerBox(this.pos), pad);
    for (const k of [0, ahead / 2, ahead]) {
      const at = this.dragonAhead(k);
      const z = contactZones(dragonParts(at, d.yaw, false, d.neck));
      if (z.bite.some((b) => overlap(b, me)) || z.push.some((b) => overlap(b, me))) return d;
    }
    return null;
  }
}
