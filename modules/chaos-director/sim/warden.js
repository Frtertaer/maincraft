/**
 * Варден M2 (modules/warden-killer/src/warden.js, мозг 1.21.1) в мире охотника (modules/ai-director/sim): воксельное
 * зеркало 2.5D-карты, вибрации от действий бота, удары по боту, появление и уход в глубокой тьме.
 *
 * Зеркало: слой 0 — сланец пола; клетка высоты h — столб блоков в слоях 1..h (местность — сланец, постройки и
 * поставленное ботом — булыжник), SOLID — бедрок до потолка, окно — проём в слое 2 (высота [1, 2) над полом).
 * Высота y мира охотника = воксельная y − 1. Жидкость в зеркале — воздух: на арене поля это пруд, Варден ходит по дну.
 * Зеркало обновляется по версии карты (бот строит столб, мобы ломают блоки, взрывы).
 *
 * Вибрации (VibrationSystem): шаг и бег бота → step (у крадущегося их глушит ignore_vibrations_sneaking), выстрел
 * → projectile_shoot, удар мечом → entity_damage, блок → block_place, конец еды → eat, взрыв крипера → explode
 * без источника (Варден идёт посмотреть, злость на бота не растёт). Приманка хаоса — projectile_land без
 * источника и владельца: Варден идёт к точке приманки и ищет там, злость на бота тоже не растёт.
 *
 * Удары по боту: ближний 30 (сложность Normal, как весь мир охотника) после брони; поднятый щит удар держит,
 * но Варден всегда выбивает щит на 100 тиков (canDisableShield); отбрасывание 0.4 + 0.75 ≈ 6 блоков по правилу
 * мира охотника (0.4 → 2 блока). Звуковой удар 10 мимо брони и щита, отбрасывание 0.4 + 2.5 ≈ 14 блоков.
 *
 * Упрощения: Варден не слышит и не трогает мобов Директора (в игре он злится и на них, что отвлекало бы его от
 * бота — упрощение в сторону опасности); приземление стрел бота не слышно; темнота только считается.
 * Появление: в сессии «глубокая тьма» Варден выходит из-под земли (emerging, 134 тика) в 20–28 блоках от бота;
 * закопавшись (60 с без помех, как в игре), он через 60–120 с выходит снова — так сценарий заменяет вопилки.
 */
import { Rng } from "../../core/src/rng.js";
import { Warden } from "../../warden-killer/src/warden.js";
import { WARDEN, SONIC_BOOM } from "../../warden-killer/src/mechanics.js";
import { World as VoxelWorld, AIR, DEEPSLATE, COBBLED, BEDROCK, entityBox } from "../../warden-killer/src/voxel.js";
import { SOLID } from "../../ai-director/src/grid.js";
import { SHIELD_DISABLE } from "../../ai-director/src/mobs.js";
import { BOT } from "../../ai-director/sim/world.js";

export const WARDEN_BRIDGE = Object.freeze({
  layers: 16,
  spawnRing: Object.freeze([20, 28]),
  respawnSec: Object.freeze([60, 120]),
  meleeKnock: 6,
  boomKnock: 14,
  /** Бот «молчит», пока Варден ближе listenerRadius + запас (глаза Вардена — точка события). */
  silentRange: WARDEN.listenerRadius + 3,
  /** Приманка: точка не дальше lureReach по горизонтали от Вардена (с глазами 2.5 над полом — 3D < 16). */
  lureReach: 14.5,
  /** Приманка дальше этого от бота — уже не «к боту»: отказ warden_far. */
  lureMaxFromBot: 16,
});

/** Отклонения точки приманки от прямой бот → Варден, по порядку предпочтения. */
const LURE_ANGLES = Object.freeze([0, 0.26, -0.26, 0.52, -0.52, 0.79, -0.79, 1.05, -1.05]);

/** Шум мира охотника → игровое событие вибрации (только шумы бота; мобов Варден здесь не слышит). */
export const NOISE_EVENTS = Object.freeze({
  step: "step",
  sprint: "step",
  bow: "projectile_shoot",
  melee: "entity_damage",
  place: "block_place",
});

/** Воксельное зеркало карты охотника. */
export class GridMirror {
  constructor(grid, layers = WARDEN_BRIDGE.layers) {
    this.grid = grid;
    this.layers = layers;
    this.voxel = new VoxelWorld(grid.w, layers, grid.d);
    this.mh = new Int16Array(grid.n).fill(-1); // отражённая высота клетки (-1 — ещё не отражена)
    this.mw = new Uint8Array(grid.n);
    this.mf = new Uint8Array(grid.n);
    for (let x = 0; x < grid.w; x++) for (let z = 0; z < grid.d; z++) this.voxel.set(x, 0, z, DEEPSLATE);
    this.version = -1;
    this.sync();
  }

  /** Перенести изменения карты (по версии), O(клеток) только когда карта менялась. */
  sync() {
    const g = this.grid;
    if (g.version === this.version) return 0;
    this.version = g.version;
    let changed = 0;
    for (let i = 0; i < g.n; i++) {
      const h = g.h[i];
      if (this.mh[i] === h && this.mw[i] === g.window[i] && this.mf[i] === g.fixed[i]) continue;
      this.mh[i] = h;
      this.mw[i] = g.window[i];
      this.mf[i] = g.fixed[i];
      const x = i % g.w;
      const z = (i - x) / g.w;
      for (let y = 1; y < this.layers; y++) {
        const k = y - 1; // высота над полом
        let b = AIR;
        if (h === SOLID) b = BEDROCK;
        else if (k < h) b = g.window[i] && k === 1 ? AIR : k < g.fixed[i] ? DEEPSLATE : COBBLED;
        this.voxel.set(x, y, z, b);
      }
      changed++;
    }
    return changed;
  }
}

/**
 * Варден в мире охотника.
 */
export class WardenBridge {
  /**
   * @param {import("../../ai-director/sim/world.js").World} world мир охотника
   * @param {object} o
   * @param {string} o.seed
   * @param {boolean} [o.deepDark] сессия в глубокой тьме: Варден выходит из-под земли и возвращается
   * @param {number} [o.firstEmergeSec] когда выходит первый Варден (с)
   */
  constructor(world, { seed, deepDark = true, firstEmergeSec = 0 } = {}) {
    this.world = world;
    this.mirror = new GridMirror(world.grid);
    this.rng = new Rng(`warden-bridge:${seed}`);
    this.seed = String(seed);
    this.deepDark = deepDark;
    this.warden = null;
    this.next = deepDark ? Math.round(firstEmergeSec * 20) : Infinity; // тик следующего появления
    this.wardens = 0;
    this.lastEaten = world.bot.stats.steaksEaten;
    this.stats = { emerged: 0, dug: 0, melee: 0, booms: 0, blocked: 0, shieldDisabled: 0, darkness: 0, heard: 0, offered: 0, lures: 0, lureHeard: 0, damage: 0, kills: 0, events: {} };
    const bridge = this;
    const bot = world.bot;
    this.player = {
      get x() {
        return bot.x;
      },
      get y() {
        return bot.y + 1;
      },
      get z() {
        return bot.z;
      },
      eyeY() {
        return bot.y + 1 + BOT.eye;
      },
      box() {
        return entityBox(bot.x, bot.y + 1, bot.z, BOT.width, BOT.height, bridge._pbox);
      },
      targetable() {
        return bot.alive;
      },
    };
    this._pbox = {};
    this.tick = 0;
  }

  /** Живой Варден на сцене (не закопан и не мёртв) или null. */
  active() {
    const w = this.warden;
    return w && !w.removed && !w.dead ? w : null;
  }

  /** Позиция Вардена в координатах мира охотника или null. */
  position() {
    const w = this.active();
    return w ? { x: w.x, y: w.y - 1, z: w.z } : null;
  }

  /** Расстояние от глаз Вардена до ног бота (как у слушателя вибраций) или Infinity. */
  hearDistance() {
    const w = this.active();
    if (!w) return Infinity;
    const b = this.world.bot;
    return Math.hypot(b.x - w.x, b.y + 1 - w.eyeY(), b.z - w.z);
  }

  /** Цель Вардена — бот (зол и выбрал цель). */
  hunting() {
    const w = this.active();
    return !!w && (w.has("ATTACK_TARGET") || w.has("ROAR_TARGET"));
  }

  // ------------------------------------------------------------------ хозяин для мозга Вардена

  lineOfSight(ax, ay, az, bx, by, bz) {
    return this.mirror.voxel.lineOfSight(ax, ay, az, bx, by, bz);
  }

  logEvent(e) {
    if (e.type === "emerged") this.stats.emerged++;
    else if (e.type === "dug") this.stats.dug++;
  }

  wardenMelee(w) {
    const world = this.world;
    const b = world.bot;
    this.stats.melee++;
    if (world.shieldCovers({ x: w.x, z: w.z })) {
      // щит держит удар, но Варден его выбивает (Warden.canDisableShield)
      this.stats.blocked++;
      this.stats.shieldDisabled++;
      b.stats.blocked++;
      b.stats.shieldDisabled++;
      b.shieldDisabledUntil = world.tick + SHIELD_DISABLE.ticks;
      b.blocking = false;
      b.blockT = 0;
      world.emit({ type: "bot_blocked", by: null, damage: WARDEN.attackDamage, via: "warden" });
      world.emit({ type: "shield_disabled", by: null });
      return;
    }
    const dmg = world.hurtBot(WARDEN.attackDamage, null, "melee", null);
    this.afterHit(dmg, w, WARDEN_BRIDGE.meleeKnock);
  }

  wardenSonicBoom(w) {
    this.stats.booms++;
    const dmg = this.world.hurtBot(SONIC_BOOM.baseDamage, null, "magic", null);
    this.afterHit(dmg, w, WARDEN_BRIDGE.boomKnock);
  }

  afterHit(dmg, w, knock) {
    const b = this.world.bot;
    this.stats.damage += dmg;
    if (!b.alive) {
      this.stats.kills++;
      return;
    }
    if (dmg > 0) {
      const d = Math.hypot(b.x - w.x, b.z - w.z) || 1;
      this.world.push(b, (b.x - w.x) / d, (b.z - w.z) / d, knock, null);
    }
  }

  wardenDarkness(w) {
    const b = this.world.bot;
    if (Math.hypot(b.x - w.x, b.y + 1 - w.y, b.z - w.z) < WARDEN.darknessRadius) this.stats.darkness++;
  }

  // ------------------------------------------------------------------ вибрации

  /** Событие в точке (координаты мира охотника, y — ноги). */
  offer(type, x, y, z, { source = "player", projectileOwner = null, sneaking = false } = {}) {
    const w = this.active();
    this.stats.events[type] = (this.stats.events[type] ?? 0) + 1;
    if (!w) return false;
    this.stats.offered++;
    const ev = { type, x, y: y + 1, z, source, projectileOwner, sneaking, affectedBlock: null };
    const ok = w.listener.offer(this.mirror.voxel, ev, w.x, w.eyeY(), w.z, !w.isDiggingOrEmerging(), this.tick);
    if (ok) this.stats.heard++;
    return ok;
  }

  /** Шумы бота за тик мира охотника → вибрации. Вызывать сразу после world.step. */
  collect() {
    const world = this.world;
    const b = world.bot;
    for (const n of world.noises) {
      if (n.kind === "explosion") {
        this.offer("explode", n.x, 0, n.z, { source: null });
        continue;
      }
      const type = NOISE_EVENTS[n.kind];
      if (type) this.offer(type, b.x, b.y, b.z, { sneaking: b.sneaking });
    }
    if (b.stats.steaksEaten !== this.lastEaten) {
      this.lastEaten = b.stats.steaksEaten;
      this.offer("eat", b.x, b.y, b.z, { sneaking: b.sneaking });
    }
  }

  /**
   * Приманка хаоса: вибрация projectile_land без источника и владельца на прямой от бота к Вардену, не ближе
   * distance блоков к боту. Если Варден оттуда не услышит (дальше listenerRadius), точка отходит к Вардену — до
   * lureMaxFromBot блоков от бота; дальше приманка теряет смысл (warden_far). Варден идёт к точке и ищет там:
   * злость на бота не растёт, опасность — что он окажется рядом и услышит шаги.
   * Отказы: no_warden (нет Вардена в сцене или он под землёй), warden_busy (выходит, закапывается, слушатель занят
   * или остывает), warden_far, no_spot (нет пола на нужной дуге), not_heard.
   * @returns {{ok: boolean, reason?: string, x?: number, z?: number, fromBot?: number, toWarden?: number}}
   */
  lure(distance) {
    const w = this.active();
    if (!w) return { ok: false, reason: "no_warden" };
    const L = w.listener;
    if (w.isDiggingOrEmerging() || L.current !== null || this.tick < L.cooldownUntil) return { ok: false, reason: "warden_busy" };
    const p = this.lurePoint(distance);
    if (!p.ok) return p;
    this.stats.lures++;
    const heard = this.offer("projectile_land", p.x, 0, p.z, { source: null });
    if (!heard) return { ok: false, reason: "not_heard" };
    this.stats.lureHeard++;
    return p;
  }

  /**
   * Где окажется точка приманки сейчас (без вибрации): тот же выбор, что у lure. Для прогноза риска у лимитера —
   * Варден придёт именно сюда.
   * @returns {{ok: boolean, reason?: string, x?: number, z?: number, fromBot?: number, toWarden?: number}}
   */
  lurePoint(distance) {
    const w = this.active();
    if (!w) return { ok: false, reason: "no_warden" };
    const b = this.world.bot;
    const g = this.world.grid;
    const dw = Math.hypot(w.x - b.x, w.z - b.z);
    const r0 = Math.max(distance, dw - WARDEN_BRIDGE.lureReach);
    if (r0 > WARDEN_BRIDGE.lureMaxFromBot) return { ok: false, reason: "warden_far", toWarden: +dw.toFixed(1) };
    const base = Math.atan2(w.z - b.z, w.x - b.x);
    const eye = w.eyeY();
    for (let dr = 0; dr <= 2; dr++) {
      const r = r0 + dr;
      if (r > WARDEN_BRIDGE.lureMaxFromBot) break;
      for (const da of LURE_ANGLES) {
        const a = base + da;
        const i = g.cellAt(b.x + Math.cos(a) * r, b.z + Math.sin(a) * r);
        if (i < 0 || g.h[i] !== 0) continue;
        const x = (i % g.w) + 0.5;
        const z = Math.floor(i / g.w) + 0.5;
        const d = Math.hypot(x - w.x, 1 - eye, z - w.z);
        if (d > WARDEN.listenerRadius) continue;
        return { ok: true, x, z, fromBot: +Math.hypot(x - b.x, z - b.z).toFixed(1), toWarden: +d.toFixed(1) };
      }
    }
    return { ok: false, reason: "no_spot" };
  }

  // ------------------------------------------------------------------ шаг

  /** Тик Вардена (после world.step и collect): зеркало, появление, мозг. */
  step() {
    this.tick = this.world.tick;
    this.mirror.sync();
    const w = this.warden;
    if (w && (w.removed || w.dead)) {
      this.warden = null;
      if (this.deepDark) this.next = this.tick + 20 * this.rng.int(WARDEN_BRIDGE.respawnSec[0], WARDEN_BRIDGE.respawnSec[1]);
    }
    if (!this.warden && this.tick >= this.next && this.world.bot.alive) this.emerge();
    const a = this.active();
    if (a) a.tick(this);
  }

  /** Варден выходит из-под земли в кольце spawnRing вокруг бота (SpawnUtil: твёрдая опора, место для роста 3). */
  emerge() {
    const b = this.world.bot;
    const g = this.world.grid;
    const [r0, r1] = WARDEN_BRIDGE.spawnRing;
    for (let k = 0; k < 20; k++) {
      const a = this.rng.range(0, 2 * Math.PI);
      const r = this.rng.range(r0, r1);
      const x = Math.floor(b.x + Math.cos(a) * r);
      const z = Math.floor(b.z + Math.sin(a) * r);
      if (!g.inside(x, z)) continue;
      const i = g.idx(x, z);
      if (g.h[i] !== 0 || g.liquid[i] || g.window[i]) continue;
      // место для роста 2.9 и ширины 0.9: соседи тоже пол
      let room = true;
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const j = g.cellAt(x + dx + 0.5, z + dz + 0.5);
        if (j < 0 || g.h[j] !== 0) room = false;
      }
      if (!room) continue;
      this.wardens++;
      this.warden = new Warden(this.mirror.voxel, { x: x + 0.5, y: 1, z: z + 0.5, rng: new Rng(`warden:${this.seed}:${this.wardens}`), id: this.wardens, difficulty: "normal", triggered: true });
      this.next = Infinity;
      return true;
    }
    this.next = this.tick + 20; // не нашлось места — попробовать через секунду
    return false;
  }

  snapshot() {
    const w = this.active();
    return w
      ? { present: true, x: +w.x.toFixed(2), y: +(w.y - 1).toFixed(2), z: +w.z.toFixed(2), pose: w.pose, activity: w.activity, anger: w.anger, hunting: this.hunting(), hp: w.health }
      : { present: false };
  }
}
