/**
 * Двухуровневый ИИ-Директор (Система B, чистая математика, цель < 2 мс на тик при 30 сущностях).
 *
 * Макро-уровень (раз в секунду): шкала угрозы и фазы (разведка → давление → пик → передышка), бюджет
 * и состав волн, места появления вне взгляда игрока, распознавание сырных приёмов (раз в 10 тиков),
 * испытания контрмер по Anti-Cheese Adaptation Matrix, повышение и возвращение немезид.
 * Микро-уровень (каждый тик): органы чувств каждого моба → сенсорная память → Utility AI (раз в 5 тиков
 * со сдвигом) → дерево поведения → приказ миру. Отряды делятся донесениями с задержкой.
 *
 * Два мозга (M16, как у Чужого в Alien: Isolation). Макро-уровень знает всё: где игрок (view.bot) и куда он идёт;
 * по этому он считает угрозу, выбирает места появления вне взгляда, частоту мышления мобов (дальние думают реже)
 * и раздаёт задачи (alien.js): «прочесать район» (район радиусом 16–24 блока со смещённым центром — никогда не
 * точка), «засада», «уйти в тень». Мозги мобов знают только то, что увидели (конус, накопление уверенности),
 * услышали (стены и высота глушат) и почувствовали (удар) — memory.js; бьют только подтверждённую цель и только
 * после предупреждения 0.5–1 с (brain.js STRIKE). Карту блоков Директор знает (это сервер).
 *
 * Такты (M16): чувства моба — раз в 2 тика в тревоге, 3 рядом (≤ 24 блоков), 5 дальше, 10 вдали (> 48); решение —
 * раз в 5/7/10 тиков вразбивку по id; лучи (видимость, слух) — не больше rayBudget за тик (остальные проверки
 * переносятся на следующий тик по кругу). Время тика мерится; живой Директор с timeBudgetMs растягивает такты
 * (×1…×3), если тик дольше бюджета.
 *
 * Личность (Система A) приходит только числами: personaOf(id) → PersonaState (множители действий,
 * пороги). Наружу Директор отдаёт события для Системы A и оверлея (persona-события по EVENT_TYPES).
 */
import { Rng } from "../../core/src/rng.js";
import { pushCapped } from "../../core/src/ring-buffer.js";
import { MOBS } from "./mobs.js";
import { LazyField, MAX_EDGE, stepAlong, PROFILES, UNREACHABLE, moveCost, WATER } from "./grid.js";
import { MemoryMap, SensoryMemory, sense, SENSE } from "./memory.js";
import { SquadManager } from "./squad.js";
import { CheeseDetector, AntiCheeseMatrix, COUNTERS, counterCost, TACTIC_COUNTERS } from "./cheese.js";
import { NemesisMemory } from "./nemesis.js";
import { MenaceGauge, PHASE_BUDGET } from "./menace.js";
import { MobBrain, NEUTRAL_PERSONA, BRAIN_ACTIONS } from "./brain.js";
import { AlienLayer } from "./alien.js";

export const DIRECTOR = Object.freeze({
  maxAlive: 30,
  decideEvery: 5,
  detectEvery: 10,
  macroEvery: 20,
  fieldCache: 64,
  // новых полей за тик: по клеткам карты, а не штукам. 3 поля арены 64×64 симулятора; на живой карте 112×112 — одно
  // (первое за тик заводится всегда). Поле ленивое (LazyField): строится круг до спрашивающего моба, а не вся карта
  fieldCellsPerTick: 3 * 64 * 64,
  spawnRing: [14, 24],
  spawnsPerSecond: 3,
  trialWindow: 400,
  trialMaxTicks: 900,
  trialAbandon: 100,
  musterMax: 600,
  trialGap: 40,
  /** «Чужой»: испытание кончено, если в нём никого нет столько тиков (смена не пришла). */
  trialRegroup: 200,
  trialDamage: 5,
  callRange: 24,
  callCooldown: 200,
  exactGoalRange: 10,
  nemesisReturnChance: 0.08,
  /** Такты чувств: в тревоге (цель известна, бой), рядом, дальше, вдали. */
  senseEvery: Object.freeze({ alert: 2, near: 3, mid: 5, far: 10 }),
  /** Такты решения (Utility AI): рядом, дальше, вдали. */
  thinkEvery: Object.freeze({ near: 5, mid: 7, far: 10 }),
  /** Границы «рядом» и «дальше» (блоков от игрока). */
  lod: Object.freeze({ near: 24, mid: 48 }),
  /** Лучей (видимость, слух) на тик. */
  rayBudget: 64,
  /** Шумы помнятся столько тиков (моб, проверяющий чувства реже, услышит и прошедший шум). */
  noiseKeep: 10,
  /** Записей в журналах ушедших мобов и испытаний: сессии симулятора — десятки, а стрим идёт часами. */
  logKeep: 1024,
});

/** Базовый состав волн по фазе (веса видов). */
const WAVE_WEIGHTS = Object.freeze({
  scout: { zombie: 3, spider: 2, skeleton: 1 },
  pressure: { zombie: 4, husk: 1, skeleton: 2.5, spider: 2, creeper: 1.2, pillager: 0.8, vindicator: 0.6, witch: 0.5, enderman: 0.4, drowned: 0.3 },
  peak: { zombie: 4, husk: 1, skeleton: 2.5, spider: 2, creeper: 1.2, pillager: 0.8, vindicator: 0.6, witch: 0.5, enderman: 0.4, drowned: 0.3 },
  relief: {},
});

const PROFILE_KEYS = Object.keys(PROFILES);
const PROFILE_INDEX = Object.fromEntries(PROFILE_KEYS.map((k, i) => [k, i]));

const SQUAD_PLAN = Object.freeze({ surround: "surround", sync_strike: "sync", zigzag: "assault", siege: "assault" });

export class AIDirector {
  /**
   * @param {object} o
   * @param {string} o.seed сид Директора (случайность макро-уровня; личности — в Системе A)
   * @param {import("./grid.js").Grid} o.grid карта
   * @param {(kind: string, x: number, z: number, opts: object) => object|null} o.spawn появление моба
   *   (сервер/симулятор), возвращает моба мира или null
   * @param {AntiCheeseMatrix} [o.matrix] матрица (сохраняется между сессиями)
   * @param {NemesisMemory} [o.nemesis] память немезид (сохраняется между сессиями)
   * @param {(id: number) => object|null} [o.personaOf] PersonaState моба от Системы A
   * @param {number} [o.maxAlive]
   */
  constructor({
    seed,
    grid,
    spawn,
    despawn = null,
    matrix = new AntiCheeseMatrix(),
    nemesis = new NemesisMemory(),
    personaOf = null,
    maxAlive = DIRECTOR.maxAlive,
    style = "horde",
    huntersMax = 3,
    habits = null,
    profile = null,
    noLook = [],
    timeBudgetMs = 0,
  }) {
    if (style !== "horde" && style !== "alien") throw new Error(`AIDirector: неизвестный режим ${style}`);
    this.seed = String(seed);
    this.grid = grid;
    this.spawnFn = spawn;
    this.despawnFn = despawn;
    this.style = style;
    this.huntersMax = Math.max(1, Math.min(3, huntersMax | 0));
    this.timeBudgetMs = timeBudgetMs;
    this.externalProfile = false;
    this.matrix = matrix;
    this.nemesis = nemesis;
    this.personaOf = personaOf;
    this.maxAlive = maxAlive;
    this.rng = new Rng(`director:${seed}`);
    this.trialRng = new Rng(`director-trials:${seed}`);
    this.map = new MemoryMap(grid.w, grid.d);
    this.squads = new SquadManager();
    this.detector = new CheeseDetector(grid);
    this.menace = new MenaceGauge();
    this.brains = new Map(); // id → MobBrain
    this.mobLog = []; // итоги ушедших мобов (mobRecord), последние logKeep
    this.mobs = new Map(); // id → моб мира
    this.intel = new SensoryMemory(); // свежайшее, что знают мобы (для макро-уровня)
    this.fields = new Map();
    this.fieldBuilds = 0;
    this.fieldCells = 0;
    this.fieldsBuilt = 0;
    this.budget = 0;
    this.damageSince = 0;
    this.hint = null;
    this.trial = null;
    this.plan = null; // выбранная контрмера, на которую копится бюджет
    this.trialCooldownUntil = 0;
    this.trials = []; // итоги испытаний контрмер, последние logKeep
    this.lowHpNotified = -1e9;
    this.waveSquad = null;
    this.nextOffset = 0;
    this.tickNo = 0;
    this.out = { orders: new Map(), events: [] };
    this.carry = []; // события вызовов между тиками (forceSpawn) — уйдут с ближайшим тиком
    this.inTick = false;
    this.stats = { spawned: {}, spawnedTotal: 0, nemesisReturned: 0, promotions: 0, calls: 0, actions: new Uint32Array(BRAIN_ACTIONS.length), cheese: {}, phases: {}, senses: 0, senseDeferred: 0, thinks: 0, rays: 0, touches: 0, vanished: 0 };
    this.brainList = []; // мозги по порядку регистрации (проверки чувств — по кругу)
    this.senseCursor = 0;
    this.cost = { rays: 0 };
    this.noiseLog = [];
    this.truth = null;
    this.load = { lastMs: 0, emaMs: 0, scale: 1 };
    this.alien = new AlienLayer(this, { habits, profile, noLook });
  }

  // ------------------------------------------------------------------ доступ для мозгов

  phase() {
    return this.menace.phase;
  }

  activeTactic() {
    return this.detector.active;
  }

  persona(id) {
    return (this.personaOf && this.personaOf(id)) || NEUTRAL_PERSONA;
  }

  hasLead() {
    return this.map.hottest() !== null || this.alien.area !== null;
  }

  /** Куда идти искать: самая горячая клетка карты памяти или точка района Директора (не точка игрока). */
  leadPoint(brain) {
    const hot = this.map.hottest();
    const r = this.rng;
    if (hot && r.chance(0.7)) return { x: hot.x + r.range(-3, 3), z: hot.z + r.range(-3, 3) };
    const a = this.alien.area;
    if (a) {
      const ang = r.range(0, 2 * Math.PI);
      const rr = a.r * Math.sqrt(r.float());
      return { x: a.x + Math.cos(ang) * rr, z: a.z + Math.sin(ang) * rr };
    }
    const m = this.mobs.get(brain.id);
    return { x: m.x + r.range(-10, 10), z: m.z + r.range(-10, 10) };
  }

  /** Район поиска для мозга без своей зацепки: задача «прочесать», иначе район Директора, иначе жар карты. */
  searchArea(brain) {
    if (brain.task?.type === "sweep") return brain.task;
    if (this.alien.area) return this.alien.area;
    const hot = this.map.hottest();
    return hot ? { x: hot.x, z: hot.z, r: 8, source: "heat" } : null;
  }

  /** Зона без взгляда: туда не ведут поиск, засады и возвращения. */
  noLook(x, z) {
    return this.alien.inNoLook(x, z);
  }

  /** Места, где игрок уже прятался (привычка hide_spot): ветка «проверять укрытия» ищет там первым делом. */
  hideSpots() {
    return this.alien.habits.spots;
  }

  /**
   * Где пловец выйдет из воды. Плывёт — первый берег по ходу (луч до 24 блоков): сухая стоячая клетка у воды.
   * Стоит в воде или луч берега не нашёл — сухая клетка у воды, ближайшая к точке, куда он доплывёт за 2 с; при
   * равенстве — ближе к мобу (fromX, fromZ). Зоны без взгляда исключены. null — берега в 10 блоках нет.
   */
  waterExit(x, z, vx = 0, vz = 0, fromX = x, fromZ = z) {
    const g = this.grid;
    const v = Math.hypot(vx, vz);
    // берег — сухая клетка, где можно стоять: ровная или ступень. В живом срезе ноги пловца — в верхнем блоке воды,
    // на блок ниже пола берега, и у клетки берега у воды h 1 над соседом-водой (live/terrain.js)
    const shore = (j) => {
      if (j < 0 || g.liquid[j] || g.window[j] || g.h[j] > 1) return null;
      const cx = (j % g.w) + 0.5;
      const cz = Math.floor(j / g.w) + 0.5;
      if (this.noLook(cx, cz)) return null;
      for (const [a, c] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const n = g.cellAt(cx + a, cz + c);
        if (n >= 0 && g.liquid[n] === WATER) return { x: cx, z: cz };
      }
      return null;
    };
    if (v > 0.02) {
      const ux = vx / v;
      const uz = vz / v;
      for (let k = 1; k <= 48; k++) {
        const j = g.cellAt(x + ux * k * 0.5, z + uz * k * 0.5);
        if (j < 0) break;
        if (g.liquid[j] === WATER) continue;
        const hit = shore(j);
        if (hit) return hit;
        break; // суша без берега (стена, обрыв): дальше луч не смотрит
      }
    }
    const px = x + vx * 40;
    const pz = z + vz * 40;
    let best = null;
    let bv = Infinity;
    for (let r = 0; r <= 10; r++) {
      for (let ox = -r; ox <= r; ox++) {
        for (let oz = -r; oz <= r; oz++) {
          if (Math.max(Math.abs(ox), Math.abs(oz)) !== r) continue;
          const hit = shore(g.cellAt(px + ox, pz + oz));
          if (!hit) continue;
          const val = Math.hypot(hit.x - px, hit.z - pz) + Math.hypot(hit.x - fromX, hit.z - fromZ) * 0.1;
          if (val < bv) {
            bv = val;
            best = hit;
          }
        }
      }
      if (best) return best;
    }
    return null;
  }

  /**
   * Счёт поиска по памяти мест пряток (ветка check_hideouts) для отчётов и живой проверки: planned — мест в плане
   * поиска, visited — моб дошёл до такого места.
   */
  noteSpots(kind, n) {
    const st = this.alien.stats;
    if (kind === "planned") st.spotsPlanned += n;
    else if (kind === "visited") st.spotsVisited += n;
  }

  /** Ожидание у выхода из воды (ветка wait_exit): start — новый заход ожидания, иначе ещё один тик. */
  noteExitWait(start) {
    const st = this.alien.stats;
    if (start) st.exitWaits++;
    st.exitWaitTicks++;
  }

  /** Профиль охотников от Системы A (LLM): проверен по границам; правила без LLM больше его не трогают. */
  setProfile(p, by = "llm") {
    this.externalProfile = true;
    return this.alien.setProfile(p, by);
  }

  /**
   * Поле расстояний профиля до клетки (кеш по версии карты; новых полей за тик — по бюджету клеток fieldCellsPerTick).
   * Поле ленивое: читать f.dist можно только после f.settle(клетка) или f.settleTo(расстояние).
   * @returns {LazyField|null}
   */
  fieldFor(profile, cell, build = true) {
    const g = this.grid;
    const key = (g.version * PROFILE_KEYS.length + PROFILE_INDEX[profile]) * g.n + cell;
    const f = this.fields.get(key);
    if (f) {
      this.fields.delete(key);
      this.fields.set(key, f);
      return f;
    }
    if (!build || (this.fieldBuilds > 0 && this.fieldCells + g.n > DIRECTOR.fieldCellsPerTick)) return null;
    this.fieldBuilds++;
    this.fieldCells += g.n;
    this.fieldsBuilt++;
    // вытесненное поле переиспользуется со всеми массивами (без мусора для сборщика)
    let spare = null;
    while (this.fields.size >= DIRECTOR.fieldCache) {
      const old = this.fields.keys().next().value;
      spare = this.fields.get(old);
      this.fields.delete(old);
    }
    const nf = spare ? spare.reset(g, cell, PROFILES[profile]) : new LazyField(g, cell, PROFILES[profile]);
    this.fields.set(key, nf);
    return nf;
  }

  /**
   * Клетка-цель поля: вблизи (≤ 10 блоков) — точная; издали — центр её квадрата 3×3, если там можно стоять
   * (мобы, бегущие к одной цели издалека, делят одно поле; вблизи переходят на точное).
   */
  goalCell(profile, x, z, fromX, fromZ) {
    const g = this.grid;
    const exact = g.cellAt(x, z);
    if (exact < 0 || Math.hypot(x - fromX, z - fromZ) <= DIRECTOR.exactGoalRange) return exact;
    const cx = Math.floor(x / 3) * 3 + 1;
    const cz = Math.floor(z / 3) * 3 + 1;
    if (!g.inside(cx, cz)) return exact;
    const j = g.idx(cx, cz);
    return g.h[j] === 0 && !g.window[j] && moveCost(g, j, PROFILES[profile]) > 0 ? j : exact;
  }

  /** Цель недостижима пешком для профиля мозга (по уже построенному полю). */
  pathless(brain, mob, mem) {
    if (mem.tick < -1e8) return false;
    const g = this.grid;
    const goal = this.goalCell(brain.profile, mem.x, mem.z, mob.x, mob.z);
    const here = g.cellAt(mob.x, mob.z);
    if (goal < 0 || here < 0 || goal === here) return false;
    const f = this.fieldFor(brain.profile, goal, false);
    return !!f && f.settle(here) === UNREACHABLE;
  }

  /** Игрок в комнате или на острове (внутренний обход не вышел наружу). */
  enclosedTarget() {
    const e = this.detector.encl;
    return !!e && !e.innerEscaped && this.detector.enclVersion === this.grid.version;
  }

  unawareShare(sq, now, selfId) {
    let n = 0;
    let u = 0;
    for (const id of sq.members) {
      if (id === selfId) continue;
      const b = this.brains.get(id);
      if (!b) continue;
      n++;
      if (!b.mem.known(now)) u++;
    }
    return n ? u / n : 0;
  }

  setDir(o, brain, x, z, speed) {
    const d = brain.dirBuf;
    d.x = x;
    d.z = z;
    o.dir = d;
    o.speedMul = speed;
  }

  /** Направление к точке по полю расстояний (вблизи и без поля — напрямую). */
  steerTo(m, profile, x, z, o, speed) {
    const g = this.grid;
    const goal = this.goalCell(profile, x, z, m.x, m.z);
    const here = g.cellAt(m.x, m.z);
    const brain = this.brains.get(m.id);
    if (goal >= 0 && here >= 0 && goal !== here) {
      const f = this.fieldFor(profile, goal);
      // спуск смотрит только на соседей ближе к цели: окончательной клетки моба достаточно
      if (f && f.settle(here) !== UNREACHABLE) {
        const s = stepAlong(g, f.dist, m.x, m.z, PROFILES[profile]);
        if (s) {
          this.setDir(o, brain, s.x, s.z, speed);
          return true;
        }
      }
    }
    return this.steerDirect(m, x, z, o, speed);
  }

  steerDirect(m, x, z, o, speed) {
    const dx = x - m.x;
    const dz = z - m.z;
    const L = Math.hypot(dx, dz);
    if (L < 0.15) return false;
    this.setDir(o, this.brains.get(m.id), dx / L, dz / L, speed);
    return true;
  }

  /** Прочь от точки: вверх по полю расстояний до неё (обходя стены), без поля — напрямую. */
  steerAway(m, profile, x, z, o, speed) {
    const g = this.grid;
    const goal = g.cellAt(x, z);
    const here = g.cellAt(m.x, m.z);
    const lf = goal >= 0 ? this.fieldFor(profile, goal) : null;
    if (lf && here >= 0 && lf.settle(here) !== UNREACHABLE) {
      // подъём смотрит на соседей дальше от цели: достроить до расстояния клетки + самое дорогое ребро
      lf.settleTo(lf.dist[here] + MAX_EDGE);
      const f = lf.dist;
      const cx = here % g.w;
      const cz = (here - cx) / g.w;
      let best = f[here];
      let bx = 0;
      let bz = 0;
      const p = PROFILES[profile];
      for (let ox = -1; ox <= 1; ox++) {
        for (let oz = -1; oz <= 1; oz++) {
          if (!ox && !oz) continue;
          if (!g.inside(cx + ox, cz + oz)) continue;
          const j = g.idx(cx + ox, cz + oz);
          if (f[j] === UNREACHABLE || f[j] <= best || moveCost(g, j, p) === 0) continue;
          if (ox && oz && (moveCost(g, g.idx(cx + ox, cz), p) === 0 || moveCost(g, g.idx(cx, cz + oz), p) === 0)) continue;
          best = f[j];
          bx = cx + ox + 0.5 - m.x;
          bz = cz + oz + 0.5 - m.z;
        }
      }
      const L = Math.hypot(bx, bz);
      if (L > 1e-6) {
        this.setDir(o, this.brains.get(m.id), bx / L, bz / L, speed);
        return true;
      }
    }
    return this.steerDirect(m, 2 * m.x - x, 2 * m.z - z, o, speed);
  }

  /** Стрейф: поперёк направления на точку. */
  strafe(m, x, z, o, sign, speed) {
    const dx = x - m.x;
    const dz = z - m.z;
    const L = Math.hypot(dx, dz) || 1;
    this.setDir(o, this.brains.get(m.id), (-dz / L) * sign, (dx / L) * sign, speed);
    return true;
  }

  standable(j) {
    const g = this.grid;
    return j >= 0 && g.h[j] === 0 && !g.liquid[j] && !g.window[j];
  }

  /** Укрытие: точка без линии видимости от цели на дистанции [rMin, rMax], ближе к мобу. */
  findCover(m, tx, ty, tz, rMin, rMax) {
    const g = this.grid;
    const r = this.rng;
    let best = { x: m.x, z: m.z };
    let bv = -Infinity;
    const base = Math.atan2(m.z - tz, m.x - tx);
    for (let k = 0; k < 12; k++) {
      const a = base + (k - 5.5) * 0.35 + r.range(-0.1, 0.1);
      const rad = rMin + (rMax - rMin) * ((k % 3) / 2);
      const x = tx + Math.cos(a) * rad;
      const z = tz + Math.sin(a) * rad;
      const j = g.cellAt(x, z);
      if (!this.standable(j)) continue;
      const cx = (j % g.w) + 0.5;
      const cz = Math.floor(j / g.w) + 0.5;
      const hidden = !g.los(tx, ty + 1.62, tz, cx, 1.6, cz);
      const v = (hidden ? 3 : 0) - Math.hypot(cx - m.x, cz - m.z) * 0.08 - this.map.dangerAt(cx, cz) * 0.3;
      if (v > bv) {
        bv = v;
        best = { x: cx, z: cz };
      }
    }
    return best;
  }

  /** Огневая позиция: на кольце [rMin, rMax] вокруг цели, с линией видимости, свой угол для каждого стрелка. */
  findFiringSpot(m, tx, ty, tz, rMin, rMax, salt) {
    const g = this.grid;
    const own = Math.atan2(m.z - tz, m.x - tx) + ((salt % 5) - 2) * 0.5;
    let best = null;
    let bv = -Infinity;
    for (let k = 0; k < 16; k++) {
      const a = own + (k - 7.5) * 0.25;
      const rad = rMin + (rMax - rMin) * ((k % 3) / 2);
      const x = tx + Math.cos(a) * rad;
      const z = tz + Math.sin(a) * rad;
      const j = g.cellAt(x, z);
      if (!this.standable(j)) continue;
      const cx = (j % g.w) + 0.5;
      const cz = Math.floor(j / g.w) + 0.5;
      if (!g.los(cx, 1.6, cz, tx, ty + 1.62, tz)) continue;
      const v = -Math.hypot(cx - m.x, cz - m.z) * 0.15 - Math.abs(k - 7.5) * 0.2;
      if (v > bv) {
        bv = v;
        best = { x: cx, z: cz };
      }
    }
    return best;
  }

  /** Свободная сухая клетка рядом с целью (для телепорта), ближайшая к (fx, fz). */
  cellNear(tx, tz, fx, fz) {
    const g = this.grid;
    const tc = g.cellAt(tx, tz);
    let best = -1;
    let bv = Infinity;
    for (let r = 1; r <= 2 && best < 0; r++) {
      for (let ox = -r; ox <= r; ox++) {
        for (let oz = -r; oz <= r; oz++) {
          if (Math.max(Math.abs(ox), Math.abs(oz)) !== r) continue;
          const j = g.cellAt(tx + ox, tz + oz);
          if (j < 0 || j === tc || !this.standable(j)) continue;
          const cx = (j % g.w) + 0.5;
          const cz = Math.floor(j / g.w) + 0.5;
          const d = Math.hypot(cx - fx, cz - fz);
          if (d < bv) {
            bv = d;
            best = j;
          }
        }
      }
    }
    return best;
  }

  /** Стена постройки для пролома: ломаемый столб ≥ 2 у цели (до 4 клеток), ближе к мобу и к цели. */
  wallToBreach(brain, m, targetCell) {
    const g = this.grid;
    const bb = brain.bb;
    if (bb.wall && bb.wall.version === g.version && g.h[bb.wall.cell] >= 2) return bb.wall.cell;
    const tx = targetCell % g.w;
    const tz = (targetCell - tx) / g.w;
    let best = -1;
    let bv = Infinity;
    for (let oz = -4; oz <= 4; oz++) {
      for (let ox = -4; ox <= 4; ox++) {
        if (!g.inside(tx + ox, tz + oz)) continue;
        const j = g.idx(tx + ox, tz + oz);
        if (g.h[j] < 2 || g.breakable(j) <= 0) continue;
        const cx = tx + ox + 0.5;
        const cz = tz + oz + 0.5;
        const v = Math.hypot(cx - m.x, cz - m.z) + 0.7 * Math.hypot(ox, oz);
        if (v < bv) {
          bv = v;
          best = j;
        }
      }
    }
    bb.wall = best >= 0 ? { cell: best, version: g.version } : null;
    return best;
  }

  /** Зов стаи: свежая память мозга мгновенно передаётся всем мобам в 24 блоках. */
  call(brain, now) {
    if (now < brain.callReadyAt) return false;
    brain.callReadyAt = now + DIRECTOR.callCooldown;
    const m = this.mobs.get(brain.id);
    let told = 0;
    for (const b of this.brains.values()) {
      if (b === brain) continue;
      const o = this.mobs.get(b.id);
      if (Math.hypot(o.x - m.x, o.z - m.z) > DIRECTOR.callRange) continue;
      if (b.mem.adopt(brain.mem, now, SENSE.sharedTau)) told++;
    }
    this.stats.calls++;
    this.emit({ type: "call", id: brain.id, told });
    return true;
  }

  // ------------------------------------------------------------------ регистрация мобов

  /** Моб появился (по приказу Директора): мозг, отряд, учёт немезид. */
  register(mob, { squad = null, counter = null, tactic = null, nemesisId = null, now = this.tickNo, hunter = false } = {}) {
    // решения вразбивку по id сущности: нагрузка тиков ровная
    const brain = new MobBrain(mob, { offset: mob.id % DIRECTOR.decideEvery, now, seed: this.seed });
    brain.counter = counter;
    brain.tactic = tactic;
    brain.hunter = !!hunter;
    this.alien.tune(brain);
    this.brains.set(mob.id, brain);
    this.brainList.push(brain);
    this.mobs.set(mob.id, mob);
    if (squad) this.squads.join(mob.id, squad);
    const personaKey = (nemesisId && this.nemesis.record(nemesisId)?.personaKey) || mob.personaKey || mob.id;
    this.nemesis.track(mob.id, { kind: mob.kind, personaKey, nemesisId });
    this.stats.spawned[mob.kind] = (this.stats.spawned[mob.kind] ?? 0) + 1;
    this.stats.spawnedTotal++;
    return brain;
  }

  unregister(id) {
    const b = this.brains.get(id);
    if (!b) return;
    for (let i = 0; i < BRAIN_ACTIONS.length; i++) this.stats.actions[i] += b.counts[i];
    pushCapped(this.mobLog, this.mobRecord(b), DIRECTOR.logKeep);
    this.stats.senses += b.stats.senses;
    this.stats.thinks += b.stats.thinks;
    this.brains.delete(id);
    const k = this.brainList.indexOf(b);
    if (k >= 0) this.brainList.splice(k, 1);
    this.mobs.delete(id);
    this.squads.leave(id);
    // «Чужой»: место выбывшего охотника в испытании освобождается, его вид снова нужен (замена придёт по лимиту)
    if (this.trial?.units.delete(id) && this.trial.need) this.trial.need.push(b.kind);
  }

  /** Моб ушёл со сцены живым (исчез из мира, убран хостом): немезида помнит, что осталась непобеждённой. */
  left(id) {
    this.nemesis.onMobLeft(id);
    this.unregister(id);
  }

  mobRecord(b) {
    const m = this.mobs.get(b.id);
    return { id: b.id, kind: b.kind, personaKey: m?.personaKey ?? null, counts: Array.from(b.counts) };
  }

  /** Решения мобов сессии (последние logKeep ушедших и живые): вид, ключ личности, счётчики действий по BRAIN_ACTIONS. */
  mobRecords() {
    return [...this.mobLog, ...[...this.brains.values()].map((b) => this.mobRecord(b))];
  }

  /** Гистограмма выбранных действий (все мобы сессии, включая погибших). */
  actionCounts() {
    const c = Array.from(this.stats.actions);
    for (const b of this.brains.values()) for (let i = 0; i < c.length; i++) c[i] += b.counts[i];
    return Object.fromEntries(BRAIN_ACTIONS.map((a, i) => [a, c[i]]));
  }

  toPersona(id, event, data = {}) {
    this.emit({ type: "persona", id, event, data });
  }

  emit(e) {
    (this.inTick ? this.out.events : this.carry).push(e);
  }

  // ------------------------------------------------------------------ тик

  /**
   * Тик Директора.
   * @param {object} view {tick, bot, mobs, noises, events, hint: {x, z, hpFrac}}
   * @returns {{orders: Map<number, object>, events: object[]}}
   */
  tick(view) {
    const t0 = performance.now();
    const now = view.tick;
    this.tickNo = now;
    this.fieldBuilds = 0;
    this.fieldCells = 0;
    const out = this.out;
    out.orders.clear();
    out.events = this.carry;
    this.carry = [];
    this.inTick = true;
    if (view.hint) this.hint = view.hint;
    this.truth = view.bot && view.bot.alive !== false ? view.bot : null;
    this.handleEvents(view.events, now, view.bot);
    this.syncMobs(view.mobs);
    this.perceive(view, now);
    if (now % DIRECTOR.detectEvery === 0) this.detect(now);
    if (now % DIRECTOR.macroEvery === 0) this.macro(now);
    this.squads.update(now, this.mobs);
    this.updateTrial(now);
    for (const b of this.brainList) {
      const m = this.mobs.get(b.id);
      if (now >= b.nextThink) {
        b.think(this, m, now, this.persona(b.id));
        b.nextThink = now + this.thinkEvery(m);
      }
      out.orders.set(b.id, b.act(this, m, now));
    }
    this.inTick = false;
    this.measure(performance.now() - t0);
    return out;
  }

  /** Дальность моба от игрока (Директор знает) для тактов; без игрока — «рядом». */
  lodDist(m) {
    const t = this.truth;
    return t ? Math.hypot(m.x - t.x, m.z - t.z) : 0;
  }

  thinkEvery(m) {
    const d = this.lodDist(m);
    const T = DIRECTOR.thinkEvery;
    const base = d <= DIRECTOR.lod.near ? T.near : d <= DIRECTOR.lod.mid ? T.mid : T.far;
    return Math.round(base * this.load.scale);
  }

  senseEvery(b, m, now) {
    const S = DIRECTOR.senseEvery;
    if (b.atk.phase !== "idle" || b.mem.confidence(now) >= 0.3) return S.alert;
    const d = this.lodDist(m);
    const base = d <= DIRECTOR.lod.near ? S.near : d <= DIRECTOR.lod.mid ? S.mid : S.far;
    return Math.max(S.alert, Math.round(base * this.load.scale));
  }

  /** Время тика: среднее (EMA); с бюджетом времени такты растягиваются до ×3, пока тик дольше бюджета. */
  measure(ms) {
    const L = this.load;
    L.lastMs = ms;
    L.emaMs = L.emaMs === 0 ? ms : L.emaMs * 0.95 + ms * 0.05;
    if (this.timeBudgetMs > 0) {
      if (L.emaMs > this.timeBudgetMs) L.scale = Math.min(3, L.scale * 1.02);
      else if (L.emaMs < this.timeBudgetMs * 0.5) L.scale = Math.max(1, L.scale / 1.01);
    }
  }

  syncMobs(list) {
    if (list.length === this.mobs.size) return;
    const live = new Set();
    for (const m of list) live.add(m.id);
    for (const id of [...this.brains.keys()]) if (!live.has(id)) this.left(id);
  }

  handleEvents(events, now, bot = null) {
    for (const e of events) {
      switch (e.type) {
        case "mob_hurt": {
          const b = this.brains.get(e.id);
          const m = this.mobs.get(e.id);
          if (!b || !m) break;
          b.hurtTick = now;
          if (e.byBot) {
            this.toPersona(e.id, "hurt", { by: "player", hpFrac: +Math.max(0, m.hp / m.maxHp).toFixed(3), amount: e.amount });
            if (e.via === "arrow") this.detector.noteShot(now);
            if (e.via === "fire") this.alien.fireHits++;
            this.map.noteDanger(m.x, m.z, e.amount / 20);
            this.alien.session.damageDealt += e.amount;
            this.touched(b, m, bot, e.via, now);
          }
          break;
        }
        case "bot_placed":
          this.alien.placed++;
          break;
        case "mob_died": {
          if (e.byBot && this.brains.get(e.id)?.hunter) this.alien.session.huntersLost++;
          const sq = this.squads.of(e.id);
          if (sq) for (const id of sq.members) if (id !== e.id) this.toPersona(id, "ally_died", { by: e.byBot ? "player" : null });
          this.map.noteDanger(e.x, e.z, MOBS[e.kind].cost);
          const r = this.nemesis.onMobDied(e.id);
          if (r) this.emit({ type: "nemesis", ...r });
          this.unregister(e.id);
          break;
        }
        case "bot_hurt": {
          this.damageSince += e.amount;
          if (e.by == null) break;
          const b = this.brains.get(e.by);
          if (!b) break;
          if (e.via === "melee") this.touched(b, this.mobs.get(e.by), bot, "contact", now);
          this.toPersona(e.by, "hit_target", { by: "player", amount: e.amount });
          if (e.via === "melee" || e.via === "arrow") this.detector.noteAttack(now, false);
          const inTrial = !!this.trial && this.trial.units.has(e.by);
          this.nemesis.onDamage(e.by, e.amount, { counter: inTrial });
          if (inTrial) this.trial.damage += e.amount;
          break;
        }
        case "bot_blocked":
          this.detector.noteAttack(now, true);
          if (e.by != null && this.brains.has(e.by)) this.toPersona(e.by, "missed", { by: "player" });
          break;
        case "bot_died":
          for (const id of this.brains.keys()) this.toPersona(id, "player_died", { by: "player" });
          if (e.by != null) {
            const r = this.nemesis.onKill(e.by, now);
            if (r) this.promoted(e.by, r);
          }
          break;
        case "bot_fell":
          if (this.trial && e.drop >= 2) this.trial.fell = true;
          break;
        default:
          break;
      }
    }
  }

  /**
   * Осязание: удар игрока (меч — точно, стрела — направление и примерное расстояние) или свой удар по игроку —
   * уверенность и точка. Чувство, а не знание Директора: игрок был там, откуда пришёл удар.
   */
  touched(b, m, bot, via, now) {
    if (!bot || !m || bot.alive === false) return;
    let x = bot.x;
    let z = bot.z;
    let level = 1;
    if (via === "arrow") {
      const d = Math.hypot(bot.x - m.x, bot.z - m.z);
      const u = (this.rng.float() - 0.5) * 2 * d * SENSE.arrowError;
      const L = d || 1;
      x = bot.x + ((bot.x - m.x) / L) * u;
      z = bot.z + ((bot.z - m.z) / L) * u;
      level = SENSE.arrowTouch;
    }
    if (b.mem.touch(now, x, bot.y ?? 0, z, level)) {
      this.stats.touches++;
      this.alien.lastConfirmedTick = now;
      const sq = this.squads.of(b.id);
      if (sq) sq.report(b.mem, now);
      if (b.mem.tick > this.intel.tick) this.intel.copyFrom(b.mem);
    }
  }

  /** Шумы тика в журнал: моб, проверяющий чувства раз в несколько тиков, услышит и шум между проверками. */
  noteNoises(noises, now) {
    const log = this.noiseLog;
    // звуки самих мобов (их выстрелы) о месте игрока не говорят
    for (const n of noises) if (!(typeof n.kind === "string" && n.kind.startsWith("mob_"))) log.push({ x: n.x, y: n.y, z: n.z, radius: n.radius, kind: n.kind, tick: now });
    let k = 0;
    while (k < log.length && log[k].tick < now - DIRECTOR.noiseKeep) k++;
    if (k) log.splice(0, k);
  }

  /** Органы чувств мобов по своим тактам (бюджет лучей на тик), донесения в отряд, общая память и карта жара. */
  perceive(view, now) {
    const bot = view.bot;
    const g = this.grid;
    let sawThisTick = false;
    this.noteNoises(view.noises, now);
    const cost = this.cost;
    cost.rays = 0;
    const list = this.brainList;
    const n = list.length;
    const start = n ? this.senseCursor % n : 0;
    this.senseCursor = start + 1;
    for (let k = 0; k < n; k++) {
      const b = list[(start + k) % n];
      const m = this.mobs.get(b.id);
      const sq = this.squads.of(b.id);
      if (now >= b.nextSense) {
        if (cost.rays >= DIRECTOR.rayBudget) {
          this.stats.senseDeferred++; // бюджет лучей тика исчерпан: проверка — в следующем тике
        } else {
          const persona = this.persona(b.id);
          const dt = Math.max(1, Math.min(10, now - b.lastSense));
          const since = b.lastSense;
          b.lastSense = now;
          b.nextSense = now + this.senseEvery(b, m, now);
          b.stats.senses++;
          const heard = this.noisesSince(since, now);
          const res = sense(b.mem, m, bot, g, now, persona.senseBoost, heard, dt, cost);
          if (res === "sight") {
            sawThisTick = true;
            this.alien.lastConfirmedTick = now;
            if (sq) sq.report(b.mem, now);
            if (b.mem.tick > this.intel.tick) this.intel.copyFrom(b.mem);
            if (b.mem.seenTicks === 1) this.alien.session.contacts++;
          } else if (res === "glimpse") {
            // что-то мелькнуло: мозг пойдёт проверить, отряду — как слух (неуверенно)
            if (now - b.lastHeard > 100) this.toPersona(b.id, "noise", { by: "player" });
            b.lastHeard = now;
            if (sq) sq.report(b.mem, now);
          } else if (res === "hearing") {
            if (sq) sq.report(b.mem, now);
            if (now - b.lastHeard > 100) this.toPersona(b.id, "noise", { by: "player" });
            b.lastHeard = now;
            this.map.noteSighting(b.mem.x, b.mem.z, 0.02);
            if (b.mem.tick > this.intel.tick && this.intel.source !== "sight") this.intel.copyFrom(b.mem);
          }
          if (b.mem.lostAt === now) this.toPersona(b.id, "player_hidden", { by: "player" });
        }
      }
      if (sq) b.mem.adopt(sq.intel, now, SENSE.sharedTau);
      // цель недосягаема для ближнего боя — повод для раздражения (не чаще раза в 10 с)
      const spec = MOBS[m.kind];
      const blocked = !!spec.melee && !spec.climber && b.mem.known(now) && b.mem.y - m.y >= spec.height - 0.1;
      if (blocked && !b.wasBlocked) this.toPersona(b.id, "target_unreachable", { by: "player" });
      b.wasBlocked = blocked;
    }
    if (sawThisTick) this.map.noteSighting(this.intel.x, this.intel.z, 0.05);
    this.stats.rays += cost.rays;
  }

  /** Шумы после тика since (включая этот тик). */
  noisesSince(since, now) {
    const log = this.noiseLog;
    if (!log.length) return log;
    if (log[0].tick > since) return log;
    const out = this.heardBuf ?? (this.heardBuf = []);
    out.length = 0;
    for (const x of log) if (x.tick > since && x.tick <= now) out.push(x);
    return out;
  }

  /** Распознавание приёмов (раз в 10 тиков). */
  detect(now) {
    const intel = this.intel.known(now) ? this.intel : null;
    let nearest = Infinity;
    if (intel) {
      for (const b of this.brains.values()) {
        const spec = MOBS[b.kind];
        if (!spec.melee) continue;
        const m = this.mobs.get(b.id);
        const d = Math.hypot(m.x - intel.x, m.z - intel.z);
        if (d < nearest) nearest = d;
      }
    }
    const before = this.detector.active;
    const active = this.detector.update(now, intel, nearest);
    if (active && active !== before) {
      this.stats.cheese[active] = (this.stats.cheese[active] ?? 0) + 1;
      this.emit({ type: "cheese", tactic: active });
      for (const b of this.brains.values()) if (b.mem.known(now)) this.toPersona(b.id, "cheese_detected", { by: "player", tactic: active });
    }
  }

  // ------------------------------------------------------------------ макро-уровень

  /**
   * Сколько мобов «давят» на игрока (Директор знает, где он): ближе 8 блоков — 1, если между ними стена (другая
   * комната) — 0.5; в поле зрения игрока (±60°, линия видимости) ближе 20 блоков — ещё 0.5. Без игрока — по памяти мобов.
   */
  pressure(now) {
    const t = this.truth;
    let near = 0;
    if (t) {
      const g = this.grid;
      const ey = (t.y ?? 0) + 1.62;
      for (const m of this.mobs.values()) {
        const d = Math.hypot(m.x - t.x, m.z - t.z);
        if (d >= 20) continue;
        const los = g.los(t.x, ey, t.z, m.x, m.y + 1, m.z);
        if (d < 8) near += los ? 1 : 0.5;
        if (los && t.facing != null) {
          let a = Math.abs(Math.atan2(m.z - t.z, m.x - t.x) - t.facing) % (2 * Math.PI);
          if (a > Math.PI) a = 2 * Math.PI - a;
          if (a <= 1.05) near += 0.5;
        }
      }
      return near;
    }
    if (now - this.intel.tick <= 100) for (const m of this.mobs.values()) if (Math.hypot(m.x - this.intel.x, m.z - this.intel.z) < 8) near++;
    return near;
  }

  macro(now) {
    const hint = this.hint ?? { hpFrac: 1 };
    const fresh = now - this.intel.tick <= 100;
    const near = this.pressure(now);
    const change = this.menace.update(1, { damage: this.damageSince, hpFrac: hint.hpFrac ?? 1, near, found: fresh });
    this.damageSince = 0;
    const phase = this.menace.phase;
    this.stats.phases[phase] = (this.stats.phases[phase] ?? 0) + 1;
    if (change) {
      this.emit({ type: "phase", phase: change, menace: +this.menace.menace.toFixed(3) });
      if (change === "scout" || change === "relief") this.waveSquad = null;
    }
    const b = this.menace.budget();
    this.budget = Math.min(b.maxCost, this.budget + b.rate);
    // пока против распознанного приёма нет испытания, бюджет копится на отряд контрмеры
    if (this.style === "horde" && b.rate > 0 && !(this.detector.active && !this.trial)) this.spawnWave(now, b);
    for (const p of this.nemesis.maybePromote(now)) this.promoted(p.mobId, p.record);
    if (this.style === "horde" && (phase === "pressure" || phase === "peak") && this.rng.chance(DIRECTOR.nemesisReturnChance)) this.returnNemesis(now, b);
    this.alien.macro(now, this.truth);
    if ((hint.hpFrac ?? 1) < 0.3 && now - this.lowHpNotified >= 200) {
      this.lowHpNotified = now;
      for (const br of this.brains.values()) if (br.mem.known(now)) this.toPersona(br.id, "player_low_hp", { by: "player" });
    }
    this.map.decay(1);
  }

  aliveCost() {
    let c = 0;
    for (const m of this.mobs.values()) c += MOBS[m.kind].cost;
    return c;
  }

  /** Точка появления: кольцо 14–24 блока от последней известной точки (или чанка), вне взгляда игрока. */
  spawnPoint(kind) {
    const g = this.grid;
    const r = this.rng;
    const now = this.tickNo;
    // Директор знает, где игрок: появление вне его взгляда в кольце 14–24 блока (без игрока — по памяти мобов)
    const anchor = this.truth ?? (now - this.intel.tick <= 200 ? this.intel : this.hint);
    if (!anchor) return null;
    const ay = anchor.y ?? 0;
    let best = null;
    let bv = -Infinity;
    const [r0, r1] = DIRECTOR.spawnRing;
    for (let k = 0; k < 16; k++) {
      const a = r.range(0, 2 * Math.PI);
      const rad = r.range(r0, r1);
      const x = anchor.x + Math.cos(a) * rad;
      const z = anchor.z + Math.sin(a) * rad;
      const j = g.cellAt(x, z);
      if (!this.standable(j)) continue;
      if (MOBS[kind].climber && g.narrow(j)) continue;
      const cx = (j % g.w) + 0.5;
      const cz = Math.floor(j / g.w) + 0.5;
      if (this.noLook(cx, cz)) continue;
      const hidden = !g.los(anchor.x, ay + 1.62, anchor.z, cx, 1.6, cz);
      const v = (hidden ? 2 : 0) - this.map.dangerAt(cx, cz) * 0.5 - Math.abs(rad - 18) * 0.05;
      if (v > bv) {
        bv = v;
        best = { x: cx, z: cz };
      }
    }
    return best;
  }

  /** Свободная клетка рядом с точкой сбора отряда (до 3 блоков). */
  nearFree(at, kind) {
    const g = this.grid;
    for (let r = 0; r <= 3; r++) {
      for (let k = 0; k < 8; k++) {
        const a = this.rng.range(0, 2 * Math.PI);
        const j = g.cellAt(at.x + Math.cos(a) * r, at.z + Math.sin(a) * r);
        if (!this.standable(j) || (MOBS[kind].climber && g.narrow(j))) continue;
        if ([...this.mobs.values()].some((m) => g.cellAt(m.x, m.z) === j)) continue;
        return { x: (j % g.w) + 0.5, z: Math.floor(j / g.w) + 0.5 };
      }
    }
    return null;
  }

  /** Состав волны: базовые веса фазы + сдвиг к видам контрмер, которые матрица считает успешными. */
  waveWeights(phase) {
    const w = { ...WAVE_WEIGHTS[phase] };
    const t = this.detector.active;
    if (t && phase !== "scout") {
      for (const c of TACTIC_COUNTERS[t]) {
        const bias = Math.max(0, this.matrix.mean(t, c) - 0.5) * 6;
        if (bias <= 0) continue;
        for (const k of COUNTERS[c].kinds) w[k] = (w[k] ?? 0) + bias / COUNTERS[c].kinds.length;
      }
    }
    return w;
  }

  pickKind(phase) {
    const w = this.waveWeights(phase);
    const kinds = Object.keys(w).filter((k) => w[k] > 0);
    if (!kinds.length) return null;
    return kinds[this.rng.weighted(kinds.map((k) => w[k]))];
  }

  doSpawn(kind, opts, meta, at = null) {
    if (this.mobs.size >= this.maxAlive) return null;
    const p = at ? this.nearFree(at, kind) : this.spawnPoint(kind);
    if (!p) return null;
    const mob = this.spawnFn(kind, p.x, p.z, opts);
    if (!mob) return null;
    const brain = this.register(mob, meta);
    this.emit({ type: "spawn", id: mob.id, kind, counter: meta.counter ?? null, nemesisId: meta.nemesisId ?? null, hunter: brain.hunter });
    return brain;
  }

  /**
   * Охотник уходит со сцены (в тень, за пределы прогрузки): хост убирает моба из мира без смерти, Директор
   * забывает мозг. Немезида при этом не считается погибшей. Без хоста (despawn не передан) — нельзя.
   */
  vanish(b) {
    if (!this.despawnFn) return false;
    const m = this.mobs.get(b.id);
    if (!m || !this.despawnFn(b.id)) return false;
    this.stats.vanished++;
    if (this.trial?.units.has(b.id)) this.trial.left++;
    this.left(b.id);
    return true;
  }

  /**
   * Появление вне бюджета (события хаоса, стресс-тест): моб в отряде squad (или в новом отряде с планом
   * plan), точка — вне взгляда игрока, как у волн, или свободная клетка рядом с at (до 3 блоков), если хост
   * выбрал место сам. Лимит живых мобов соблюдается.
   * @returns {MobBrain|null}
   */
  forceSpawn(kind, { squad = null, plan = "assault", opts = {}, nemesisId = null, at = null } = {}) {
    if (!MOBS[kind]) throw new Error(`AIDirector.forceSpawn: неизвестный вид ${kind}`);
    const sq = squad ?? this.squads.create(this.tickNo, plan);
    return this.doSpawn(kind, opts, { squad: sq, nemesisId, now: this.tickNo }, at);
  }

  /**
   * Всплеск угрозы от события хаоса (вне тика или в тике): шкала растёт, разведка переходит в давление.
   * Событие phase уйдёт с ближайшим тиком, как у forceSpawn.
   * @returns {{phase: string, menace: number, changed: boolean}}
   */
  surge(amount) {
    const change = this.menace.surge(amount);
    if (change) {
      this.emit({ type: "phase", phase: change, menace: +this.menace.menace.toFixed(3) });
      this.waveSquad = null;
    }
    this.emit({ type: "surge", amount, menace: +this.menace.menace.toFixed(3), phase: this.menace.phase });
    return { phase: this.menace.phase, menace: this.menace.menace, changed: !!change };
  }

  spawnWave(now, b) {
    for (let n = 0; n < DIRECTOR.spawnsPerSecond; n++) {
      const kind = this.pickKind(this.menace.phase);
      if (!kind) return;
      const cost = MOBS[kind].cost;
      if (this.budget < cost || this.aliveCost() + cost > b.maxCost || this.mobs.size >= this.maxAlive) return;
      if (!this.waveSquad || !this.squads.squads.has(this.waveSquad.id) || now - this.waveSquad.born > 400) this.waveSquad = this.squads.create(now);
      if (!this.doSpawn(kind, {}, { squad: this.waveSquad, now })) return;
      this.budget -= cost;
    }
  }

  returnNemesis(now, b) {
    const list = this.nemesis.returnable();
    if (!list.length) return;
    const r = list[0];
    const cost = MOBS[r.kind].cost * NemesisMemory.boost(r.level).costMul;
    if (this.budget < cost || this.aliveCost() + cost > b.maxCost) return;
    const sq = this.squads.create(now);
    const brain = this.doSpawn(r.kind, NemesisMemory.spawnOpts(r), { squad: sq, nemesisId: r.id, now });
    if (!brain) return;
    this.budget -= cost;
    this.stats.nemesisReturned++;
    if (r.counter && this.detector.active && TACTIC_COUNTERS[this.detector.active].includes(r.counter)) {
      // немезида помнит, что сработало против этого приёма
      brain.counter = r.counter;
      brain.tactic = this.detector.active;
    }
    this.emit({ type: "nemesis_return", id: brain.id, nemesisId: r.id, level: r.level });
  }

  promoted(mobId, record) {
    this.stats.promotions++;
    this.emit({ type: "promoted", id: mobId, nemesisId: record.id, reason: record.reason });
    this.toPersona(mobId, "promoted", { by: "player" });
  }

  // ------------------------------------------------------------------ испытания контрмер

  /** Сила отряда: состав контрмеры × 1–3 по бюджету фазы (толпа прорывается сквозь стрельбу). */
  counterMult(counter) {
    const maxCost = Math.max(PHASE_BUDGET.pressure.maxCost, this.menace.budget().maxCost);
    return Math.max(1, Math.min(3, Math.floor(maxCost / counterCost(counter) / 1.5)));
  }

  /** Контрмеру вообще можно собрать: отряд помещается в лимит живых мобов. */
  counterPossible(counter) {
    return COUNTERS[counter].kinds.length * this.counterMult(counter) <= this.maxAlive;
  }

  /** Готов ли отряд контрмеры: виды есть среди свободных мобов или хватает бюджета на недостающих. */
  counterPlan(counter) {
    const mult = this.counterMult(counter);
    const need = [];
    for (let k = 0; k < mult; k++) need.push(...COUNTERS[counter].kinds);
    const units = [];
    const free = [...this.brains.values()].filter((b) => !b.counter && !this.nemesis.nemesisOf(b.id));
    for (let i = need.length - 1; i >= 0; i--) {
      const k = need[i];
      const idx = free.findIndex((b) => b.kind === k);
      if (idx >= 0) {
        units.push(free[idx]);
        free.splice(idx, 1);
        need.splice(i, 1);
      }
    }
    const cost = need.reduce((s, k) => s + MOBS[k].cost, 0);
    const b = this.menace.budget();
    const ok = cost <= this.budget + 1e-9 && this.aliveCost() + cost <= b.maxCost + cost && this.mobs.size + need.length <= this.maxAlive;
    return { ok, units, need, cost };
  }

  /**
   * Выбор контрмеры и сбор отряда. Матрица выбирает среди всех контрмер приёма (не только тех, что можно
   * собрать прямо сейчас — иначе дешёвые и уже стоящие на карте отряды вытесняли бы лучшие), затем Директор
   * копит бюджет (волны приостановлены) и выпускает отряд целиком. Если сбор затянулся — выбор заново.
   */
  prepareTrial(now) {
    const tactic = this.detector.active;
    if (this.plan && (this.plan.tactic !== tactic || now - this.plan.since > DIRECTOR.musterMax)) this.plan = null;
    if (!tactic) return;
    if (!this.plan) {
      const counter = this.matrix.choose(tactic, this.trialRng, (c) => this.counterPossible(c));
      if (!counter) return;
      this.plan = { tactic, counter, since: now };
      this.emit({ type: "counter_plan", tactic, counter });
    }
    const p = this.menace.phase;
    if (p !== "pressure" && p !== "peak") return;
    const plan = this.counterPlan(this.plan.counter);
    if (!plan.ok) return;
    const counter = this.plan.counter;
    this.plan = null;
    this.startTrial(now, tactic, counter, plan);
  }

  startTrial(now, tactic, counter, plan) {
    const sq = this.squads.create(now, SQUAD_PLAN[counter] ?? "assault");
    sq.tactic = tactic;
    sq.counter = counter;
    const units = new Set();
    for (const b of plan.units) {
      this.squads.join(b.id, sq);
      b.counter = counter;
      b.tactic = tactic;
      b.bb = {};
      units.add(b.id);
    }
    // отряд контрмеры появляется вместе, в одной точке вне взгляда игрока, и идёт одной волной
    const rally = plan.need.length ? this.spawnPoint(plan.need[0]) : null;
    for (const k of plan.need) {
      if (!rally) break;
      const b = this.doSpawn(k, {}, { squad: sq, counter, tactic, now }, rally);
      if (b) {
        units.add(b.id);
        this.budget -= MOBS[k].cost;
      }
    }
    if (!units.size) return;
    if (this.intel.known(now)) sq.broadcast(this.intel);
    this.trial = { tactic, counter, start: now, engagedAt: -1, active: 0, units, damage: 0, offSince: -1, fell: false, left: 0, squad: sq.id };
    this.emit({ type: "counter_start", tactic, counter, units: [...units] });
  }

  /**
   * Испытание контрмеры охотниками (стиль «Чужой»): начинает охотник, который уже на сцене и знает, где игрок;
   * need — виды, которые ещё войдут (AlienLayer.joinTrial), отдельного отряда и волны нет. Итог (урон, брошенный
   * приём, уход охотников в тень) учит ту же матрицу, что испытания отрядов.
   */
  startHunterTrial(now, tactic, counter, b, need = []) {
    this.trial = { tactic, counter, start: now, engagedAt: -1, active: 0, units: new Set(), damage: 0, offSince: -1, fell: false, left: 0, squad: null, need, emptySince: -1 };
    this.joinTrial(b, false);
    this.emit({ type: "counter_start", tactic, counter, units: [b.id] });
  }

  /** Охотник входит в идущее испытание: берёт его контрмеру. */
  joinTrial(b, announce = true) {
    const t = this.trial;
    b.counter = t.counter;
    b.tactic = t.tactic;
    b.bb = {};
    t.units.add(b.id);
    if (announce) this.emit({ type: "counter_join", id: b.id, tactic: t.tactic, counter: t.counter });
  }

  updateTrial(now) {
    const t = this.trial;
    if (!t) {
      if (now >= this.trialCooldownUntil && now % DIRECTOR.detectEvery === 0) {
        if (this.style === "alien") this.alien.prepareTrial(now);
        else this.prepareTrial(now);
      }
      return;
    }
    if (this.menace.phase !== "relief") t.active++;
    if (t.engagedAt < 0) {
      for (const id of t.units) {
        const b = this.brains.get(id);
        if (b && b.mem.known(now) && b.f.dist < 16) {
          t.engagedAt = now;
          t.active = 0;
          break;
        }
      }
    }
    if (this.detector.active !== t.tactic) {
      if (t.offSince < 0) t.offSince = now;
    } else t.offSince = -1;
    // приём сломан: игрока сбили со столба или он бросил приём под натиском отряда, который его ранил;
    // если отряд не ранил игрока, испытание продолжается до гибели отряда или конца окна
    const knocked = t.tactic === "pillar" && t.fell && t.engagedAt >= 0;
    const abandoned = t.damage > 0 && (knocked || (t.engagedAt >= 0 && t.offSince >= 0 && now - t.offSince >= DIRECTOR.trialAbandon));
    // у охотников «Чужого» выбывших сменяют новые: испытание кончено, если в нём никого нет trialRegroup тиков
    if (t.units.size > 0) t.emptySince = -1;
    else if (t.emptySince < 0) t.emptySince = now;
    const wiped = t.units.size === 0 && (!t.need || now - t.emptySince >= DIRECTOR.trialRegroup);
    const timeout = t.engagedAt >= 0 ? t.active >= DIRECTOR.trialWindow : t.active >= DIRECTOR.trialMaxTicks;
    if (!(abandoned || wiped || timeout)) return;
    let reward = Math.min(1, t.damage / DIRECTOR.trialDamage);
    if (abandoned) reward = Math.max(reward, 0.8);
    this.matrix.update(t.tactic, t.counter, reward);
    // охотник ушёл в тень (лимит наездов, передышка) — не гибель отряда
    const outcome = abandoned ? "abandoned" : wiped ? (t.left > 0 ? "left" : "wiped") : "timeout";
    const rec = { tactic: t.tactic, counter: t.counter, start: t.start, end: now, damage: +t.damage.toFixed(3), reward: +reward.toFixed(3), fell: t.fell, outcome };
    pushCapped(this.trials, rec, DIRECTOR.logKeep);
    for (const id of t.units) {
      const b = this.brains.get(id);
      if (!b) continue;
      b.counter = null;
      b.bb = {};
      if (reward >= 0.5) {
        this.toPersona(id, "counter_worked", { by: "player", tactic: t.tactic });
        this.nemesis.onCounterSuccess(id, t.tactic, t.counter);
      }
    }
    const sq = this.squads.squads.get(t.squad);
    if (sq) sq.plan = "assault";
    this.emit({ type: "counter_end", ...rec });
    this.trial = null;
    this.trialCooldownUntil = now + DIRECTOR.trialGap;
  }

  /** Контекст моба для Системы A (намерения, реплики). */
  contextFor(id) {
    const b = this.brains.get(id);
    const m = this.mobs.get(id);
    if (!b || !m) return null;
    const sq = this.squads.of(id);
    return {
      targetKnown: b.mem.known(this.tickNo),
      targetVisible: b.mem.seen,
      allies: sq ? sq.members.size - 1 : 0,
      hpFrac: +(m.hp / m.maxHp).toFixed(3),
      phase: this.menace.phase,
      cheese: this.detector.active,
    };
  }

  /**
   * Переезд на новую карту (живой Директор: стример ушёл, новый срез рельефа). Точка мира (x, z) на старой карте
   * становится (x + dx, z + dz) на новой: память мобов, общая память, отряды, карта жара, задачи, район и зоны без
   * взгляда сдвигаются, а не стираются. Поля расстояний и планы поиска строятся заново (карта другая).
   * @param {import("./grid.js").Grid} grid новая карта
   * @param {number} dx сдвиг по x (старый x0 − новый x0)
   * @param {number} dz сдвиг по z
   */
  rebase(grid, dx, dz) {
    this.grid = grid;
    this.fields.clear();
    this.map = this.map.shifted(grid.w, grid.d, dx, dz);
    this.intel.shift(dx, dz);
    for (const b of this.brainList) {
      b.mem.shift(dx, dz);
      b.bb = {};
      const t = b.task;
      if (t) {
        t.x += dx;
        t.z += dz;
        if (t.lookX != null) {
          t.lookX += dx;
          t.lookZ += dz;
        }
      }
    }
    for (const sq of this.squads.squads.values()) {
      sq.intel.shift(dx, dz);
      for (const r of sq.pending) {
        r.x += dx;
        r.z += dz;
      }
      sq.slots.clear();
    }
    for (const n of this.noiseLog) {
      n.x += dx;
      n.z += dz;
    }
    this.detector.rebase(grid, dx, dz);
    this.alien.shift(dx, dz);
    if (this.hint) this.hint = { ...this.hint, x: this.hint.x + dx, z: this.hint.z + dz };
  }

  /** Конец сессии: живые немезиды растут, состояние матрицы, немезид, привычек и профиля — для сохранения. */
  endSession() {
    this.nemesis.endSession();
    return { matrix: this.matrix.toJSON(), nemesis: this.nemesis.toJSON(), habits: this.alien.habits.toJSON(), profile: { ...this.alien.profile, branches: [...this.alien.profile.branches] } };
  }
}
