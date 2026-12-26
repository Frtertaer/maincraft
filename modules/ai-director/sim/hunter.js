/**
 * Прогон «Охотник против бота»: ИИ-Директор (Система B) с личностями мобов (Система A без LLM,
 * детерминированный фолбэк) против бота-игрока с выбранной стратегией.
 *
 * Сессия — 3600 тиков (3 минуты) на арене стратегии. Сценарий — серия сессий одного «сервера» (сид):
 * матрица анти-сыра и память немезид переходят из сессии в сессию через JSON (как между стримами),
 * характеры немезид — через экспорт сущностей Системы A. Контрольная группа — та же серия без обучения
 * матрицы (learn = false): контрмеры выбираются по априорному распределению.
 *
 * Порядок тика: Директор видит итог прошлого тика мира → приказы; политика бота → действие; мир
 * исполняет и то и другое. Система A обновляется раз в 5 тиков (0.25 с) вне тика Директора.
 */
import { CharacterEngine } from "../../character-engine/src/engine.js";
import { makePersona } from "../../character-engine/src/persona.js";
import { AIDirector } from "../src/director.js";
import { AntiCheeseMatrix } from "../src/cheese.js";
import { NemesisMemory } from "../src/nemesis.js";
import { BRAIN_ACTIONS } from "../src/brain.js";
import { World } from "./world.js";
import { makeArena, arenaFor } from "./arenas.js";
import { makePolicy } from "./bot.js";
import { Rng } from "../../core/src/rng.js";

export const SESSION_TICKS = 3600;

/** Эффективность сыра: урон, нанесённый ботом, к урону, полученному им (+1). */
export const cheeseEfficiency = (dealt, taken) => dealt / (1 + taken);

/**
 * Пошаговая сессия «Охотник против бота»: та же связка мира, Директора и Системы A, что в runSession, но тик
 * за тиком — для хостов, которые вмешиваются между тиками (песочница хаоса M4: события зрителей, Варден).
 *
 * Хуки:
 * - policy(world, meta) — своя политика бота (обёртка над makePolicy), по умолчанию стратегия strategy;
 * - spawn(kind, x, z, opts): opts.persona = {name, traits, grudge} — личность Системы A с переопределениями
 *   (немезида от зрителя), opts.tag — метка моба.
 */
export class HunterSession {
  /**
   * @param {object} o параметры runSession (без onTick, logMobs) и policy
   * @param {(world: World, meta: object) => {act: () => object}} [o.policy]
   */
  constructor({ strategy, seed, session = 1, matrix = null, nemesis = null, personas = {}, learn = true, personaSeed = null, modulate = true, ticks = SESSION_TICKS, timing = false, stressMobs = 0, policy = null, style = "horde", habits = null, profile = null, noLook = [], arena: arenaKind = null }) {
    this.strategy = strategy;
    this.seed = seed;
    this.session = session;
    this.learn = learn;
    this.personaSeed = personaSeed;
    this.ticks = ticks;
    this.stressMobs = stressMobs;
    this.style = style;
    const arena = makeArena(arenaKind ?? arenaFor(strategy), seed);
    this.arena = arena;
    const world = new World({ grid: arena.grid, seed: `${seed}:s${session}`, botStart: arena.botStart, immortal: stressMobs > 0 });
    this.world = world;
    this.simMs = 0;
    this.engine = new CharacterEngine({ seed: personaSeed ?? seed, llm: null, now: () => this.simMs });
    this.engineId = new Map(); // id моба мира → id сущности Системы A
    this.lastEvents = [];
    this.savedPersonas = { ...personas };
    const engine = this.engine;
    const engineId = this.engineId;
    this.dir = new AIDirector({
      seed: `${seed}:s${session}`,
      grid: arena.grid,
      spawn: (kind, x, z, opts) => this.spawn(kind, x, z, opts),
      despawn: (id) => world.remove(id),
      style: stressMobs > 0 ? "horde" : style,
      habits,
      profile,
      noLook: noLook.length ? noLook : (arena.meta.noLook ?? []),
      matrix: matrix ? AntiCheeseMatrix.fromJSON(matrix, { learn }) : new AntiCheeseMatrix({ learn }),
      nemesis: nemesis ? NemesisMemory.fromJSON(nemesis) : new NemesisMemory(),
      personaOf: modulate
        ? (id) => {
            const key = engineId.get(id);
            return key ? (engine.snapshot().states[key] ?? null) : null;
          }
        : null,
      maxAlive: Math.max(30, stressMobs),
    });
    this.stressRng = stressMobs > 0 ? new Rng(`stress:${seed}:s${session}`) : null;
    this.stressSquad = null;
    this.policy = policy ? policy(world, arena.meta) : makePolicy(strategy, world, arena.meta);
    this.timing = timing;
    this.times = timing ? new Float64Array(ticks) : null;
    this.starts = timing ? new Float64Array(ticks) : null;
    this.engineTimes = timing ? [] : null;
    this.t = 0;
    this.maxAlive = 0;
    this.aliveSum = 0;
    this.deathTick = -1;
    this.personaEvents = 0;
    this.orders = new Map();
  }

  /** Появление моба: мир + личность Системы A (сохранённая немезида, переопределения или новая). */
  spawn(kind, x, z, opts = {}) {
    const m = this.world.spawn(kind, x, z, opts);
    if (!m) return null;
    const key = opts.personaKey ?? `s${this.session}:${m.id}`;
    m.personaKey = key;
    this.engineId.set(m.id, key);
    const saved = opts.personaKey ? this.savedPersonas[opts.personaKey] : null;
    if (saved) this.engine.importEntity({ ...saved, id: key });
    else this.engine.register({ id: key, kind, ...(opts.persona ?? {}) });
    return m;
  }

  /** Ключ сущности Системы A для моба мира (или null). */
  personaKey(mobId) {
    return this.engineId.get(mobId) ?? null;
  }

  /**
   * Один тик: Директор видит итог прошлого тика → приказы; политика бота → действие; мир исполняет;
   * раз в 5 тиков — шаг Системы A.
   * @returns {boolean} жив ли бот после тика
   */
  step() {
    const t = ++this.t;
    const world = this.world;
    const dir = this.dir;
    const engine = this.engine;
    const engineId = this.engineId;
    const view = world.view();
    const b = world.bot;
    view.hint = { x: Math.floor(b.x / 16) * 16 + 8, z: Math.floor(b.z / 16) * 16 + 8, hpFrac: b.hp / 20 };
    if (this.stressRng && t > 1) {
      for (let k = 0; world.mobs.length < this.stressMobs && k < this.stressMobs; k++) {
        if (!this.stressSquad || this.stressSquad.members.size >= 5 || !dir.squads.squads.has(this.stressSquad.id)) this.stressSquad = dir.squads.create(t);
        if (!dir.forceSpawn(STRESS_KINDS[this.stressRng.int(0, STRESS_KINDS.length - 1)], { squad: this.stressSquad })) break;
      }
      view.mobs = world.mobs;
    }
    let t0 = 0;
    if (this.timing) {
      t0 = performance.now();
      this.starts[t - 1] = t0;
    }
    const out = dir.tick(view);
    if (this.timing) this.times[t - 1] = performance.now() - t0;
    this.orders = out.orders;
    this.lastEvents = out.events; // события Директора этого тика (для показа: оверлей, журнал)
    for (const e of out.events) {
      if (e.type === "persona") {
        const key = engineId.get(e.id);
        if (key) {
          engine.observe(key, e.event, e.data);
          this.personaEvents++;
        }
      } else if (e.type === "promoted" || e.type === "vanish") {
        // немезида и охотник, ушедший в тень, сохраняют характер: вернутся тем же
        const key = engineId.get(e.id);
        if (key && engine.has(key)) this.savedPersonas[key] = engine.exportEntity(key);
      }
    }
    const act = b.alive ? this.policy.act() : {};
    world.step(this.orders, act);
    if (world.mobs.length > this.maxAlive) this.maxAlive = world.mobs.length;
    this.aliveSum += world.mobs.length;
    if (t % 5 === 0) {
      this.simMs += 250;
      const e0 = this.timing ? performance.now() : 0;
      for (const m of world.mobs) {
        const key = engineId.get(m.id);
        const ctx = dir.contextFor(m.id);
        if (key && ctx) engine.context(key, ctx);
      }
      for (const [id, key] of engineId) if (!world.byId.has(id) && engine.has(key)) engine.unregister(key);
      engine.update(0.25);
      engine.drainUpdates();
      if (this.timing) this.engineTimes.push(performance.now() - e0);
    }
    if (!b.alive) {
      this.deathTick = t;
      return false;
    }
    return true;
  }

  /** Итог сессии (как у runSession). Вызывать один раз, после последнего тика. */
  finish({ logMobs = false } = {}) {
    const world = this.world;
    const dir = this.dir;
    const engine = this.engine;
    // сохранить характеры живых немезид на сцене
    for (const [id, key] of this.engineId) {
      if (dir.nemesis.nemesisOf(id) && engine.has(key)) this.savedPersonas[key] = engine.exportEntity(key);
    }
    const ended = dir.endSession();
    const s = world.bot.stats;
    const actions = dir.actionCounts();
    const result = {
      strategy: this.strategy,
      seed: this.seed,
      session: this.session,
      learn: this.learn,
      ticks: world.tick,
      died: this.deathTick >= 0,
      deathTick: this.deathTick,
      botHp: +world.bot.hp.toFixed(3),
      dealt: +s.damageDealt.toFixed(3),
      taken: +s.damageTaken.toFixed(3),
      efficiency: +cheeseEfficiency(s.damageDealt, s.damageTaken).toFixed(4),
      kills: s.kills,
      killCost: +s.killCost.toFixed(2),
      bot: { ...s, damageDealt: +s.damageDealt.toFixed(3), damageTaken: +s.damageTaken.toFixed(3), arrowsLeft: world.bot.arrows, blocksLeft: world.bot.blocks, steaksLeft: world.bot.steaks },
      mobs: { spawned: world.mobStats.spawned, died: world.mobStats.died, removed: world.mobStats.removed, byKind: world.mobStats.byKind, abilityUses: world.mobStats.abilityUses, maxAlive: this.maxAlive, meanAlive: +(this.aliveSum / Math.max(1, world.tick)).toFixed(2) },
      honesty: {
        telegraphs: world.mobStats.telegraphs,
        armedHits: world.mobStats.armedHits,
        unarmedRefused: world.mobStats.unarmedRefused,
        throughWallRefused: world.mobStats.throughWallRefused,
      },
      alien: dir.alien.state(),
      senses: { checks: dir.stats.senses + dir.brainList.reduce((a, b) => a + b.stats.senses, 0), deferred: dir.stats.senseDeferred, rays: dir.stats.rays, touches: dir.stats.touches, thinks: dir.stats.thinks + dir.brainList.reduce((a, b) => a + b.stats.thinks, 0) },
      director: {
        trials: dir.trials,
        cheese: dir.stats.cheese,
        phases: dir.stats.phases,
        phaseHistory: dir.menace.history,
        promotions: dir.stats.promotions,
        nemesisReturned: dir.stats.nemesisReturned,
        calls: dir.stats.calls,
        fieldsBuilt: dir.fieldsBuilt,
        actions,
      },
      personaEvents: this.personaEvents,
      matrix: ended.matrix,
      nemesis: ended.nemesis,
      habits: ended.habits,
      profile: ended.profile,
      personas: this.savedPersonas,
    };
    if (logMobs) {
      const pseed = this.personaSeed ?? this.seed;
      result.mobLog = dir.mobRecords().map((r) => ({ ...r, traits: r.personaKey ? makePersona({ seed: pseed, entityId: r.personaKey, kind: r.kind }).traits : null }));
    }
    if (this.timing) {
      result.tickMs = Array.from(this.times.subarray(0, world.tick));
      result.tickAt = Array.from(this.starts.subarray(0, world.tick));
      result.engineMs = this.engineTimes;
    }
    return result;
  }
}

const STRESS_KINDS = ["zombie", "zombie", "husk", "skeleton", "skeleton", "spider", "creeper", "pillager", "vindicator", "witch", "enderman", "drowned"];

/**
 * Одна сессия.
 * @param {object} o
 * @param {string} o.strategy стратегия бота (sim/bot.js)
 * @param {string} o.seed сид сервера (арена, личности)
 * @param {number} o.session номер сессии в серии
 * @param {object|null} [o.matrix] JSON матрицы
 * @param {object|null} [o.nemesis] JSON памяти немезид
 * @param {object} [o.personas] сохранённые характеры немезид (personaKey → экспорт Системы A)
 * @param {boolean} [o.learn] обучение матрицы
 * @param {string} [o.personaSeed] сид генератора личностей (по умолчанию = seed)
 * @param {boolean} [o.modulate] личности влияют на веса Utility AI (false — все мобы нейтральны: проверка, что
 *   сид личностей меняет поведение только через числа Системы A)
 * @param {number} [o.ticks]
 * @param {boolean} [o.timing] замер времени тика Директора (и обновления Системы A — отдельно): tickMs — длительности,
 *   tickAt — моменты начала по performance.now() (для сопоставления с паузами GC), engineMs — обновления Системы A
 * @param {number} [o.stressMobs] стресс-тест: перед каждым тиком сцена пополняется до stressMobs мобов вне
 *   бюджета (forceSpawn, отрядами по 5), бот бессмертен — нагрузка на Директора постоянна весь прогон
 * @param {boolean} [o.logMobs] итоги каждого моба: черты личности и счётчики решений (для проверки связи
 *   «характер → поведение» и различия сидов)
 * @param {(tick: number, world: World, director: AIDirector) => void} [o.onTick]
 */
export function runSession({ strategy, seed, session = 1, matrix = null, nemesis = null, personas = {}, learn = true, personaSeed = null, modulate = true, ticks = SESSION_TICKS, timing = false, stressMobs = 0, logMobs = false, onTick = null, style = "horde", habits = null, profile = null, noLook = [], arena = null, policy = null }) {
  const s = new HunterSession({ strategy, seed, session, matrix, nemesis, personas, learn, personaSeed, modulate, ticks, timing, stressMobs, style, habits, profile, noLook, arena, policy });
  for (let t = 1; t <= ticks; t++) {
    const alive = s.step();
    if (onTick) onTick(t, s.world, s.dir);
    if (!alive) break;
  }
  return s.finish({ logMobs });
}

/**
 * Сценарий: серия сессий одного сервера с переносом матрицы и немезид.
 * @returns {object} {strategy, seed, learn, sessions: [...итоги без больших полей], efficiency: [...]}
 */
export function runScenario({ strategy, seed, sessions = 6, learn = true, ticks = SESSION_TICKS, personaSeed = null, style = "horde", arena = null, policy = null }) {
  let matrix = null;
  let nemesis = null;
  let habits = null;
  let profile = null;
  let personas = {};
  const out = [];
  for (let k = 1; k <= sessions; k++) {
    const r = runSession({ strategy, seed, session: k, matrix, nemesis, personas, learn, ticks, personaSeed, style, habits, profile, arena, policy });
    matrix = r.matrix;
    nemesis = r.nemesis;
    habits = r.habits;
    profile = r.profile;
    personas = r.personas;
    const { personas: _p, matrix: _m, nemesis: _n, ...rest } = r;
    out.push(rest);
  }
  return { strategy, seed, learn, sessions: out, efficiency: out.map((r) => r.efficiency), matrix, nemesis, habits, profile };
}

export { BRAIN_ACTIONS };
