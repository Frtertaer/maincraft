/**
 * Подставной Paper: кинематический мир с той же семантикой кадра, что у плагина (DirectorHost.java), — без сервера.
 *
 * engage — идти к стримеру и бить (дальний бой), move — идти к точке, hold — стоять, windup — стоять и предупреждать,
 * lunge — рывок с одним ударом (только после 10 тиков предупреждения, как StrikeGuard). События mob_hurt, mob_died и
 * bot_hurt уходят в ack кадра. Нужен тестам живого Директора и его прогреву перед показом (warmup.js).
 */
import { CELL } from "./terrain.js";

const WINDUP_TICKS = 10;
const STRIKE_WINDOW = 20;
const HIT_COOLDOWN = 20;
const REACH = 1.6;
const STEP = 0.12;
const HIT = 1.5;
const NOT_MELEE = new Set(["skeleton", "pillager", "witch", "creeper"]);
const FLAG_DIRECTOR = 16;

/** Байты → base64 (как в JSON плагина) без Buffer: модуль работает и в браузере. */
function toBase64(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return globalThis.btoa(s);
}

/**
 * Срез как у TerrainSlice.toJson(): cls(x, z) → класс клетки (CELL), floor(x, z) → высота пола в мире.
 * @param {{x0: number, z0: number, w?: number, d?: number, refY?: number, cls?: (x: number, z: number) => number, floor?: (x: number, z: number) => number}} o
 */
export function encodeSlice({ x0, z0, w = 112, d = 112, refY = 64, cls = () => CELL.floor, floor = () => refY }) {
  const c = new Uint8Array(w * d);
  const dy = new Int8Array(w * d);
  let reached = 0;
  for (let gz = 0; gz < d; gz++) {
    for (let gx = 0; gx < w; gx++) {
      const i = gz * w + gx;
      c[i] = cls(x0 + gx, z0 + gz);
      if (c[i] <= CELL.lava) {
        dy[i] = floor(x0 + gx, z0 + gz) - refY;
        reached++;
      }
    }
  }
  return { x0, z0, w, d, y: refY, reached, cls: toBase64(c), dy: toBase64(new Uint8Array(dy.buffer)) };
}

export class StandInPaper {
  /**
   * @param {object} [o]
   * @param {((x: number, z: number) => boolean)|null} [o.wall] стена в блоке: в ней не появляются и сквозь неё не ходят
   * @param {boolean} [o.immortal] здоровье стримера не убывает
   * @param {object|null} [o.senses] состояние стримера в ack (плагин M16) или null (старый плагин)
   * @param {boolean} [o.keepFrames] складывать кадры Директора в frames
   */
  constructor({ wall = null, immortal = true, senses = null, keepFrames = false } = {}) {
    this.tick = 0;
    this.wall = wall;
    this.immortal = immortal;
    this.senses = senses;
    this.keepFrames = keepFrames;
    this.nextId = 1000;
    this.streamer = { id: 1, type: "player", x: 0.5, y: 64, z: 0.5, yaw: 0, hp: 20, maxHp: 20, flags: 0 };
    this.mobs = new Map();
    this.hidden = new Set(); // в мире есть, но в снимок не попадают (дальше радиуса моста)
    this.events = [];
    // что прошло через «плагин» — для проверок
    this.frames = [];
    this.spawnedKinds = {};
    this.labels = new Map();
    this.modes = {};
    this.abilities = [];
    this.allowed = 0; // ближних ударов после честного предупреждения
    this.refused = 0; // ударов без предупреждения — не нанесены
  }

  /** Снимок мира, как у моста: id → сущность. */
  entities() {
    const m = new Map([[1, { ...this.streamer }]]);
    for (const e of this.mobs.values()) {
      if (!this.hidden.has(e.id)) m.set(e.id, { id: e.id, type: e.kind, x: e.x, y: e.y, z: e.z, yaw: 0, hp: e.hp, maxHp: e.maxHp, flags: FLAG_DIRECTOR });
    }
    return m;
  }

  blocked(x, z) {
    return !!this.wall && this.wall(Math.floor(x), Math.floor(z));
  }

  /** Кадр Директора → ack: появились, не появились, нет таких, события мира. */
  frame(f) {
    if (this.keepFrames) this.frames.push(f);
    const spawned = [];
    const failed = [];
    for (const id of f.despawn) this.mobs.delete(id);
    for (const s of f.spawn) {
      if (this.blocked(s.x, s.z)) {
        failed.push({ did: s.did, reason: "no_spot" });
        continue;
      }
      const id = this.nextId++;
      const hp = 20 * (s.hpMul ?? 1);
      this.mobs.set(id, { id, did: s.did, kind: s.kind, x: s.x, y: s.y, z: s.z, hp, maxHp: hp, mode: "engage", goal: null, look: null, speed: 1, cd: 0, windupAt: null, armedAt: Infinity, struck: false });
      this.spawnedKinds[s.kind] = (this.spawnedKinds[s.kind] ?? 0) + 1;
      spawned.push({ did: s.did, id });
    }
    const missing = [];
    for (const o of f.orders) {
      const m = this.mobs.get(o.id);
      if (m) this.order(m, o);
      else missing.push(o.id);
    }
    const events = this.events;
    this.events = [];
    const ack = { spawned, failed, missing, alive: this.mobs.size, events, dirty: false };
    if (this.senses) ack.streamer = { ...this.senses };
    return ack;
  }

  order(m, o) {
    if (o.mode === "windup" && m.mode !== "windup") m.windupAt = this.tick;
    if (o.mode === "lunge" && m.mode !== "lunge") {
      m.armedAt = m.windupAt != null ? Math.max(this.tick, m.windupAt + WINDUP_TICKS) : Infinity;
      m.struck = false;
    }
    if (o.mode !== "windup" && o.mode !== "lunge") m.windupAt = null;
    m.mode = o.mode;
    if (o.look) m.look = o.look;
    if (o.mode === "move") m.goal = { x: o.x, y: o.y, z: o.z };
    if (o.ability) this.abilities.push({ id: o.id, ...o.ability });
    if (o.label) this.labels.set(o.id, o.label);
    this.modes[o.mode] = (this.modes[o.mode] ?? 0) + 1;
  }

  /** Тик мира: мобы идут по приказам и бьют. */
  step() {
    this.tick++;
    for (const m of this.mobs.values()) {
      const goal = this.goalOf(m);
      if (goal) this.walk(m, goal);
      if (m.cd > 0) m.cd--;
      this.hit(m);
    }
  }

  goalOf(m) {
    if (m.mode === "engage" || (m.mode === "lunge" && this.tick >= m.armedAt && !m.struck)) return this.streamer;
    return m.mode === "move" ? m.goal : null;
  }

  walk(m, to) {
    const dx = to.x - m.x;
    const dz = to.z - m.z;
    const dist = Math.hypot(dx, dz);
    if (dist <= 1e-6) return;
    const v = Math.min(dist, STEP * m.speed) / dist;
    const x = m.x + dx * v;
    const z = m.z + dz * v;
    if (this.blocked(x, z)) return;
    m.x = x;
    m.z = z;
  }

  hit(m) {
    const s = this.streamer;
    if ((m.mode !== "engage" && m.mode !== "lunge") || m.cd > 0 || Math.hypot(s.x - m.x, s.z - m.z) >= REACH) return;
    if (!NOT_MELEE.has(m.kind)) {
      // StrikeGuard: ближний удар — только в окне рывка после предупреждения, один за рывок
      if (m.mode !== "lunge" || this.tick < m.armedAt || this.tick > m.armedAt + STRIKE_WINDOW || m.struck) {
        this.refused++;
        return;
      }
    }
    if (m.mode === "lunge") m.struck = true;
    this.allowed++;
    m.cd = HIT_COOLDOWN;
    this.events.push({ type: "bot_hurt", by: m.id, amount: HIT, via: "melee" });
    if (!this.immortal) s.hp = Math.max(0, s.hp - HIT);
  }

  /** Стример бьёт ближайшего моба: mob_hurt, а на нуле здоровья — и mob_died. @returns {object|null} кого ударил */
  strike(amount) {
    const s = this.streamer;
    let best = null;
    let bd = Infinity;
    for (const m of this.mobs.values()) {
      const d = Math.hypot(m.x - s.x, m.z - s.z);
      if (d < bd) {
        bd = d;
        best = m;
      }
    }
    if (!best) return null;
    best.hp -= amount;
    this.events.push({ type: "mob_hurt", id: best.id, amount, byBot: true, via: "melee" });
    if (best.hp <= 0) {
      this.mobs.delete(best.id);
      this.events.push({ type: "mob_died", id: best.id, byBot: true, x: best.x, y: best.y, z: best.z });
    }
    return best;
  }
}
