/**
 * Живой ИИ-Директор (режим show): тот же AIDirector (Система B) и личности Системы A, что в симуляторе, но мир —
 * настоящий сервер Paper за мостом. Чистый модуль без сети: хост (show-сервис) кормит его тем, что пришло от
 * плагина, и отправляет то, что он вернул.
 *
 *   observe({entities, streamerId, tick})  — мир (world.* моста): позиции и здоровье мобов, стример;
 *   setTerrain(data)                        — срез рельефа (ack control.director op "terrain");
 *   applyAck(data)                          — ack кадра: появились (did → id сущности), не появились, пропали, события;
 *   step()                                  — тик Директора (20 Гц): {frame, terrain} — кадр плагину (10 Гц) и
 *                                             запрос среза, если нужен;
 *   updatePersonas(dt)                      — шаг Системы A вне тика (4 Гц): карточки persona.update (карточка моба,
 *                                             которого плагин ещё не подтвердил, ждёт id сущности до pendingMs).
 *
 * Мобы Директора живут под своими id (did): плагин метит ими сущности и подтверждает id сущности. Приказ мира
 * превращается в команду плагину: windup — стоять, смотреть на точку памяти и рычать (предупреждение перед ударом),
 * lunge — рывок с одним ударом (плагин пропускает удар только после 10 тиков предупреждения, в окне рывка и при
 * линии видимости), engage — ванильный бой дальнего вида и крипера (тетива и шипение — их предупреждение), move —
 * идти к точке в LIVE.lookahead клетках по направлению (путь строит сервер), hold — стоять (look — куда смотреть).
 * Ближний бой никогда не отдаётся ванильному ИИ целиком: погоня — это move к точке, которую моб помнит.
 * Способности (ability) исполняет плагин: сломать блок стримера, временный булыжник (мост, башня), телепорт эндермена.
 *
 * Чувства мобов живьём: зрение — по положению и повороту головы (yaw) моба, свет у глаз, подкрадывание и невидимость
 * стримера (ack кадра, streamer); слух — шумы стримера от плагина (событие noise: шаги, плеск, выстрел, блоки).
 *
 * Режим охоты: alien (по умолчанию: 1–3 охотника, уход в тень и возвращение, подсказка Директора — район, не точка)
 * или horde (волны и контрмеры); стресс — всегда horde. Охотник, ушедший в тень, убирается из мира (despawn), его
 * личность Системы A хранится до возвращения.
 *
 * Карта: срез LIVE.side × LIVE.side блоков вокруг стримера. Стример отошёл от центра дальше LIVE.recenterAt —
 * новый срез; другой прямоугольник — тот же AIDirector переезжает (rebase): сенсорная память мобов, карта жара,
 * отряды, район и задачи сдвигаются вместе с миром, ничего не забывается.
 */
import { AIDirector, DIRECTOR } from "../src/director.js";
import { AntiCheeseMatrix } from "../src/cheese.js";
import { NemesisMemory } from "../src/nemesis.js";
import { MOBS } from "../src/mobs.js";
import { profileOf } from "../src/brain.js";
import { moveCost, PROFILES } from "../src/grid.js";
import { percentile } from "../../core/src/stats.js";
import { pushCapped } from "../../core/src/ring-buffer.js";
import { clamp } from "../../core/src/math.js";
import { LiveTerrain, decodeSlice } from "./terrain.js";

export const LIVE = Object.freeze({
  side: 112, // 7 × 7 чанков: стример в центре, кольцо появления (14–24) с запасом
  recenterAt: 20,
  refreshMs: 10_000, // срез освежается и без изменений (вода течёт, двери)
  dirtyMs: 1500, // блоки в области поменялись — новый срез не раньше
  terrainRetryMs: 2000,
  lookahead: 4,
  frameEvery: 2, // кадр плагину раз в 2 тика Директора — 10 Гц
  maxSpawnPerFrame: 4,
  maxOrdersPerFrame: 64,
  resendMs: 2000, // приказ без изменений повторяется (потерянный кадр не оставит моба без приказа)
  pendingMs: 5000, // появление без подтверждения
  lostMs: 4000, // моб пропал из мира без смерти (выгрузка чанка, вне радиуса)
  engageRange: 16,
  stressSquad: 5,
  eventsKeep: 64,
});

export const KIND_TITLES = Object.freeze({
  zombie: "зомби",
  husk: "кадавр",
  drowned: "утопленник",
  skeleton: "скелет",
  spider: "паук",
  creeper: "крипер",
  vindicator: "поборник",
  pillager: "разбойник",
  witch: "ведьма",
  enderman: "эндермен",
});

export const ACTION_TITLES = Object.freeze({
  investigate: "ищет",
  chase: "гонится",
  attack: "атакует",
  flank: "обходит",
  ambush: "засада",
  retreat: "отходит",
  call: "зовёт",
  hold: "ждёт",
  counter: "контрмера",
  harass: "донимает",
});

/** Взгляд моба по yaw Minecraft (градусы): направление (−sin yaw, cos yaw) → угол atan2(z, x). */
export function facingOfYaw(yawDeg) {
  const yaw = ((yawDeg ?? 0) * Math.PI) / 180;
  return Math.atan2(Math.cos(yaw), -Math.sin(yaw));
}

const STRESS_KINDS = ["zombie", "zombie", "husk", "skeleton", "skeleton", "spider", "creeper", "pillager", "vindicator", "witch", "enderman", "drowned"];
const FLAG_DIRECTOR = 16;
const round2 = (v) => Math.round(v * 100) / 100;

export class LiveDirector {
  /**
   * @param {object} o
   * @param {string} o.seed сид Директора
   * @param {number} [o.maxAlive]
   * @param {number} [o.stressMobs] стресс: держать на сцене столько мобов вне бюджета (forceSpawn отрядами по 5)
   * @param {import("../../character-engine/src/engine.js").CharacterEngine|null} [o.engine] Система A
   * @param {boolean} [o.labels] подписи над мобами (дебаг; по умолчанию выключены — видны в эфире)
   * @param {() => number} [o.now] часы, мс
   * @param {object|null} [o.matrix] JSON матрицы контрмер (между сессиями)
   * @param {object|null} [o.nemesis] JSON памяти немезид
   * @param {"alien"|"horde"} [o.style] режим охоты (стресс — всегда horde)
   * @param {{x: number, z: number, r: number}[]} [o.noLook] зоны без взгляда в координатах мира
   * @param {object|null} [o.habits] привычки стримера (между сессиями)
   * @param {object|null} [o.profile] профиль охотников (между сессиями)
   * @param {number} [o.timeBudgetMs] бюджет тика Директора: дольше — такты мозгов растягиваются
   */
  constructor({ seed, maxAlive = DIRECTOR.maxAlive, stressMobs = 0, engine = null, labels = false, now = () => Date.now(), matrix = null, nemesis = null, style = "alien", noLook = [], habits = null, profile = null, timeBudgetMs = 2 }) {
    if (style !== "alien" && style !== "horde") throw new Error(`LiveDirector: неизвестный режим ${style}`);
    this.seed = String(seed);
    this.style = style;
    this.noLook = (Array.isArray(noLook) ? noLook : []).filter((z) => [z?.x, z?.z, z?.r].every(Number.isFinite) && z.r > 0).map((z) => ({ x: z.x, z: z.z, r: z.r }));
    this.habits = habits;
    this.profile = profile;
    this.timeBudgetMs = timeBudgetMs;
    this.savedPersonas = new Map(); // личности охотников, ушедших в тень (до возвращения)
    this.pluginSenses = false; // плагин шлёт состояние стримера и шумы (M16)
    this.maxAlive = maxAlive;
    this.stressMobs = stressMobs;
    this.engine = engine;
    this.labels = labels;
    this.now = now;
    this.matrix = matrix ? AntiCheeseMatrix.fromJSON(matrix) : new AntiCheeseMatrix();
    this.nemesis = nemesis ? NemesisMemory.fromJSON(nemesis) : new NemesisMemory();
    this.terrain = null;
    this.dir = null;
    this.tickNo = 0;
    this.nextDid = 1;
    /** @type {Map<number, object>} did → моб для Директора */
    this.proxies = new Map();
    this.byEntity = new Map(); // id сущности → did
    this.spawnQueue = [];
    this.despawnQueue = [];
    this.despawnAsked = new Set();
    this.orders = new Map(); // did → последний приказ (для кадра)
    this.sent = new Map(); // did → последний отправленный
    this.events = []; // события для следующего тика Директора
    this.personaHold = new Map(); // did → карточка, пока плагин не подтвердил появление (реплика важнее карточки)
    this.noises = [];
    this.recent = []; // события Директора для оверлея и /state
    this.streamer = null;
    this.streamerId = null;
    this.bot = { x: 0, y: 0, z: 0, vx: 0, vz: 0, facing: 0, alive: false, hp: 20, sneaking: false, sprinting: false, invisible: false, light: 15, inWater: false };
    this.botWorld = null;
    this.lastBotTick = null;
    this.terrainAt = -Infinity;
    this.terrainAskedAt = -Infinity;
    this.terrainDirty = false;
    this.squadMap = new Map();
    this.stressSquad = null;
    this.tickMs = [];
    this.stats = { ticks: 0, frames: 0, spawnRequested: 0, spawned: 0, spawnFailed: {}, dropped: {}, despawned: 0, events: 0, reanchors: 0, terrain: 0, ordersSent: 0, engaged: 0, windups: 0, lunges: 0 };
  }

  // ------------------------------------------------------------------ рельеф

  /** Срез готов: первая карта — Директор; тот же прямоугольник — заливка; другой — переезд. */
  setTerrain(data) {
    const slice = decodeSlice(data);
    const now = this.now();
    this.terrainAt = now;
    this.terrainDirty = false;
    this.stats.terrain++;
    if (this.terrain && this.terrain.sameArea(slice)) {
      this.terrain.update(slice);
      return { reanchored: false };
    }
    const old = this.dir ? this.terrain : null;
    this.terrain = new LiveTerrain(slice);
    if (!old) {
      this.dir = this.makeDirector();
      return { reanchored: false };
    }
    // переезд: тот же Директор, всё, что мобы знают, сдвигается вместе с миром (точка мира — та же точка)
    const dx = old.x0 - this.terrain.x0;
    const dz = old.z0 - this.terrain.z0;
    this.dir.rebase(this.terrain.grid, dx, dz);
    this.stats.reanchors++;
    for (const p of [...this.proxies.values()]) {
      if (!this.terrain.inside(p.wx, p.wz, -8)) {
        this.drop(p.did, "outside", { despawn: true });
        continue;
      }
      this.toGrid(p);
    }
    return { reanchored: true };
  }

  makeDirector() {
    const t = this.terrain;
    return new AIDirector({
      seed: this.seed,
      grid: t.grid,
      spawn: (kind, x, z, opts) => this.spawnProxy(kind, x, z, opts),
      despawn: (did) => this.vanishProxy(did),
      matrix: this.matrix,
      nemesis: this.nemesis,
      personaOf: this.engine ? (id) => this.personaState(id) : null,
      maxAlive: Math.max(this.maxAlive, this.stressMobs),
      style: this.stressMobs > 0 ? "horde" : this.style,
      habits: this.habits ? { ...this.habits, spots: (this.habits.spots ?? []).map((p) => ({ x: p.x - t.x0, z: p.z - t.z0 })) } : null,
      profile: this.profile,
      noLook: this.noLook.map((z) => ({ x: z.x - t.x0, z: z.z - t.z0, r: z.r })),
      timeBudgetMs: this.timeBudgetMs,
    });
  }

  /** Нужен ли срез сейчас: {x0, z0, w, d} или null. */
  terrainRequest() {
    const s = this.botWorld;
    if (!s) return null;
    const now = this.now();
    if (now - this.terrainAskedAt < LIVE.terrainRetryMs && this.terrainAskedAt > this.terrainAt) return null;
    const t = this.terrain;
    const centered = () => ({ x0: Math.floor(s.x) - LIVE.side / 2, z0: Math.floor(s.z) - LIVE.side / 2, w: LIVE.side, d: LIVE.side });
    let req = null;
    if (!t) req = centered();
    else {
      const c = t.center();
      if (Math.hypot(s.x - c.x, s.z - c.z) > LIVE.recenterAt || !t.inside(s.x, s.z, 4)) req = centered();
      else if ((this.terrainDirty && now - this.terrainAt >= LIVE.dirtyMs) || now - this.terrainAt >= LIVE.refreshMs) req = { x0: t.x0, z0: t.z0, w: t.w, d: t.d };
    }
    if (req) this.terrainAskedAt = now;
    return req;
  }

  // ------------------------------------------------------------------ мир

  toGrid(p) {
    const t = this.terrain;
    p.x = clamp(p.wx - t.x0, 0, t.w - 0.001);
    p.z = clamp(p.wz - t.z0, 0, t.d - 0.001);
    p.y = t.relY(p.wx, p.wy, p.wz);
    p.facing = facingOfYaw(p.yaw);
  }

  /**
   * Мир от моста.
   * @param {object} o
   * @param {Iterable<object>|Map<number, object>} o.entities сущности world.* {id, type, x, y, z, yaw, hp, maxHp, flags}
   * @param {number|null} [o.streamerId] id сущности стримера (bot.status.entityId); нет — первый игрок
   * @param {number} [o.tick] тик сервера (скорость стримера)
   */
  observe({ entities, streamerId = null, tick = null }) {
    const now = this.now();
    const map = entities instanceof Map ? entities : new Map([...entities].map((e) => [e.id, e]));
    let s = streamerId != null ? map.get(streamerId) : null;
    if (!s) for (const e of map.values()) if (e.type === "player") { s = e; break; }
    this.streamer = s ?? null;
    this.streamerId = s ? s.id : null;
    if (s) {
      const prev = this.botWorld;
      const dt = prev && tick != null && this.lastBotTick != null ? Math.max(1, tick - this.lastBotTick) : 1;
      const vx = prev ? (s.x - prev.x) / dt : 0;
      const vz = prev ? (s.z - prev.z) / dt : 0;
      if (prev && tick != null && tick !== this.lastBotTick) {
        this.bot.vx = Math.abs(vx) < 2 ? vx : 0; // телепорт — не скорость
        this.bot.vz = Math.abs(vz) < 2 ? vz : 0;
      }
      if (tick != null) this.lastBotTick = tick;
      this.botWorld = { x: s.x, y: s.y, z: s.z, yaw: s.yaw ?? 0, hp: s.hp, maxHp: s.maxHp };
    }
    for (const p of this.proxies.values()) {
      if (p.entityId == null) continue;
      const e = map.get(p.entityId);
      if (e) {
        p.wx = e.x;
        p.wy = e.y;
        p.wz = e.z;
        if (typeof e.yaw === "number") p.yaw = e.yaw;
        if (typeof e.hp === "number") p.hp = e.hp;
        if (typeof e.maxHp === "number" && e.maxHp > 0) p.maxHp = e.maxHp;
        p.seenAt = now;
      }
    }
    // чужие мобы Директора (прошлый запуск сервиса): убрать
    for (const e of map.values()) {
      if (!(e.flags & FLAG_DIRECTOR) || this.byEntity.has(e.id) || this.despawnAsked.has(e.id)) continue;
      this.despawnAsked.add(e.id);
      this.despawnQueue.push(e.id);
    }
  }

  /** Ack кадра от плагина. */
  applyAck(data) {
    if (!data || typeof data !== "object") return;
    const now = this.now();
    for (const s of Array.isArray(data.spawned) ? data.spawned : []) {
      const p = this.proxies.get(s.did);
      if (!p || !Number.isInteger(s.id)) continue;
      p.entityId = s.id;
      p.seenAt = now;
      this.byEntity.set(s.id, p.did);
      this.stats.spawned++;
    }
    for (const f of Array.isArray(data.failed) ? data.failed : []) {
      const reason = typeof f.reason === "string" ? f.reason : "failed";
      this.stats.spawnFailed[reason] = (this.stats.spawnFailed[reason] ?? 0) + 1;
      this.drop(f.did, `spawn_${reason}`);
    }
    // события раньше missing: моб, убитый между кадрами, приходит и смертью, и «нет такого» на приказ — смерть
    // точнее (убийца, место), а missing по уже забытому мобу ничего не делает
    if (data.streamer && typeof data.streamer === "object") this.streamerState(data.streamer);
    for (const e of Array.isArray(data.events) ? data.events : []) this.worldEvent(e);
    for (const id of Array.isArray(data.missing) ? data.missing : []) {
      const did = this.byEntity.get(id);
      if (did != null) this.drop(did, "missing");
    }
    if (data.dirty === true) this.terrainDirty = true;
  }

  /** Состояние стримера из ack (плагин M16): зрение мобов учитывает подкрадывание, невидимость и свет. */
  streamerState(s) {
    const b = this.bot;
    b.sneaking = s.sneaking === true;
    b.sprinting = s.sprinting === true;
    b.invisible = s.invisible === true;
    b.light = Number.isFinite(s.light) ? clamp(Math.round(s.light), 0, 15) : 15;
    b.inWater = s.inWater === true;
    this.pluginSenses = true;
  }

  worldEvent(e) {
    if (!e || typeof e !== "object") return;
    this.stats.events++;
    const did = this.byEntity.get(e.id);
    const bw = this.botWorld;
    const t = this.terrain;
    switch (e.type) {
      case "mob_hurt": {
        if (did == null) break;
        this.events.push({ type: "mob_hurt", id: did, amount: +e.amount || 0, byBot: e.byBot === true, via: e.via === "arrow" ? "arrow" : e.via === "melee" ? "melee" : "other" });
        if (e.byBot === true && bw && t) this.noises.push({ x: bw.x - t.x0, z: bw.z - t.z0, radius: e.via === "arrow" ? 12 : 8 });
        break;
      }
      case "mob_died": {
        if (did == null) break;
        const p = this.proxies.get(did);
        const x = t && typeof e.x === "number" ? clamp(e.x - t.x0, 0, t.w - 0.001) : (p?.x ?? 0);
        const z = t && typeof e.z === "number" ? clamp(e.z - t.z0, 0, t.d - 0.001) : (p?.z ?? 0);
        this.events.push({ type: "mob_died", id: did, kind: p?.kind ?? "zombie", byBot: e.byBot === true, x, z });
        this.forget(did, "died");
        break;
      }
      case "bot_hurt": {
        const by = e.by != null ? this.byEntity.get(e.by) ?? null : null;
        const via = e.via === "explosion" ? "explosion" : e.via === "arrow" ? "arrow" : e.via === "melee" ? "melee" : "other";
        this.events.push({ type: "bot_hurt", amount: +e.amount || 0, by, via });
        if (via === "explosion" && bw && t) this.noises.push({ x: bw.x - t.x0, z: bw.z - t.z0, radius: 24 });
        break;
      }
      case "bot_died": {
        const by = e.by != null ? this.byEntity.get(e.by) ?? null : null;
        this.events.push({ type: "bot_died", by });
        break;
      }
      case "noise": {
        // шум стримера от плагина (уже отфильтрован: рядом есть моб Директора)
        if (!t || ![e.x, e.y, e.z, e.radius].every(Number.isFinite) || !t.inside(e.x, e.z, 0)) break;
        this.noises.push({ x: e.x - t.x0, y: t.relY(e.x, e.y, e.z), z: e.z - t.z0, radius: clamp(e.radius, 1, 32), kind: typeof e.kind === "string" ? e.kind.slice(0, 24) : "noise" });
        break;
      }
      case "bot_placed":
        this.events.push({ type: "bot_placed" });
        break;
      default:
        break;
    }
  }

  /** Моба больше нет (смерть уже учтена событием): только учёт адаптера и Системы A. */
  forget(did, reason) {
    const p = this.proxies.get(did);
    if (!p) return;
    this.proxies.delete(did);
    if (p.entityId != null) this.byEntity.delete(p.entityId);
    this.orders.delete(did);
    this.sent.delete(did);
    this.stats.dropped[reason] = (this.stats.dropped[reason] ?? 0) + 1;
    if (this.engine && this.engine.has(p.personaKey)) this.engine.unregister(p.personaKey);
  }

  /** Моб ушёл без смерти: Директор забывает его сам (как syncMobs), сущность — убрать, если просили. */
  drop(did, reason, { despawn = false, director = this.dir } = {}) {
    const p = this.proxies.get(did);
    if (!p) return;
    if (director && director.brains.has(did)) director.left(did);
    if (despawn && p.entityId != null) {
      this.despawnQueue.push(p.entityId);
      this.stats.despawned++;
    }
    this.forget(did, reason);
  }

  /**
   * Охотник уходит в тень (despawn Директора, режим alien): сущность убрать, личность Системы A сохранить до
   * возвращения (spawnProxy с тем же personaKey). Директор сам снимает мозг после true.
   */
  vanishProxy(did) {
    const p = this.proxies.get(did);
    if (!p) return false;
    if (this.engine && this.engine.has(p.personaKey)) {
      this.savedPersonas.set(p.personaKey, this.engine.exportEntity(p.personaKey));
      if (this.savedPersonas.size > 16) this.savedPersonas.delete(this.savedPersonas.keys().next().value);
    }
    if (p.entityId != null) {
      this.despawnQueue.push(p.entityId);
      this.stats.despawned++;
    }
    this.forget(did, "vanished");
    return true;
  }

  // ------------------------------------------------------------------ появление

  /** spawn Директора: точка — центр клетки карты; моб есть сразу (did), сущность — после ack. */
  spawnProxy(kind, x, z, opts = {}) {
    const t = this.terrain;
    if (!t || !MOBS[kind]) return null;
    if (this.spawnQueue.length >= LIVE.maxSpawnPerFrame * 4) return null;
    const i = t.grid.cellAt(x, z);
    const fy = t.floorOf(i);
    if (fy == null) return null;
    const did = this.nextDid++;
    const now = this.now();
    const { hpMul = 1, armorBonus = 0 } = opts; // вернувшаяся немезида крепче своего вида
    const hp = MOBS[kind].hp * hpMul;
    const p = {
      id: did,
      did,
      kind,
      x,
      z,
      y: 0,
      hp,
      maxHp: hp,
      ignited: false,
      personaKey: opts.personaKey ?? `live:${did}`,
      entityId: null,
      wx: t.x0 + x,
      wy: fy,
      wz: t.z0 + z,
      since: now,
      seenAt: now,
    };
    this.proxies.set(did, p);
    this.spawnQueue.push({ did, kind, x: round2(p.wx), y: fy, z: round2(p.wz), ...(hpMul > 1 || armorBonus > 0 ? { hpMul, armorBonus } : {}) });
    this.stats.spawnRequested++;
    if (this.engine) {
      const saved = opts.personaKey ? this.savedPersonas.get(opts.personaKey) : null;
      if (saved) {
        // охотник вернулся из тени — та же личность (черты, память о стримере)
        this.engine.importEntity({ ...saved, id: p.personaKey });
        this.savedPersonas.delete(opts.personaKey);
      } else this.engine.register({ id: p.personaKey, kind, ...(opts.persona ?? {}) });
    }
    return p;
  }

  personaState(did) {
    const p = this.proxies.get(did);
    return p ? (this.engine.snapshot().states[p.personaKey] ?? null) : null;
  }

  // ------------------------------------------------------------------ тик

  /**
   * Тик Директора. Без среза или стримера — только запрос среза.
   * work — из чего сложился тик: мобов на сцене, полей путей начато, клеток полей посчитано, был ли макро-тик.
   * @returns {{frame: object|null, terrain: object|null, ms: number, work: {tick: number, mobs: number, fields: number, cells: number, macro: boolean}|null}}
   */
  step() {
    const terrain = this.terrainRequest();
    if (!this.dir || !this.botWorld) return { frame: null, terrain, ms: 0, work: null };
    const now = this.now();
    const t = this.terrain;
    const dir = this.dir;
    // подтверждения не пришли, мобы пропали из мира
    for (const p of [...this.proxies.values()]) {
      if (p.entityId == null && now - p.since > LIVE.pendingMs) this.drop(p.did, "spawn_timeout");
      else if (p.entityId != null && now - p.seenAt > LIVE.lostMs) this.drop(p.did, "lost", { despawn: true });
      else if (p.entityId != null && !t.inside(p.wx, p.wz, -8)) this.drop(p.did, "outside", { despawn: true });
    }
    for (const p of this.proxies.values()) this.toGrid(p);
    const bw = this.botWorld;
    const bot = this.bot;
    bot.x = clamp(bw.x - t.x0, 0, t.w - 0.001);
    bot.z = clamp(bw.z - t.z0, 0, t.d - 0.001);
    bot.y = t.relY(bw.x, bw.y, bw.z);
    const yaw = ((bw.yaw ?? 0) * Math.PI) / 180;
    bot.facing = Math.atan2(Math.cos(yaw), -Math.sin(yaw)); // Minecraft: взгляд (−sin yaw, cos yaw)
    bot.hp = bw.hp ?? 20;
    bot.alive = (bw.hp ?? 20) > 0;
    // шаги: плагин M16 шлёт их сам (событиями noise), старый плагин — оценка по скорости стримера
    if (!this.pluginSenses) {
      const speed = Math.hypot(bot.vx, bot.vz);
      if (speed > 0.2) this.noises.push({ x: bot.x, y: bot.y, z: bot.z, radius: 8, kind: "step" });
      else if (speed > 0.05) this.noises.push({ x: bot.x, y: bot.y, z: bot.z, radius: 4, kind: "step" });
    }
    const tick = ++this.tickNo;
    if (this.stressMobs > 0 && tick > 1) this.stressFill();
    const view = {
      tick,
      bot,
      mobs: [...this.proxies.values()],
      noises: this.noises,
      events: this.events,
      hint: { x: Math.floor(bot.x / 16) * 16 + 8, z: Math.floor(bot.z / 16) * 16 + 8, hpFrac: clamp((bw.hp ?? 20) / (bw.maxHp || 20), 0, 1) },
    };
    this.events = [];
    this.noises = [];
    const cells = t.grid.fieldWork;
    const t0 = performance.now();
    const out = dir.tick(view);
    const ms = performance.now() - t0;
    const work = { tick, mobs: view.mobs.length, fields: dir.fieldBuilds, cells: t.grid.fieldWork - cells, macro: tick % DIRECTOR.macroEvery === 0 };
    pushCapped(this.tickMs, ms, 1200);
    this.stats.ticks++;
    for (const e of out.events) this.directorEvent(e);
    for (const [did, o] of out.orders) {
      const p = this.proxies.get(did);
      if (p && p.entityId != null) this.orders.set(did, this.command(p, o));
    }
    const frame = tick % LIVE.frameEvery === 0 || this.spawnQueue.length || this.despawnQueue.length ? this.buildFrame(now) : null;
    return { frame, terrain, ms, work };
  }

  /** Стресс: сцена пополняется до stressMobs вне бюджета, отрядами (не больше maxSpawnPerFrame за тик). */
  stressFill() {
    const dir = this.dir;
    let n = 0;
    while (this.proxies.size < this.stressMobs && n < LIVE.maxSpawnPerFrame) {
      if (!this.stressSquad || this.stressSquad.members.size >= LIVE.stressSquad || !dir.squads.squads.has(this.stressSquad.id)) this.stressSquad = dir.squads.create(this.tickNo);
      const kind = STRESS_KINDS[(this.nextDid * 7 + this.tickNo) % STRESS_KINDS.length];
      if (!dir.forceSpawn(kind, { squad: this.stressSquad })) break;
      n++;
    }
  }

  directorEvent(e) {
    if (e.type === "persona") {
      const p = this.proxies.get(e.id);
      if (p && this.engine && this.engine.has(p.personaKey)) this.engine.observe(p.personaKey, e.event, e.data);
      return;
    }
    pushCapped(this.recent, { ...e, tick: this.tickNo }, LIVE.eventsKeep);
  }

  /**
   * Приказ мира → команда плагину. Ближний бой — только предупреждение (windup) и рывок (lunge): ванильному ИИ
   * отдаются лишь дальний бой и крипер (engage), у них своё ванильное предупреждение.
   */
  command(p, o) {
    const b = this.dir.brains.get(p.did);
    const action = b?.action ?? "investigate";
    const spec = MOBS[p.kind];
    let mode;
    if (o.shoot || o.explode) mode = "engage";
    else if (o.lunge || (o.attack && spec.melee)) mode = "lunge";
    else if (o.telegraph) mode = "windup";
    else if (action === "harass" && b?.f.ranged && b.f.rangedOk && !b.f.relief) mode = "engage";
    else if (o.dir && o.speedMul > 0) mode = "move";
    else mode = "hold";
    const cmd = { mode, action };
    if (mode === "move") {
      const g = this.lookahead(p, o.dir);
      cmd.x = g.x;
      cmd.y = g.y;
      cmd.z = g.z;
      cmd.speed = round2(clamp(o.speedMul, 0.3, 1.6));
    }
    const t = this.terrain;
    if ((mode === "windup" || mode === "lunge") && b) {
      // смотрит туда, где помнит стримера (не туда, где он есть)
      cmd.look = { x: round2(t.x0 + b.mem.x), y: round2(t.absY(b.mem.x, b.mem.z, b.mem.y) + 1.6), z: round2(t.z0 + b.mem.z) };
    } else if (mode === "hold" && o.look != null && Number.isFinite(o.look)) {
      cmd.look = { x: round2(p.wx + Math.cos(o.look) * 4), y: round2(p.wy + 1.6), z: round2(p.wz + Math.sin(o.look) * 4) };
    }
    if (o.ability) {
      const a = this.abilityCommand(p, o.ability);
      if (a) cmd.ability = a;
    }
    if (this.labels) cmd.label = this.label(p, b, action);
    return cmd;
  }

  /** Способность симулятора → команда плагину в координатах мира (проверки — в плагине). */
  abilityCommand(p, a) {
    const t = this.terrain;
    const g = t.grid;
    if (a.type === "tower") return { type: "tower" };
    const j = a.cell;
    if (!Number.isInteger(j) || j < 0 || j >= g.n) return null;
    const x = t.x0 + (j % g.w) + 0.5;
    const z = t.z0 + Math.floor(j / g.w) + 0.5;
    if (a.type === "teleport") {
      const fy = t.floorOf(j);
      return fy == null ? null : { type: "teleport", x, y: fy, z };
    }
    // ломать — блок стримера на уровне ног моба и выше (плагин ищет в столбе), мост — под уровнем ног
    if (a.type === "break") return { type: "break", x, y: Math.floor(p.wy), z };
    if (a.type === "place") return { type: "place", x, y: Math.floor(p.wy) - 1, z };
    return null;
  }

  /** Точка в LIVE.lookahead клетках по направлению, пока клетка проходима для вида моба. */
  lookahead(p, d) {
    const t = this.terrain;
    const g = t.grid;
    const prof = PROFILES[profileOf(p.kind)];
    let best = g.cellAt(p.x, p.z);
    for (let k = 1; k <= LIVE.lookahead; k++) {
      const i = g.cellAt(p.x + d.x * k, p.z + d.z * k);
      if (i < 0 || moveCost(g, i, prof) === 0) break;
      best = i;
    }
    const fy = t.floorOf(best);
    if (best < 0 || fy == null) return { x: round2(p.wx + d.x * 2), y: Math.round(p.wy), z: round2(p.wz + d.z * 2) };
    return { x: t.x0 + (best % g.w) + 0.5, y: fy, z: t.z0 + Math.floor(best / g.w) + 0.5 };
  }

  label(p, b, action) {
    let s = `${KIND_TITLES[p.kind] ?? p.kind} · ${ACTION_TITLES[action] ?? action}`;
    if (b?.counter) s += ` · ${b.counter}`;
    if (this.dir.nemesis.nemesisOf(p.did)) s += " ★";
    return s.length > 40 ? s.slice(0, 40) : s;
  }

  /** Кадр плагину: появления, изменившиеся приказы, уборка. */
  buildFrame(now) {
    const orders = [];
    for (const [did, c] of this.orders) {
      if (orders.length >= LIVE.maxOrdersPerFrame) break;
      const p = this.proxies.get(did);
      if (!p || p.entityId == null) continue;
      const s = this.sent.get(did);
      const lookMoved = (a, b) => (!a && !b ? false : !a || !b || Math.abs(a.x - b.x) + Math.abs(a.z - b.z) >= 1.5);
      const abilityKey = (a) => (a ? `${a.type}:${a.x ?? ""}:${a.y ?? ""}:${a.z ?? ""}` : "");
      const changed =
        !s ||
        s.mode !== c.mode ||
        (c.mode === "move" && (Math.abs(s.x - c.x) + Math.abs(s.z - c.z) >= 1 || s.y !== c.y || Math.abs(s.speed - c.speed) >= 0.15)) ||
        lookMoved(s.look, c.look) ||
        abilityKey(s.ability) !== abilityKey(c.ability) ||
        now - s.at >= LIVE.resendMs;
      const labelChanged = this.labels && c.label !== s?.label;
      if (!changed && !labelChanged) continue;
      const o = { id: p.entityId, mode: c.mode };
      if (c.mode === "move") Object.assign(o, { x: c.x, y: c.y, z: c.z, speed: c.speed });
      if (c.look) o.look = c.look;
      if (c.ability) o.ability = c.ability;
      if (labelChanged) o.label = c.label;
      orders.push(o);
      this.sent.set(did, { ...c, at: now });
      if (c.mode === "engage" && s?.mode !== "engage") this.stats.engaged++;
      if (c.mode === "windup" && s?.mode !== "windup") this.stats.windups++;
      if (c.mode === "lunge" && s?.mode !== "lunge") this.stats.lunges++;
    }
    const frame = { op: "frame", labels: this.labels, spawn: this.spawnQueue.splice(0, LIVE.maxSpawnPerFrame), orders, despawn: this.despawnQueue.splice(0, LIVE.maxOrdersPerFrame) };
    this.stats.frames++;
    this.stats.ordersSent += orders.length;
    return frame;
  }

  /** Кадр не дошёл (отказ, таймаут): появления из него не состоялись, приказы — отправить снова. */
  frameFailed(frame, reason = "failed") {
    for (const s of frame?.spawn ?? []) {
      this.stats.spawnFailed[reason] = (this.stats.spawnFailed[reason] ?? 0) + 1;
      this.drop(s.did, `spawn_${reason}`);
    }
    for (const o of frame?.orders ?? []) {
      const did = this.byEntity.get(o.id);
      if (did != null) this.sent.delete(did);
    }
    for (const id of frame?.despawn ?? []) this.despawnAsked.delete(id);
  }

  // ------------------------------------------------------------------ Система A

  /**
   * Шаг Системы A вне тика: контекст мобов, обновление (LLM — асинхронно, тик его не ждёт), карточки.
   * @returns {object[]} persona.update с entityId — id сущности моба в мире
   */
  updatePersonas(dt) {
    const engine = this.engine;
    if (!engine || !this.dir) return [];
    for (const p of this.proxies.values()) {
      const ctx = this.dir.contextFor(p.did);
      if (ctx && engine.has(p.personaKey)) engine.context(p.personaKey, ctx);
    }
    engine.update(dt);
    const now = this.now();
    const card = (u, p) => ({ ...u, entityId: p.entityId, type: p.kind, badge: u.archetypeTitle ?? "" });
    const out = [];
    for (const [did, h] of this.personaHold) {
      const p = this.proxies.get(did);
      if (!p || now - h.at > LIVE.pendingMs) this.personaHold.delete(did);
      else if (p.entityId != null) {
        this.personaHold.delete(did);
        out.push(card(h.u, p));
      }
    }
    const byKey = new Map();
    for (const p of this.proxies.values()) byKey.set(p.personaKey, p);
    for (const u of engine.drainUpdates()) {
      const p = byKey.get(u.entityId);
      if (!p) continue;
      if (p.entityId == null) {
        // реплика появления звучит раньше, чем плагин подтвердил моба: карточка ждёт id сущности
        const h = this.personaHold.get(p.did);
        if (!h || u.line || !h.u.line) this.personaHold.set(p.did, { u, at: now });
        continue;
      }
      out.push(card(u, p));
    }
    return out;
  }

  // ------------------------------------------------------------------ состояние

  alive() {
    let n = 0;
    for (const p of this.proxies.values()) if (p.entityId != null) n++;
    return n;
  }

  /** director.state для оверлея и /state. */
  state() {
    const d = this.dir;
    const ms = this.tickMs;
    const t = this.terrain;
    return {
      menace: d ? +d.menace.menace.toFixed(3) : 0,
      phase: d ? d.menace.phase : "scout",
      alive: this.alive(),
      pending: this.proxies.size - this.alive(),
      squads: d ? d.squads.squads.size : 0,
      cheese: d ? d.detector.active : null,
      adaptations: d ? d.trials.slice(-5).map((x) => ({ tactic: x.tactic, counter: x.counter, outcome: x.outcome, reward: x.reward })) : [],
      tickMs: ms.length ? { p50: +percentile(ms, 50).toFixed(3), p99: +percentile(ms, 99).toFixed(3), max: +Math.max(...ms).toFixed(3) } : null,
      terrain: t ? { x0: t.x0, z0: t.z0, w: t.w, d: t.d, reached: t.reached, ageMs: Math.round(this.now() - this.terrainAt), refreshes: t.updates, unchanged: t.unchanged } : null,
      labels: this.labels,
      stress: this.stressMobs,
      style: d ? d.style : this.stressMobs > 0 ? "horde" : this.style,
      alien: d ? this.alienState(d) : null,
      senses: { plugin: this.pluginSenses, sneaking: this.bot.sneaking, invisible: this.bot.invisible, light: this.bot.light },
      stats: { ...this.stats, spawnFailed: { ...this.stats.spawnFailed }, dropped: { ...this.stats.dropped } },
    };
  }

  /** Слой охотников для оверлея: район — в координатах мира (у Директора — в координатах среза). */
  alienState(d) {
    const a = d.alien.state();
    const t = this.terrain;
    if (a.area && t) a.area = { x: +(a.area.x + t.x0).toFixed(1), z: +(a.area.z + t.z0).toFixed(1), r: a.area.r };
    if (t) a.habits.spots = a.habits.spots.map((p) => ({ x: +(p.x + t.x0).toFixed(1), z: +(p.z + t.z0).toFixed(1) }));
    return a;
  }

  /** Всё убрать (переход в clean, остановка): матрица и немезиды остаются для следующей сессии. */
  reset() {
    if (this.dir) {
      const end = this.dir.endSession();
      // места, где стример прятался, — в координатах мира: следующая сессия начнётся на другом срезе
      const t = this.terrain;
      this.habits = end.habits && t ? { ...end.habits, spots: (end.habits.spots ?? []).map((p) => ({ x: +(p.x + t.x0).toFixed(2), z: +(p.z + t.z0).toFixed(2) })) } : end.habits;
      this.profile = end.profile;
    }
    this.savedPersonas.clear();
    if (this.engine) for (const p of this.proxies.values()) if (this.engine.has(p.personaKey)) this.engine.unregister(p.personaKey);
    this.proxies.clear();
    this.byEntity.clear();
    this.spawnQueue = [];
    this.despawnQueue = [];
    this.despawnAsked.clear();
    this.orders.clear();
    this.sent.clear();
    this.events = [];
    this.personaHold.clear();
    this.noises = [];
    this.terrain = null;
    this.dir = null;
    this.botWorld = null;
    this.lastBotTick = null;
    this.terrainAt = -Infinity;
    this.terrainAskedAt = -Infinity;
    this.stressSquad = null;
  }
}
