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
export function runSession({ strategy, seed, session = 1, matrix = null, nemesis = null, personas = {}, learn = true, personaSeed = null, modulate = true, ticks = SESSION_TICKS, timing = false, stressMobs = 0, logMobs = false, onTick = null }) {
  const arena = makeArena(arenaFor(strategy), seed);
  const world = new World({ grid: arena.grid, seed: `${seed}:s${session}`, botStart: arena.botStart, immortal: stressMobs > 0 });
  let simMs = 0;
  const engine = new CharacterEngine({ seed: personaSeed ?? seed, llm: null, now: () => simMs });
  const engineId = new Map(); // id моба мира → id сущности Системы A
  const savedPersonas = { ...personas };
  const spawn = (kind, x, z, opts = {}) => {
    const m = world.spawn(kind, x, z, opts);
    if (!m) return null;
    const key = opts.personaKey ?? `s${session}:${m.id}`;
    m.personaKey = key;
    engineId.set(m.id, key);
    const saved = opts.personaKey ? savedPersonas[opts.personaKey] : null;
    if (saved) engine.importEntity({ ...saved, id: key });
    else engine.register({ id: key, kind });
    return m;
  };
  const dir = new AIDirector({
    seed: `${seed}:s${session}`,
    grid: arena.grid,
    spawn,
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
  const stressRng = stressMobs > 0 ? new Rng(`stress:${seed}:s${session}`) : null;
  const STRESS_KINDS = ["zombie", "zombie", "husk", "skeleton", "skeleton", "spider", "creeper", "pillager", "vindicator", "witch", "enderman", "drowned"];
  let stressSquad = null;
  const policy = makePolicy(strategy, world, arena.meta);
  const times = timing ? new Float64Array(ticks) : null;
  const starts = timing ? new Float64Array(ticks) : null;
  const engineTimes = timing ? [] : null;
  let maxAlive = 0;
  let aliveSum = 0;
  let deathTick = -1;
  let personaEvents = 0;
  let orders = new Map();
  for (let t = 1; t <= ticks; t++) {
    const view = world.view();
    const b = world.bot;
    view.hint = { x: Math.floor(b.x / 16) * 16 + 8, z: Math.floor(b.z / 16) * 16 + 8, hpFrac: b.hp / 20 };
    if (stressRng && t > 1) {
      for (let k = 0; world.mobs.length < stressMobs && k < stressMobs; k++) {
        if (!stressSquad || stressSquad.members.size >= 5 || !dir.squads.squads.has(stressSquad.id)) stressSquad = dir.squads.create(t);
        if (!dir.forceSpawn(STRESS_KINDS[stressRng.int(0, STRESS_KINDS.length - 1)], { squad: stressSquad })) break;
      }
      view.mobs = world.mobs;
    }
    let t0 = 0;
    if (timing) {
      t0 = performance.now();
      starts[t - 1] = t0;
    }
    const out = dir.tick(view);
    if (timing) times[t - 1] = performance.now() - t0;
    orders = out.orders;
    for (const e of out.events) {
      if (e.type === "persona") {
        const key = engineId.get(e.id);
        if (key) {
          engine.observe(key, e.event, e.data);
          personaEvents++;
        }
      } else if (e.type === "promoted") {
        const key = engineId.get(e.id);
        if (key) savedPersonas[key] = engine.exportEntity(key);
      }
    }
    const act = b.alive ? policy.act() : {};
    world.step(orders, act);
    if (world.mobs.length > maxAlive) maxAlive = world.mobs.length;
    aliveSum += world.mobs.length;
    if (t % 5 === 0) {
      simMs += 250;
      const e0 = timing ? performance.now() : 0;
      for (const m of world.mobs) {
        const key = engineId.get(m.id);
        const ctx = dir.contextFor(m.id);
        if (key && ctx) engine.context(key, ctx);
      }
      for (const [id, key] of engineId) if (!world.byId.has(id) && engine.has(key)) engine.unregister(key);
      engine.update(0.25);
      engine.drainUpdates();
      if (timing) engineTimes.push(performance.now() - e0);
    }
    if (onTick) onTick(t, world, dir);
    if (!b.alive) {
      deathTick = t;
      break;
    }
  }
  // сохранить характеры живых немезид на сцене
  for (const [id, key] of engineId) {
    if (dir.nemesis.nemesisOf(id) && engine.has(key)) savedPersonas[key] = engine.exportEntity(key);
  }
  const ended = dir.endSession();
  const s = world.bot.stats;
  const actions = dir.actionCounts();
  const result = {
    strategy,
    seed,
    session,
    learn,
    ticks: world.tick,
    died: deathTick >= 0,
    deathTick,
    botHp: +world.bot.hp.toFixed(3),
    dealt: +s.damageDealt.toFixed(3),
    taken: +s.damageTaken.toFixed(3),
    efficiency: +cheeseEfficiency(s.damageDealt, s.damageTaken).toFixed(4),
    kills: s.kills,
    killCost: +s.killCost.toFixed(2),
    bot: { ...s, damageDealt: +s.damageDealt.toFixed(3), damageTaken: +s.damageTaken.toFixed(3), arrowsLeft: world.bot.arrows, blocksLeft: world.bot.blocks, steaksLeft: world.bot.steaks },
    mobs: { spawned: world.mobStats.spawned, died: world.mobStats.died, byKind: world.mobStats.byKind, abilityUses: world.mobStats.abilityUses, maxAlive, meanAlive: +(aliveSum / Math.max(1, world.tick)).toFixed(2) },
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
    personaEvents,
    matrix: ended.matrix,
    nemesis: ended.nemesis,
    personas: savedPersonas,
  };
  if (logMobs) {
    const pseed = personaSeed ?? seed;
    result.mobLog = dir.mobRecords().map((r) => ({ ...r, traits: r.personaKey ? makePersona({ seed: pseed, entityId: r.personaKey, kind: r.kind }).traits : null }));
  }
  if (timing) {
    result.tickMs = Array.from(times.subarray(0, world.tick));
    result.tickAt = Array.from(starts.subarray(0, world.tick));
    result.engineMs = engineTimes;
  }
  return result;
}

/**
 * Сценарий: серия сессий одного сервера с переносом матрицы и немезид.
 * @returns {object} {strategy, seed, learn, sessions: [...итоги без больших полей], efficiency: [...]}
 */
export function runScenario({ strategy, seed, sessions = 6, learn = true, ticks = SESSION_TICKS, personaSeed = null }) {
  let matrix = null;
  let nemesis = null;
  let personas = {};
  const out = [];
  for (let k = 1; k <= sessions; k++) {
    const r = runSession({ strategy, seed, session: k, matrix, nemesis, personas, learn, ticks, personaSeed });
    matrix = r.matrix;
    nemesis = r.nemesis;
    personas = r.personas;
    const { personas: _p, matrix: _m, nemesis: _n, ...rest } = r;
    out.push(rest);
  }
  return { strategy, seed, learn, sessions: out, efficiency: out.map((r) => r.efficiency), matrix, nemesis };
}

export { BRAIN_ACTIONS };
