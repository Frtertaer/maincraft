/**
 * Режиссёр охотников в духе Alien: Isolation (Система B, M16). Директор знает всё: где игрок и куда он идёт.
 * Мозги мобов знают только то, что увидели, услышали и почувствовали. Между ними — задачи и подсказки:
 *
 * - район (каждые 12–20 с или когда игрок из него вышел): круг радиуса 16–24 блока, центр которого смещён от игрока
 *   до 0.6 радиуса. Это всё, что Директор говорит мобам о месте игрока, — никогда не точку (поиск: search.js);
 * - «прочесать район» (sweep): охотник без подтверждённой цели обходит точки интереса района;
 * - «засада» (ambush): точка впереди по ходу игрока (12–20 блоков), вне его взгляда; с веткой «ждать у выхода» —
 *   сухая клетка у воды, ближайшая к игроку в воде;
 * - «уйти в тень» (backstage): угроза держится выше порога профиля дольше 8 с, передышка или исчерпан лимит
 *   наездов — охотник уходит за 22–34 блока в точку вне взгляда игрока, а в режиме «Чужой» там исчезает
 *   (за пределы прогрузки) и через время отката профиля возвращается впереди по маршруту игрока, вне взгляда.
 *
 * Режим «Чужой» (style alien): на сцене только охотники — 1 в разведке, 2 в давлении, 3 в пике (не больше
 * huntersMax), волн нет. В режиме орды (horde) задачи и ветки получают все мобы, но в тень они не исчезают.
 *
 * Привычки игрока (habits.js) копятся по эпизодам; ветки открываются порогом счётчика или профилем (LLM в Системе A,
 * без LLM — правила ruleProfile раз в минуту). Профиль задаёт предупреждение перед ударом, лимит наездов за заход
 * (2–4), порог ухода в тень и время отката. Зоны без взгляда (noLook): туда не ведут ни район, ни поиск, ни засада,
 * ни возвращение.
 *
 * Ответ на сыр (раунд 1 критика): детектор узнал приём (столб, ров, укрытие с дверью, кайт, щит), а привычка к нему
 * доказана — ветка counter_* открыта. Тогда матрица анти-сыра (та же, что у орды) выбирает контрмеру, а исполняют её
 * охотники: состав контрмеры (cheese.js COUNTERS — лучники, ведьма, строители башни, эндермен, пауки…), но не больше
 * трёх и не сверх лимита фазы. Первым в испытание входит охотник нужного вида, который уже нашёл игрока; следующие
 * охотники появляются нужного вида и входят, когда тоже найдут игрока. Скелеты и ведьмы приходят только так —
 * ответом на доказанный сыр; их предупреждение — ванильное (тетива, бросок зелья). Испытание одно за раз, его итог
 * учит матрицу, и следующая контрмера против того же приёма выбирается с учётом прошлых.
 * В передышку немезида может вернуться следующим охотником (возвращение немезид, как в орде).
 */
import { Rng } from "../../core/src/rng.js";
import { WATER } from "./grid.js";
import { MOBS } from "./mobs.js";
import { HabitTracker, HABIT } from "./habits.js";
import { DEFAULT_PROFILE, clampProfile, ruleProfile, BRANCHES, COUNTER_BRANCH } from "./profile.js";
import { NemesisMemory } from "./nemesis.js";
import { COUNTERS } from "./cheese.js";

export const ALIEN = Object.freeze({
  huntersMax: 3,
  huntersByPhase: Object.freeze({ scout: 1, pressure: 2, peak: 3, relief: 0 }),
  kinds: Object.freeze({ zombie: 3, husk: 1, spider: 2, vindicator: 1, creeper: 0.6, enderman: 0.4 }),
  spawnGapSec: 5,
  hintRadius: Object.freeze([16, 24]),
  hintCenter: 0.6,
  hintEvery: Object.freeze([12, 20]),
  backstageDist: Object.freeze([22, 34]),
  vanishSec: 3,
  peakHoldSec: 8,
  ambushAhead: Object.freeze([12, 20]),
  ambushChance: 0.12,
  ambushSec: 20,
  returnAhead: Object.freeze([16, 24]),
  profileEverySec: 60,
  playerCone: 1.05,
  /** План контрмеры ждёт охотника нужного вида, нашедшего игрока, не дольше (с), потом выбор заново. */
  planSec: 30,
  /** Немезида приходит следующим охотником с такой вероятностью (в давлении и пике). */
  nemesisChance: 0.25,
});

const PLAYER_EYE = 1.62;

export class AlienLayer {
  /**
   * @param {import("./director.js").AIDirector} dir
   * @param {object} [o]
   * @param {object|null} [o.habits] JSON HabitTracker (между сессиями)
   * @param {object|null} [o.profile] профиль (между сессиями)
   * @param {{x: number, z: number, r: number}[]} [o.noLook] зоны без взгляда в координатах карты
   */
  constructor(dir, { habits = null, profile = null, noLook = [] } = {}) {
    this.dir = dir;
    this.rng = new Rng(`alien:${dir.seed}`);
    this.habits = HabitTracker.fromJSON(habits);
    this.profile = clampProfile(profile ?? DEFAULT_PROFILE);
    this.noLook = noLook.filter((z) => [z?.x, z?.z, z?.r].every(Number.isFinite) && z.r > 0).map((z) => ({ x: z.x, z: z.z, r: z.r }));
    this.area = null;
    this.time = 0;
    this.peakSince = -1;
    this.backstage = [];
    this.lastHunterSpawn = -1e9;
    this.placed = 0;
    this.fireHits = 0;
    this.lastConfirmedTick = -1e9;
    this.profileAt = 0;
    this.plan = null; // контрмера ждёт охотника: {tactic, counter, need (виды), since, mob (вернувшаяся немезида)}
    this.session = { contacts: 0, huntersLost: 0, damageDealt: 0, hidesBroken: 0, backstageCycles: 0 };
    this.stats = { hints: 0, sweeps: 0, ambushes: 0, backstage: 0, vanished: 0, returned: 0, exhausted: 0, rested: 0, profileUpdates: 0, counterTrials: 0, nemesisReturned: 0, branchesOpened: [] };
  }

  get alien() {
    return this.dir.style === "alien";
  }

  /** Ветки, открытые сейчас: привычками и профилем. */
  branches() {
    const s = new Set(this.habits.unlocked);
    for (const b of this.profile.branches) s.add(b);
    return s;
  }

  inNoLook(x, z) {
    for (const n of this.noLook) if (Math.hypot(x - n.x, z - n.z) <= n.r) return true;
    return false;
  }

  /** Настройки мозга от профиля: агрессия, лимит наездов, ветки. */
  tune(b) {
    const p = this.profile;
    b.aggression = p.aggression;
    b.maxRuns = b.hunter ? 2 + Math.round(2 * p.aggression) : 0;
    b.branches = this.branches();
  }

  /** Новый профиль (Система A или правила): проверен и обрезан по границам; ветки — только доказанные. */
  setProfile(p, by = "rules") {
    const prev = this.profile;
    const next = clampProfile(p, prev);
    const allowed = next.branches.filter((b) => (this.habits.counts[BRANCHES[b].habit] ?? 0) >= HABIT.minEvidence);
    this.profile = Object.freeze({ ...next, branches: Object.freeze(allowed) });
    this.stats.profileUpdates++;
    for (const b of this.dir.brainList) this.tune(b);
    this.dir.emit({ type: "profile", by, profile: { ...this.profile, branches: [...this.profile.branches] } });
    return this.profile;
  }

  /** Вход для настройки профиля (Система A): профиль, привычки, сводка без смертей игрока. */
  profileInput() {
    return { profile: this.profile, habits: { ...this.habits.counts }, stats: { minutes: +(this.time / 60).toFixed(2), ...this.session, backstageCycles: this.stats.backstage } };
  }

  // ------------------------------------------------------------------ раз в секунду

  /**
   * @param {number} now тик
   * @param {object|null} truth игрок (Директор знает): {x, y, z, vx, vz, facing, alive}
   */
  macro(now, truth) {
    this.time += 1;
    const d = this.dir;
    this.updateArea(now, truth);
    this.observeHabits(now, truth);
    if (this.time - this.profileAt >= ALIEN.profileEverySec) {
      this.profileAt = this.time;
      if (!d.externalProfile) this.setProfile(ruleProfile({ ...this.profileInput(), threshold: 3 }), "rules");
    }
    const menace = d.menace.menace;
    if (menace >= this.profile.menaceThreshold) {
      if (this.peakSince < 0) this.peakSince = this.time;
    } else this.peakSince = -1;
    if (this.alien) {
      this.spawnHunters(now);
      this.returnHunters(now, truth);
      this.joinTrial(now);
    }
    this.assignTasks(now, truth);
    if (this.alien) this.vanishHunters(now, truth);
  }

  /** Район вокруг игрока: центр смещён, радиус 16–24; обновляется раз в 12–20 с или когда игрок вышел из него. */
  updateArea(now, truth) {
    if (!truth || truth.alive === false) return;
    const a = this.area;
    if (a && now < a.until && Math.hypot(truth.x - a.x, truth.z - a.z) <= a.r * 0.85) return;
    const g = this.dir.grid;
    const r = this.rng.range(ALIEN.hintRadius[0], ALIEN.hintRadius[1]);
    let x = truth.x;
    let z = truth.z;
    for (let k = 0; k < 8; k++) {
      const ang = this.rng.range(0, 2 * Math.PI);
      const off = ALIEN.hintCenter * r * Math.sqrt(this.rng.float());
      const cx = truth.x + Math.cos(ang) * off;
      const cz = truth.z + Math.sin(ang) * off;
      if (g.cellAt(cx, cz) >= 0 && !this.inNoLook(cx, cz)) {
        x = cx;
        z = cz;
        break;
      }
    }
    this.area = { x: +x.toFixed(2), z: +z.toFixed(2), r: +r.toFixed(1), at: now, until: now + this.rng.int(ALIEN.hintEvery[0], ALIEN.hintEvery[1]) * 20, source: "hint" };
    this.stats.hints++;
    this.dir.emit({ type: "hint", x: this.area.x, z: this.area.z, r: this.area.r });
  }

  observeHabits(now, truth) {
    const d = this.dir;
    const g = d.grid;
    if (truth && truth.alive !== false) {
      const cell = g.cellAt(truth.x, truth.z);
      let searching = false;
      for (const b of d.brainList) {
        if ((!this.alien || b.hunter) && !b.mem.confirmed(now)) {
          const m = d.mobs.get(b.id);
          if (m && Math.hypot(m.x - truth.x, m.z - truth.z) <= 24) {
            searching = true;
            break;
          }
        }
      }
      const opened = this.habits.observe(this.time, {
        player: { x: truth.x, z: truth.z },
        inWater: cell >= 0 && g.liquid[cell] === WATER,
        sinceConfirmed: (now - this.lastConfirmedTick) / 20,
        searching,
        placed: this.placed,
        fireHits: this.fireHits,
        tactic: d.detector.active,
      });
      for (const b of opened) {
        this.stats.branchesOpened.push({ t: +this.time.toFixed(1), branch: b });
        d.emit({ type: "branch", branch: b, habit: BRANCHES[b].habit, count: this.habits.counts[BRANCHES[b].habit] });
      }
      if (opened.length) for (const b of d.brainList) this.tune(b);
    }
    this.placed = 0;
    this.fireHits = 0;
  }

  // ------------------------------------------------------------------ охотники (режим «Чужой»)

  huntersWanted() {
    const want = ALIEN.huntersByPhase[this.dir.menace.phase] ?? 0;
    return Math.min(ALIEN.huntersMax, this.dir.huntersMax, want);
  }

  spawnHunters(now) {
    const d = this.dir;
    let have = this.backstage.length;
    for (const b of d.brainList) if (b.hunter) have++;
    if (have >= this.huntersWanted() || this.time - this.lastHunterSpawn < ALIEN.spawnGapSec) return;
    if (this.returnNemesis(now)) return;
    // контрмере не хватает охотника нужного вида — он и приходит
    const need = this.plan?.need ?? d.trial?.need ?? null;
    let kind = need ? this.missingKind(need) : null;
    if (!kind) {
      const kinds = Object.keys(ALIEN.kinds);
      kind = kinds[this.rng.weighted(kinds.map((k) => ALIEN.kinds[k]))];
    }
    const brain = d.doSpawn(kind, {}, { squad: d.squads.create(now), now, hunter: true });
    if (brain) this.lastHunterSpawn = this.time;
  }

  /** Вид из состава need, которого нет среди свободных охотников сцены (null — все есть). */
  missingKind(need) {
    const d = this.dir;
    const have = {};
    for (const b of d.brainList) if (b.hunter && !d.trial?.units.has(b.id)) have[b.kind] = (have[b.kind] ?? 0) + 1;
    for (const k of need) {
      if ((have[k] ?? 0) > 0) have[k]--;
      else return k;
    }
    return null;
  }

  /** Состав контрмеры для охотников: виды отряда орды, но не больше трёх. */
  counterNeed(counter) {
    return COUNTERS[counter].kinds.slice(0, ALIEN.huntersMax);
  }

  /** Свободный охотник одного из видов need, который знает, где игрок (prefer — первым). */
  readyHunter(now, need, prefer = null) {
    const d = this.dir;
    let unit = null;
    for (const b of d.brainList) {
      if (!b.hunter || !need.includes(b.kind) || b.exhausted || b.task?.type === "backstage" || !b.mem.known(now) || d.trial?.units.has(b.id)) continue;
      if (!unit || b.id === prefer) unit = b;
    }
    return unit;
  }

  /**
   * Немезида (охотник, которого игрок запомнил: убил игрока или его контрмера сработала) приходит следующим
   * охотником — сильнее и со своей контрмерой, если игрок снова в том же приёме. Только в давлении и пике.
   */
  returnNemesis(now) {
    const d = this.dir;
    const phase = d.menace.phase;
    if (phase !== "pressure" && phase !== "peak") return false;
    // ушедшая в тень немезида вернётся сама (returnHunters): второй копии не будет
    const list = d.nemesis.returnable().filter((r) => !this.backstage.some((x) => x.nemesisId === r.id));
    if (!list.length || !this.rng.chance(ALIEN.nemesisChance)) return false;
    const r = list[0];
    const boost = NemesisMemory.boost(r.level);
    const brain = d.doSpawn(r.kind, { hpMul: boost.hpMul, armorBonus: boost.armorBonus, tag: r.id, personaKey: r.personaKey }, { squad: d.squads.create(now), nemesisId: r.id, now, hunter: true });
    if (!brain) return false;
    this.lastHunterSpawn = this.time;
    this.stats.nemesisReturned++;
    d.stats.nemesisReturned++;
    const tactic = d.detector.active;
    if (r.counter && tactic && !d.trial && this.branches().has(COUNTER_BRANCH[tactic]) && d.matrix.cell(tactic, r.counter) && this.counterNeed(r.counter).includes(r.kind)) {
      // немезида помнит, что сработало против этого приёма: эту контрмеру она и возьмёт, когда найдёт игрока
      this.plan = { tactic, counter: r.counter, need: this.counterNeed(r.counter), since: now, mob: brain.id };
    }
    d.emit({ type: "nemesis_return", id: brain.id, nemesisId: r.id, level: r.level });
    return true;
  }

  /**
   * Ответ на сыр: приём узнан, привычка доказана (ветка counter_* открыта), испытания нет — матрица выбирает
   * контрмеру, испытание начинает охотник её состава, который уже нашёл игрока (без цели контрмера увела бы его с
   * поиска к старой точке; вернувшаяся немезида — первой). Нет такого — план ждёт: следующим придёт охотник нужного
   * вида (spawnHunters), не сверх лимита. Вызывает Директор раз в detectEvery тиков вне испытания.
   */
  prepareTrial(now) {
    const d = this.dir;
    // план переживает паузы детектора (кайт узнаётся вспышками), но не другой приём
    const p = this.plan;
    if (p && ((d.detector.active && p.tactic !== d.detector.active) || now - p.since > ALIEN.planSec * 20)) this.plan = null;
    const tactic = d.detector.active ?? this.plan?.tactic ?? null;
    if (!tactic || !this.branches().has(COUNTER_BRANCH[tactic])) return;
    if (!this.plan) {
      const counter = d.matrix.choose(tactic, d.trialRng);
      if (!counter) return;
      this.plan = { tactic, counter, need: this.counterNeed(counter), since: now, mob: null };
      d.emit({ type: "counter_plan", tactic, counter });
    }
    const unit = this.readyHunter(now, this.plan.need, this.plan.mob);
    if (!unit) return;
    const { counter, need } = this.plan;
    this.plan = null;
    need.splice(need.indexOf(unit.kind), 1);
    d.startHunterTrial(now, tactic, counter, unit, need);
    this.stats.counterTrials++;
  }

  /** Испытание идёт, а состав не полон: охотник нужного вида, нашедший игрока, входит в него (раз в секунду). */
  joinTrial(now) {
    const t = this.dir.trial;
    if (!t?.need?.length) return;
    const unit = this.readyHunter(now, t.need);
    if (!unit) return;
    t.need.splice(t.need.indexOf(unit.kind), 1);
    this.dir.joinTrial(unit);
  }

  /** Задачи охотникам (в орде — всем мобам) раз в секунду. */
  assignTasks(now, truth) {
    const d = this.dir;
    const relief = d.menace.phase === "relief";
    const peakLong = this.peakSince >= 0 && this.time - this.peakSince >= ALIEN.peakHoldSec;
    const tactic = d.detector.active;
    const walls = this.branches().has("flank_walls") && (tactic === "pillar" || tactic === "doorway");
    for (const b of d.brainList) {
      if (this.alien && !b.hunter) continue;
      const m = d.mobs.get(b.id);
      if (!m) continue;
      if (this.alien && !d.trial?.units.has(b.id)) {
        // ветка «обходить стены»: против столба и двери охотник ломает блоки сбоку (контрмера пролома)
        const want = walls && MOBS[b.kind].roles.includes("breach") ? "breach_blocks" : null;
        if (b.counter !== want) {
          b.counter = want;
          b.tactic = want ? tactic : null;
          b.bb = {};
        }
      }
      const t = b.task;
      if (b.exhausted && t?.type !== "backstage") this.stats.exhausted++;
      if (relief || peakLong || b.exhausted) {
        if (t?.type !== "backstage") {
          b.task = this.backstageTask(b, m, now, truth);
          if (b.task) {
            this.stats.backstage++;
            this.session.backstageCycles++;
            d.emit({ type: "backstage", id: b.id, x: +b.task.x.toFixed(1), z: +b.task.z.toFixed(1) });
          }
        } else if (b.exhausted && t.arrived && now - t.arrivedAt >= this.profile.cooldownSec * 20) {
          // отсиделся в тени, не исчезнув (открытое место, игрок смотрит): лимит наездов снова полон
          b.exhausted = false;
          b.atk.runs = 0;
          this.stats.rested++;
          if (!relief && !peakLong) b.task = null;
        }
        continue;
      }
      if (t?.type === "backstage") {
        // угроза спала, а моб ещё не исчез (орда или не успел): снова в игре
        b.task = null;
        b.exhausted = false;
        b.atk.runs = 0;
      }
      if (b.mem.confirmed(now)) {
        if (b.task) b.task = null;
        continue;
      }
      if (b.task?.type === "ambush" && now < b.task.until) continue;
      const amb = this.ambushTask(b, m, now, truth);
      if (amb) {
        b.task = amb;
        this.stats.ambushes++;
        d.emit({ type: "ambush", id: b.id, x: +amb.x.toFixed(1), z: +amb.z.toFixed(1) });
        continue;
      }
      if (this.area && (!b.task || b.task.type !== "sweep" || b.task.at !== this.area.at)) {
        b.task = { type: "sweep", x: this.area.x, z: this.area.z, r: this.area.r, at: this.area.at, source: "hint" };
        b.bb.plan = null;
        this.stats.sweeps++;
      }
    }
  }

  /** Точка ухода в тень: 22–34 блока от игрока, вне его взгляда, подальше от его хода. */
  backstageTask(b, m, now, truth) {
    const d = this.dir;
    const g = d.grid;
    const ref = truth ?? { x: m.x, y: 0, z: m.z, vx: 0, vz: 0 };
    const away = Math.atan2(m.z - ref.z, m.x - ref.x);
    let best = null;
    let bv = -Infinity;
    for (let k = 0; k < 20; k++) {
      const a = away + this.rng.range(-1.6, 1.6);
      const rad = this.rng.range(ALIEN.backstageDist[0], ALIEN.backstageDist[1]);
      const j = g.cellAt(ref.x + Math.cos(a) * rad, ref.z + Math.sin(a) * rad);
      if (!d.standable(j)) continue;
      const x = (j % g.w) + 0.5;
      const z = Math.floor(j / g.w) + 0.5;
      // лучше всего — за стеной; хуже — за спиной игрока (он может обернуться)
      const occluded = !g.los(ref.x, (ref.y ?? 0) + PLAYER_EYE, ref.z, x, 1.6, z);
      const hidden = occluded ? 3 : truth && !this.playerSees(truth, x, 1.6, z) ? 1.5 : 0;
      const ahead = (ref.vx ?? 0) * (x - ref.x) + (ref.vz ?? 0) * (z - ref.z) > 0 ? -1 : 0;
      const v = hidden + ahead - Math.abs(rad - 28) * 0.05 - Math.hypot(x - m.x, z - m.z) * 0.02;
      if (v > bv) {
        bv = v;
        best = { x, z };
      }
    }
    if (!best) {
      // нет места на карте: просто прочь от игрока
      const L = Math.hypot(m.x - ref.x, m.z - ref.z) || 1;
      best = { x: m.x + ((m.x - ref.x) / L) * 20, z: m.z + ((m.z - ref.z) / L) * 20 };
    }
    return { type: "backstage", x: best.x, z: best.z, at: now, arrived: false, hiddenFor: 0 };
  }

  /** Засада: впереди по ходу игрока или (ветка «ждать у выхода») у воды, где игрок выйдет. */
  ambushTask(b, m, now, truth) {
    if (!truth || truth.alive === false) return null;
    const d = this.dir;
    const g = d.grid;
    const spec = MOBS[b.kind];
    if (!spec.melee) return null;
    const cell = g.cellAt(truth.x, truth.z);
    const inWater = cell >= 0 && g.liquid[cell] === WATER;
    if (inWater && this.branches().has("wait_exit")) {
      const exit = this.shoreNear(truth.x, truth.z, m);
      if (exit) return { type: "ambush", x: exit.x, z: exit.z, lookX: truth.x, lookZ: truth.z, at: now, until: now + ALIEN.ambushSec * 20, why: "wait_exit" };
    }
    const v = Math.hypot(truth.vx ?? 0, truth.vz ?? 0);
    if (v < 0.08 || d.menace.phase === "scout" || !this.rng.chance(ALIEN.ambushChance)) return null;
    const ux = truth.vx / v;
    const uz = truth.vz / v;
    for (let k = 0; k < 10; k++) {
      const ahead = this.rng.range(ALIEN.ambushAhead[0], ALIEN.ambushAhead[1]);
      const side = this.rng.range(-4, 4);
      const x = truth.x + ux * ahead - uz * side;
      const z = truth.z + uz * ahead + ux * side;
      const j = g.cellAt(x, z);
      if (!d.standable(j)) continue;
      const cx = (j % g.w) + 0.5;
      const cz = Math.floor(j / g.w) + 0.5;
      if (this.inNoLook(cx, cz) || g.los(truth.x, (truth.y ?? 0) + PLAYER_EYE, truth.z, cx, 1.6, cz)) continue;
      return { type: "ambush", x: cx, z: cz, lookX: truth.x, lookZ: truth.z, at: now, until: now + ALIEN.ambushSec * 20, why: "ahead" };
    }
    return null;
  }

  /** Сухая клетка у воды рядом с игроком (выход), ближе к мобу. */
  shoreNear(x, z, m) {
    const g = this.dir.grid;
    let best = null;
    let bv = Infinity;
    for (let r = 1; r <= 10; r++) {
      for (let ox = -r; ox <= r; ox++) {
        for (let oz = -r; oz <= r; oz++) {
          if (Math.max(Math.abs(ox), Math.abs(oz)) !== r) continue;
          const j = g.cellAt(x + ox, z + oz);
          if (!this.dir.standable(j) || g.liquid[j]) continue;
          const cx = (j % g.w) + 0.5;
          const cz = Math.floor(j / g.w) + 0.5;
          if (this.inNoLook(cx, cz)) continue;
          let wet = false;
          for (const [a, c] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
            const n = g.cellAt(cx + a, cz + c);
            if (n >= 0 && g.liquid[n] === WATER) wet = true;
          }
          if (!wet) continue;
          const v = r * 2 + Math.hypot(cx - m.x, cz - m.z) * 0.1;
          if (v < bv) {
            bv = v;
            best = { x: cx, z: cz };
          }
        }
      }
      if (best) return best;
    }
    return null;
  }

  /** Охотник в тени дошёл (или далеко) и игрок его не видит vanishSec — исчезает до конца отката. */
  vanishHunters(now, truth) {
    const d = this.dir;
    const g = d.grid;
    for (const b of [...d.brainList]) {
      const t = b.task;
      if (!b.hunter || t?.type !== "backstage") continue;
      const m = d.mobs.get(b.id);
      if (!m) continue;
      const far = !truth || Math.hypot(m.x - truth.x, m.z - truth.z) >= 20;
      const seen = this.playerSees(truth, m.x, m.y + 1.2, m.z);
      t.hiddenFor = (t.arrived || far) && !seen ? t.hiddenFor + 1 : 0;
      if (t.hiddenFor < ALIEN.vanishSec) continue;
      if (!d.vanish(b)) continue;
      const rec = d.nemesis.tracked.get(b.id);
      this.backstage.push({ kind: b.kind, personaKey: m.personaKey ?? null, nemesisId: rec?.nemesisId ?? null, until: this.time + this.profile.cooldownSec });
      this.stats.vanished++;
      d.emit({ type: "vanish", id: b.id, kind: b.kind, until: +(this.time + this.profile.cooldownSec).toFixed(1) });
    }
  }

  /**
   * Видит ли игрок точку: в 48 блоках, в его конусе взгляда (±60°) и по линии видимости. Исчезнуть или появиться
   * охотник может только там, где игрок этого не видит.
   */
  playerSees(truth, x, y, z) {
    if (!truth || truth.alive === false) return false;
    const dx = x - truth.x;
    const dz = z - truth.z;
    if (dx * dx + dz * dz > 48 * 48) return false;
    if (truth.facing != null && Number.isFinite(truth.facing)) {
      let a = Math.abs(Math.atan2(dz, dx) - truth.facing) % (2 * Math.PI);
      if (a > Math.PI) a = 2 * Math.PI - a;
      if (a > ALIEN.playerCone) return false;
    }
    return this.dir.grid.los(truth.x, (truth.y ?? 0) + PLAYER_EYE, truth.z, x, y, z);
  }

  /** Откат прошёл, угроза ниже порога, не передышка: охотник возвращается впереди по маршруту игрока, вне взгляда. */
  returnHunters(now, truth) {
    const d = this.dir;
    if (!this.backstage.length || !truth || truth.alive === false) return;
    if (d.menace.phase === "relief" || d.menace.menace >= this.profile.menaceThreshold) return;
    let hunters = 0;
    for (const b of d.brainList) if (b.hunter) hunters++;
    for (let i = 0; i < this.backstage.length; i++) {
      const r = this.backstage[i];
      if (this.time < r.until || hunters >= this.huntersWanted()) continue;
      const at = this.returnPoint(truth);
      if (!at) return;
      const brain = d.doSpawn(r.kind, { personaKey: r.personaKey }, { squad: d.squads.create(now), nemesisId: r.nemesisId, now, hunter: true }, at);
      if (!brain) return;
      this.backstage.splice(i, 1);
      i--;
      hunters++;
      this.stats.returned++;
      d.emit({ type: "return", id: brain.id, kind: r.kind });
    }
  }

  returnPoint(truth) {
    const g = this.dir.grid;
    const v = Math.hypot(truth.vx ?? 0, truth.vz ?? 0);
    const base = v > 0.03 ? Math.atan2(truth.vz, truth.vx) : this.rng.range(-Math.PI, Math.PI);
    for (let k = 0; k < 16; k++) {
      const a = base + this.rng.range(-0.9, 0.9);
      const rad = this.rng.range(ALIEN.returnAhead[0], ALIEN.returnAhead[1]);
      const j = g.cellAt(truth.x + Math.cos(a) * rad, truth.z + Math.sin(a) * rad);
      if (!this.dir.standable(j)) continue;
      const x = (j % g.w) + 0.5;
      const z = Math.floor(j / g.w) + 0.5;
      if (this.inNoLook(x, z) || this.playerSees(truth, x, 1.6, z)) continue;
      return { x, z };
    }
    return null;
  }

  /** Сдвиг координат (живой Директор переехал на новый срез). */
  shift(dx, dz) {
    if (this.area) {
      this.area.x += dx;
      this.area.z += dz;
    }
    for (const n of this.noLook) {
      n.x += dx;
      n.z += dz;
    }
    if (this.habits.hide) {
      this.habits.hide.x += dx;
      this.habits.hide.z += dz;
    }
  }

  state() {
    return {
      style: this.dir.style,
      area: this.area ? { x: this.area.x, z: this.area.z, r: this.area.r } : null,
      profile: { ...this.profile, branches: [...this.profile.branches] },
      habits: this.habits.toJSON(),
      branches: [...this.branches()].sort(),
      backstage: this.backstage.length,
      plan: this.plan ? { tactic: this.plan.tactic, counter: this.plan.counter, need: [...this.plan.need] } : null,
      stats: { ...this.stats, branchesOpened: this.stats.branchesOpened.slice(-8) },
    };
  }
}
