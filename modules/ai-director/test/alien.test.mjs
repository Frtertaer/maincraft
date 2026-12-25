// M16: охотники в духе Alien: Isolation — честный удар с предупреждением, поиск по точкам интереса, привычки игрока
// и ветки, строгий профиль от LLM, режим «Чужой» (1–3 охотника, уход в тень, район вместо точки), перенос памяти
// при переезде карты, бюджеты чувств.
import { test } from "node:test";
import assert from "node:assert/strict";
import { AIDirector, DIRECTOR } from "../src/director.js";
import { STRIKE } from "../src/brain.js";
import { UtilityReasoner, utilityAction, consideration } from "../src/utility.js";
import { SEARCH, newPlan, radiusFor, hideScore, searchStep } from "../src/search.js";
import { HabitTracker, HABIT, HABITS } from "../src/habits.js";
import { parseProfileResponse, clampProfile, ruleProfile, profilePrompt, DEFAULT_PROFILE, BRANCHES, COUNTER_BRANCH } from "../src/profile.js";
import { ALIEN } from "../src/alien.js";
import { SensoryMemory, MemoryMap } from "../src/memory.js";
import { NemesisMemory } from "../src/nemesis.js";
import { TELEGRAPH, World } from "../sim/world.js";
import { makeArena } from "../sim/arenas.js";
import { HunterSession, runSession, runScenario } from "../sim/hunter.js";
import { Grid } from "../src/grid.js";
import { Rng } from "../../core/src/rng.js";

const still = () => ({ act: () => ({}) });

test("Удар только после предупреждения: стоит и смотрит 10–20 тиков, потом рывок; мир не отказал ни разу", () => {
  const s = new HunterSession({ strategy: "fight", seed: "windup", style: "alien", policy: still, ticks: 3000 });
  const runs = new Map(); // id → {len, x, z}
  const windups = [];
  let lunges = 0;
  let moved = 0;
  let hits = 0;
  let early = 0;
  const started = new Map();
  for (let t = 1; t <= 3000 && s.step(); t++) {
    for (const [id, o] of s.dir.out.orders) {
      const m = s.dir.mobs.get(id);
      if (!m) continue;
      const r = runs.get(id);
      if (o.telegraph) {
        if (!r) runs.set(id, { len: 1, x: m.x, z: m.z });
        else {
          r.len++;
          if (Math.hypot(m.x - r.x, m.z - r.z) > 1e-9) moved++;
        }
      } else if (r) {
        if (o.lunge) {
          windups.push(r.len);
          lunges++;
        }
        runs.delete(id);
      }
    }
    for (const e of s.world.events) {
      if (e.type === "telegraph") started.set(e.id, t);
      if (e.type === "bot_hurt" && e.via === "melee" && e.by != null) {
        hits++;
        const t0 = started.get(e.by);
        if (t0 == null || t - t0 < TELEGRAPH.min) early++;
      }
    }
  }
  const r = s.finish({});
  assert.ok(lunges >= 2, `рывков ${lunges}`);
  for (const len of windups) assert.ok(len >= STRIKE.windupMin && len <= STRIKE.windupMax, `предупреждение ${len} тиков`);
  assert.equal(moved, 0, "предупреждая, моб стоит");
  assert.ok(hits >= 1, "охотник достал неподвижного игрока");
  assert.equal(early, 0, "ни одного удара раньше 0.5 с после начала предупреждения");
  assert.equal(r.honesty.unarmedRefused, 0, "мозг не пытается бить без предупреждения");
  assert.equal(r.honesty.throughWallRefused, 0);
  assert.ok(r.honesty.telegraphs >= r.honesty.armedHits);
});

test("Режим «Чужой»: не больше 3 охотников, волн нет, уход в тень и возвращение; район — круг 16–24, не точка", () => {
  for (const strategy of ["fight", "kite", "doorway"]) {
    const s = new HunterSession({ strategy, seed: `alien-${strategy}`, style: "alien" });
    let maxHunters = 0;
    const hints = [];
    const kinds = new Set();
    const branchAt = new Map();
    const starts = [];
    let maxTrialUnits = 0;
    for (let t = 1; t <= s.ticks && s.step(); t++) {
      maxHunters = Math.max(maxHunters, s.world.mobs.length);
      maxTrialUnits = Math.max(maxTrialUnits, s.dir.trial?.units.size ?? 0);
      for (const e of s.dir.out.events) {
        kinds.add(e.type);
        if (e.type === "hint") {
          const b = s.world.bot;
          hints.push({ ...e, off: Math.hypot(e.x - b.x, e.z - b.z) });
        }
        if (e.type === "spawn") assert.ok(e.hunter, `${strategy}: появляются только охотники (волн нет)`);
        if (e.type === "branch" && !branchAt.has(e.branch)) branchAt.set(e.branch, t);
        if (e.type === "counter_start") starts.push({ ...e, t });
      }
    }
    const r = s.finish({});
    assert.ok(maxHunters <= ALIEN.huntersMax, `${strategy}: на сцене ${maxHunters}`);
    assert.ok(r.mobs.spawned >= 1);
    // испытание контрмеры — только после доказанной привычки к приёму; начинает один охотник, нашедший игрока,
    // остальные входят по одному (counter_join); отдельного отряда нет, и в испытании не больше трёх охотников
    for (const st of starts) {
      assert.equal(st.units.length, 1, `${strategy}: испытание начинает один охотник`);
      const at = branchAt.get(COUNTER_BRANCH[st.tactic]);
      assert.ok(at !== undefined && at <= st.t, `${strategy}: ${st.counter} против ${st.tactic} до ветки ${COUNTER_BRANCH[st.tactic]}`);
    }
    assert.ok(maxTrialUnits <= ALIEN.huntersMax, `${strategy}: в испытании ${maxTrialUnits} охотников`);
    assert.ok(r.director.trials.length <= starts.length);
    if (strategy === "fight") assert.equal(starts.length, 0, "fight: сыра нет — испытаний нет");
    assert.ok(hints.length >= 3, `${strategy}: подсказок района ${hints.length}`);
    for (const h of hints) {
      assert.ok(h.r >= ALIEN.hintRadius[0] && h.r <= ALIEN.hintRadius[1], `радиус ${h.r}`);
      // центр смещён от игрока не дальше 0.6 радиуса (+ шаг игрока за тик подсказки)
      assert.ok(h.off <= ALIEN.hintCenter * h.r + 0.5, `смещение ${h.off.toFixed(2)} при r ${h.r}`);
    }
    // подсказки не совпадают с игроком: смещение есть хотя бы у большинства
    assert.ok(hints.filter((h) => h.off > 1).length >= hints.length / 2, `${strategy}: район — не точка игрока`);
    assert.ok(r.alien.stats.backstage >= 1 || r.alien.stats.sweeps >= 1, `${strategy}: задачи розданы`);
  }
});

test("Уход в тень: на пике охотник уходит вне взгляда игрока, исчезает и возвращается после отката", () => {
  // убегающий бот держит угрозу высокой; профиль с низким порогом и коротким откатом ускоряет цикл
  const profile = { ...DEFAULT_PROFILE, menaceThreshold: 0.5, cooldownSec: 8 };
  let vanished = 0;
  let returned = 0;
  let backstage = 0;
  for (const seed of ["shadow-1", "shadow-2", "shadow-3"]) {
    const r = runSession({ strategy: "fight", seed, style: "alien", profile });
    vanished += r.alien.stats.vanished;
    returned += r.alien.stats.returned;
    backstage += r.alien.stats.backstage;
    assert.ok(r.mobs.removed === r.alien.stats.vanished, "исчезновение — через despawn Директора");
  }
  assert.ok(backstage >= 1, `уходов в тень ${backstage}`);
  assert.ok(vanished >= 1, `исчезновений ${vanished}`);
  assert.ok(returned >= 1, `возвращений ${returned}`);
});

test("Уход в тень: немезида возвращается немезидой — та же личность, крепче; второй копии нет", () => {
  const arena = makeArena("field", "shade");
  const world = new World({ grid: arena.grid, seed: "shade", botStart: arena.botStart });
  const spawn = (kind, x, z, o) => Object.assign(world.spawn(kind, x, z, o), { personaKey: o.personaKey });
  const dir = new AIDirector({ seed: "shade", grid: arena.grid, style: "alien", spawn, despawn: (id) => world.remove(id) });
  const truth = { x: 40, y: 0, z: 40, alive: true, facing: 0 };
  const hunter = dir.doSpawn("zombie", { personaKey: "Гриша" }, { squad: dir.squads.create(0), now: 0, hunter: true }, { x: 10.5, z: 10.5 });
  dir.nemesis.onDamage(hunter.id, 5);
  const [{ record }] = dir.nemesis.maybePromote(1000);
  assert.equal(dir.nemesis.nemesisOf(hunter.id), record.id);
  const vanish = () => {
    for (const b of dir.brainList) b.task = { type: "backstage", x: 0, z: 0, at: 0, arrived: true, hiddenFor: ALIEN.vanishSec };
    dir.alien.vanishHunters(1000, truth);
  };
  vanish();
  assert.equal(dir.brainList.length, 0, "ушёл со сцены");
  assert.deepEqual(dir.alien.backstage.map((r) => [r.nemesisId, r.personaKey]), [[record.id, "Гриша"]]);
  assert.equal(record.level, 2, "ушла непобеждённой — уровень вырос");
  // пока она в тени, возврат немезид её не дублирует
  dir.menace.phase = "pressure";
  for (let k = 0; k < 200; k++) assert.equal(dir.alien.returnNemesis(1000 + k), false);
  dir.alien.time = dir.alien.backstage[0].until + 1;
  for (let k = 0; k < 50 && !dir.brainList.length; k++) dir.alien.returnHunters(2000, truth);
  assert.equal(dir.brainList.length, 1, "вернулась");
  const back = dir.mobs.get(dir.brainList[0].id);
  assert.equal(dir.nemesis.nemesisOf(back.id), record.id);
  assert.equal(back.personaKey, "Гриша");
  assert.equal(back.maxHp, 20 * NemesisMemory.boost(2).hpMul, "здоровье по уровню");
  assert.equal(record.encounters, 2);
  // забытая в тени (память вытеснила слабейшую) возвращается обычным охотником с той же личностью
  vanish();
  dir.nemesis.records.delete(record.id);
  dir.alien.time = dir.alien.backstage[0].until + 1;
  for (let k = 0; k < 50 && !dir.brainList.length; k++) dir.alien.returnHunters(3000, truth);
  const plain = dir.mobs.get(dir.brainList[0].id);
  assert.equal(dir.nemesis.nemesisOf(plain.id), null);
  assert.deepEqual([plain.personaKey, plain.maxHp], ["Гриша", 20]);
});

/** Мир-заглушка для поиска: открытое поле, мозг идёт по прямой 0.5 блока за тик. */
function searchRig({ noLook = [], area = { x: 32, z: 32, r: 20, source: "hint" }, seed = "search" } = {}) {
  const g = new Grid(64, 64);
  const d = {
    grid: g,
    map: new MemoryMap(64, 64),
    standable: (j) => j >= 0 && g.h[j] === 0,
    noLook: (x, z) => noLook.some((n) => Math.hypot(x - n.x, z - n.z) <= n.r),
    searchArea: () => area,
    leadPoint: () => ({ x: area.x, z: area.z }),
    steerTo: (m, _profile, x, z, o, speed) => {
      const dx = x - m.x;
      const dz = z - m.z;
      const L = Math.hypot(dx, dz);
      if (L > 1e-9) o.dir = { x: dx / L, z: dz / L };
      o.speedMul = speed;
    },
  };
  const b = { mem: new SensoryMemory(), bb: {}, rng: new Rng(seed), branches: null, stats: {} };
  const m = { x: 10.5, z: 10.5, facing: 0 };
  const c = { d, b, m, now: 0, o: { dir: null, speedMul: 0, look: null } };
  c.step = () => {
    c.now++;
    c.o.dir = null;
    c.o.look = null;
    searchStep(c);
    if (c.o.dir) {
      m.x += c.o.dir.x * 0.5 * c.o.speedMul;
      m.z += c.o.dir.z * 0.5 * c.o.speedMul;
    }
  };
  return c;
}

/** N сессий подряд (матрица, привычки, профиль, немезиды переходят): урон по боту и награды испытаний по сессиям. */
function alienRuns(strategy, learn, seeds, sessions) {
  const taken = Array(sessions).fill(0);
  const reward = Array(sessions).fill(0);
  const trials = Array(sessions).fill(0);
  const late = {};
  for (const seed of seeds) {
    const sc = runScenario({ strategy, seed, sessions, learn, style: "alien" });
    sc.sessions.forEach((r, i) => {
      taken[i] += r.taken;
      for (const t of r.director.trials) {
        reward[i] += t.reward;
        trials[i]++;
        if (i >= sessions - 4) late[t.counter] = (late[t.counter] ?? 0) + 1;
      }
    });
  }
  const mean = (a, b) => {
    let r = 0;
    let n = 0;
    for (let i = a; i < b; i++) {
      r += reward[i];
      n += trials[i];
    }
    return n ? r / n : 0;
  };
  return { taken, trials, early: mean(0, 2), late: mean(sessions - 4, sessions), lateCounters: late };
}

test("«Чужой» против сыра: столб и кайт ранят стримера; против столба награда обучения растёт и выше контроля", () => {
  const seeds = ["ac1", "ac2", "ac3", "ac4", "ac5", "ac6"];
  const N = 8;
  const learn = alienRuns("pillar", true, seeds, N);
  const control = alienRuns("pillar", false, seeds, N);
  // до раунда 1 критика: 0 урона во всех сессиях, испытаний 0
  for (let i = 2; i < N; i++) assert.ok(learn.taken[i] > 0, `столб, сессия ${i + 1}: урон ${learn.taken[i]}`);
  assert.ok(learn.trials.every((n, i) => i === 0 || n > 0), `испытания в каждой сессии после первой: ${learn.trials}`);
  // обучение: награда поздних сессий выше ранних и выше контроля; выбор смещается к лучникам
  assert.ok(learn.late >= learn.early + 0.08, `награда ${learn.early.toFixed(3)} → ${learn.late.toFixed(3)}`);
  assert.ok(learn.late >= control.late + 0.08, `обучение ${learn.late.toFixed(3)} против контроля ${control.late.toFixed(3)}`);
  const share = (c) => (c.ranged_focus ?? 0) / Object.values(c).reduce((a, b) => a + b, 0);
  assert.ok(share(learn.lateCounters) > share(control.lateCounters), `лучники: ${share(learn.lateCounters).toFixed(2)} против ${share(control.lateCounters).toFixed(2)}`);
  const lateTaken = (r) => r.taken.slice(N - 4).reduce((a, b) => a + b, 0);
  assert.ok(lateTaken(learn) > lateTaken(control), `поздний урон: обучение ${lateTaken(learn).toFixed(1)}, контроль ${lateTaken(control).toFixed(1)}`);
  // кайт: привычка доказывается вспышками узнавания, испытания идут, урон есть
  const kite = alienRuns("kite", true, seeds, N);
  assert.ok(kite.trials.slice(2).every((n) => n > 0), `кайт: испытания ${kite.trials}`);
  assert.ok(kite.taken.slice(2).reduce((a, b) => a + b, 0) >= 10, `кайт: урон ${kite.taken.map((x) => x.toFixed(1))}`);
});

test("Контрмеры столба (башня, слом) не бьют между блоками: удар — только рывком после предупреждения", () => {
  // раунд 1 критика, бенч «Чужого»: 15 ударов без предупреждения — tower и breach приказывали attack вместе со
  // способностью; мир их отклонял, урона не было. Случаи из бенча: столб alien23 и смесь alien1, контроль, сессия 10
  let withAbility = 0;
  let bare = 0;
  let unarmed = 0;
  let armed = 0;
  for (const [strategy, seed] of [["pillar", "alien23"], ["mixed", "alien1"]]) {
    let carry = { matrix: null, nemesis: null, habits: null, profile: null, personas: {} };
    for (let k = 1; k <= 10; k++) {
      const s = new HunterSession({ strategy, seed, session: k, learn: false, style: "alien", ...carry });
      for (let t = 1; t <= s.ticks && s.step(); t++) {
        for (const [id, o] of s.dir.out.orders) {
          const b = s.dir.brains.get(id);
          if (o.ability && (o.ability.type === "tower" || o.ability.type === "break") && (b?.counter === "tower" || b?.counter === "breach_blocks")) withAbility++;
          if (o.attack && !o.lunge) bare++;
        }
      }
      const r = s.finish({});
      unarmed += r.honesty.unarmedRefused;
      armed += r.honesty.armedHits;
      carry = { matrix: r.matrix, nemesis: r.nemesis, habits: r.habits, profile: r.profile, personas: r.personas };
    }
  }
  assert.ok(withAbility > 100, `башня и слом работали: ${withAbility} приказов`);
  assert.equal(bare, 0, "приказ удара без рывка");
  assert.equal(unarmed, 0, "мир отклонил удары без предупреждения");
  assert.ok(armed > 0, `удары после предупреждения были: ${armed}`);
});

test("Эпизод сыра: новое узнавание (не чаще раза в 20 с) и каждые 20 с без перерыва; ветка counter_* — на третьем", () => {
  const h = new HabitTracker();
  const opened = [];
  let t = 0;
  // столб без перерыва: эпизод сразу, потом через 20 и 40 с
  for (let k = 0; k <= 2 * HABIT.cheeseSec; k++) opened.push(...h.observe(++t, { tactic: "pillar" }));
  assert.equal(h.counts.pillar, 3);
  assert.deepEqual(opened, ["counter_pillar"]);
  // кайт вспышками: узнавание через каждые 25 с — эпизод каждый раз; мигание чаще 20 с — один эпизод
  const k = new HabitTracker();
  let tt = 0;
  for (let ep = 0; ep < 3; ep++) {
    for (let j = 0; j < 5; j++) k.observe(++tt, { tactic: "kite" });
    for (let j = 0; j < 20; j++) k.observe(++tt, {});
  }
  assert.equal(k.counts.kite, 3);
  assert.ok(k.unlocked.has("counter_kite"));
  const f = new HabitTracker();
  for (let j = 0; j < 19; j++) f.observe(j, { tactic: j % 2 ? "kite" : null });
  assert.equal(f.counts.kite, 1, "мигание детектора — один эпизод");
  // рвы — одна привычка, ветка одна
  const m = new HabitTracker();
  let tm = 0;
  for (const tactic of ["moat_water", "moat_lava", "moat_water"]) {
    m.observe(++tm, { tactic });
    for (let j = 0; j < HABIT.cheeseSec; j++) m.observe(++tm, {});
  }
  assert.equal(m.counts.moat, 3);
  assert.ok(m.unlocked.has("counter_moat"));
});

test("Поиск: точки интереса в районе, круги сужаются ×0.7, неидеальный порядок с возвратами, зоны без взгляда", () => {
  const noLook = [{ x: 32, z: 32, r: 6 }];
  const c = searchRig({ noLook });
  const radii = [];
  const visited = [];
  let backtracks = 0;
  let scans = 0;
  for (let t = 0; t < 6000; t++) {
    c.step();
    const p = c.b.bb.plan;
    if (c.o.look != null) scans++;
    if (radii[p.round] == null) radii[p.round] = p.r;
    if (p.pois[p.i] && !visited.includes(p.pois[p.i])) visited.push(p.pois[p.i]);
    backtracks = Math.max(backtracks, p.backtracks);
    if (p.done) break;
  }
  const p = c.b.bb.plan;
  assert.equal(p.done, true, "четыре круга пройдены");
  assert.equal(radii.length, SEARCH.maxRounds);
  for (let k = 1; k < radii.length; k++) assert.ok(Math.abs(radii[k] - Math.max(SEARCH.minRadius, radii[k - 1] * SEARCH.shrink)) < 1e-9, `круг ${k}: ${radii[k]}`);
  assert.ok(visited.length >= SEARCH.pois * 2, `точек ${visited.length}`);
  for (const q of visited) assert.ok(Math.hypot(q.x - 32, q.z - 32) > 6 - 0.71, `точка (${q.x}, ${q.z}) в зоне без взгляда`);
  assert.ok(scans > 0, "на точках моб осматривается");
  // возвраты к осмотренной точке случаются (на нескольких сидах — хотя бы раз)
  let anyBack = backtracks > 0;
  for (let k = 0; k < 8 && !anyBack; k++) {
    const r = searchRig({ seed: `back-${k}` });
    for (let t = 0; t < 4000 && !anyBack; t++) {
      r.step();
      if (r.b.bb.plan.backtracks > 0) anyBack = true;
    }
  }
  assert.ok(anyBack, "иногда моб возвращается к уже осмотренной точке");
  // своя свежая зацепка — сначала сама точка, радиус от уверенности
  const m = searchRig();
  m.b.mem.sound(0, 40, 40, 0.5);
  m.step();
  const plan = m.b.bb.plan;
  assert.equal(plan.source, "memory");
  assert.equal(plan.pois[0].kind, "clue");
  assert.ok(Math.abs(plan.r - radiusFor(m.b.mem.confidence(1))) < 0.05);
  assert.ok(radiusFor(1) === 4 && radiusFor(0) === 14);
});

test("Поиск: ветка «проверять укрытия» тянет точки к стенам и темноте", () => {
  const g = new Grid(64, 64);
  // ниша: три стены вокруг клетки (40, 40) и тьма
  for (const [x, z] of [[39, 40], [41, 40], [40, 41], [39, 41], [41, 41]]) g.setTerrain(x, z, 3);
  g.light[g.idx(40, 40)] = 0;
  assert.ok(hideScore(g, g.idx(40, 40)) > 0.6);
  assert.ok(hideScore(g, g.idx(20, 20)) === 0);
  const share = (branches) => {
    let hide = 0;
    let all = 0;
    for (let k = 0; k < 40; k++) {
      const c = searchRig({ area: { x: 40, z: 38, r: 8, source: "hint" }, seed: `hide-${k}` });
      c.d.grid = g;
      c.b.branches = branches;
      const p = newPlan(c, 40, 38, 8, "hint", 0);
      for (const q of p.pois) {
        all++;
        if (Math.hypot(q.x - 40.5, q.z - 40.5) <= 1.5) hide++;
      }
    }
    return hide / all;
  };
  assert.ok(share(new Set(["check_hideouts"])) > share(null), "с веткой укрытие выбирается чаще");
});

test("Привычки: эпизоды открывают ветки на пороге 3; смерти игрока нет среди входов; сохранение требует доказательств", () => {
  const h = new HabitTracker();
  assert.deepEqual(HABITS, ["hide_spot", "water_escape", "block_walls", "fire", "pillar", "moat", "doorway", "kite", "shield"]);
  // прятался: 10 с на месте, пока охотник искал рядом и никто его не подтвердил
  let opened = [];
  let t = 0;
  for (let ep = 0; ep < HABIT.threshold; ep++) {
    const x = 10 + ep * 20; // каждый эпизод — новое место
    for (let k = 0; k <= HABIT.hideSec; k++) opened.push(...h.observe(++t, { player: { x, z: 10 }, sinceConfirmed: 5, searching: true }));
    h.observe(++t, { player: { x, z: 10 }, sinceConfirmed: 0 }); // нашли — эпизод закрыт
  }
  assert.equal(h.counts.hide_spot, 3);
  assert.deepEqual(opened, ["check_hideouts"]);
  // без поиска рядом — не прятки
  const h2 = new HabitTracker();
  for (let k = 0; k < 40; k++) h2.observe(k, { player: { x: 5, z: 5 }, sinceConfirmed: 5, searching: false });
  assert.equal(h2.counts.hide_spot, 0);
  // убегал по воде: в воду в погоне (подтверждение ≤ 5 с), один эпизод на заход в воду
  const w = new HabitTracker();
  let tt = 0;
  for (let ep = 0; ep < 3; ep++) {
    for (let k = 0; k < 5; k++) w.observe(++tt, { player: { x: 0, z: 0 }, inWater: true, sinceConfirmed: 2 });
    for (let k = 0; k < 11; k++) w.observe(++tt, { player: { x: 0, z: 0 }, inWater: false, sinceConfirmed: 2 });
  }
  assert.equal(w.counts.water_escape, 3);
  assert.ok(w.unlocked.has("wait_exit"));
  // стены: 3 блока за 20 с на виду; огонь: не чаще раза в 10 с
  const s = new HabitTracker();
  for (let k = 0; k < 3; k++) s.observe(100 + k * 30, { placed: 3, sinceConfirmed: 1 });
  assert.ok(s.unlocked.has("flank_walls"));
  const f = new HabitTracker();
  for (let k = 0; k < 30; k++) f.observe(k, { fireHits: 1 });
  assert.equal(f.counts.fire, 3, "огонь — эпизод раз в 10 с");
  assert.ok(f.unlocked.has("hit_and_run"));
  // смерти игрока нет: observe её не принимает, note знает только привычки
  assert.throws(() => h.note("player_death", 1));
  assert.ok(!Object.values(BRANCHES).some((b) => /death|died|смерт/.test(b.habit)));
  // ветка извне — только при доказанной привычке; сохранение без доказательств отбрасывает ветки
  const u = new HabitTracker();
  assert.equal(u.unlock("check_hideouts"), false);
  u.counts.hide_spot = HABIT.minEvidence;
  assert.equal(u.unlock("check_hideouts"), true);
  const back = HabitTracker.fromJSON({ counts: { hide_spot: 0, fire: 5 }, unlocked: ["check_hideouts", "hit_and_run", "bogus"] });
  assert.deepEqual([...back.unlocked], ["hit_and_run"]);
  assert.deepEqual(HabitTracker.fromJSON(JSON.parse(JSON.stringify(s))).toJSON(), s.toJSON());
});

test("Профиль от LLM: строгий JSON, числа обрезаются, лишние ключи и неизвестные ветки — отказ, ветки без привычки — прочь", () => {
  const good = { aggression: 0.7, curiosity: 0.6, caution: 0.3, menaceThreshold: 0.85, cooldownSec: 25, branches: ["check_hideouts"] };
  const habits = { hide_spot: 3 };
  const r = parseProfileResponse(JSON.stringify(good), { habits });
  assert.equal(r.ok, true);
  assert.deepEqual({ ...r.profile, branches: [...r.profile.branches] }, good);
  assert.equal(parseProfileResponse("```json\n" + JSON.stringify(good) + "\n```", { habits }).ok, true, "один блок ```json допустим");
  // обрезка по границам
  const wild = parseProfileResponse(JSON.stringify({ ...good, aggression: 7, cooldownSec: 1 }), { habits });
  assert.equal(wild.ok, true);
  assert.equal(wild.profile.aggression, 1);
  assert.equal(wild.profile.cooldownSec, 8);
  assert.deepEqual(wild.clamped.sort(), ["aggression", "cooldownSec"]);
  // ветка без доказанной привычки отбрасывается (не ошибка)
  const unproven = parseProfileResponse(JSON.stringify({ ...good, branches: ["check_hideouts", "wait_exit"] }), { habits });
  assert.deepEqual([...unproven.profile.branches], ["check_hideouts"]);
  assert.deepEqual(unproven.dropped, ["wait_exit"]);
  // отказы: текст вокруг, лишний ключ, нет ключа, строка вместо числа, неизвестная ветка, не JSON
  const bad = [
    "Вот профиль: " + JSON.stringify(good),
    JSON.stringify({ ...good, kill_player: true }),
    JSON.stringify({ ...good, caution: undefined }),
    JSON.stringify({ ...good, aggression: "0.9" }),
    JSON.stringify({ ...good, branches: ["spawn_wither"] }),
    "{aggression: 1}",
    JSON.stringify([good]),
    null,
    "x".repeat(5000),
  ];
  for (const text of bad) assert.equal(parseProfileResponse(text, { habits }).ok, false, String(text).slice(0, 40));
  // запрос к LLM не содержит смертей игрока, даже если их передали
  const q = profilePrompt({ habits, stats: { minutes: 3, contacts: 2, deaths: 5, playerDeaths: 5 } });
  assert.ok(!/death/i.test(q.user));
  // правила без LLM: шаг ≤ 0.1, ветки по порогу
  const next = ruleProfile({ profile: DEFAULT_PROFILE, habits: { hide_spot: 3, fire: 1 }, stats: { minutes: 2, contacts: 0 } });
  assert.ok(Math.abs(next.aggression - DEFAULT_PROFILE.aggression) <= 0.1 + 1e-9);
  assert.deepEqual([...next.branches], ["check_hideouts"]);
  assert.equal(clampProfile({ aggression: NaN }).aggression, DEFAULT_PROFILE.aggression);
});

test("Профиль в Директоре: ветки без привычки не открываются; правила не трогают профиль от LLM", () => {
  const g = new Grid(48, 48);
  const d = new AIDirector({ seed: "p", grid: g, spawn: () => null, style: "alien" });
  const p = d.setProfile({ ...DEFAULT_PROFILE, aggression: 0.9, branches: ["check_hideouts"] }, "llm");
  assert.deepEqual([...p.branches], [], "привычки нет — ветки нет");
  assert.equal(p.aggression, 0.9);
  assert.equal(d.externalProfile, true);
  d.alien.habits.counts.hide_spot = HABIT.minEvidence;
  assert.deepEqual([...d.setProfile({ ...DEFAULT_PROFILE, branches: ["check_hideouts"] }).branches], ["check_hideouts"]);
  assert.throws(() => new AIDirector({ seed: "p", grid: g, spawn: () => null, style: "zerg" }));
});

test("Utility AI: случайный выбор среди почти равных лучшему, с сидом — воспроизводимо", () => {
  const acts = ["a", "b", "c"].map((n) => utilityAction(n, [consideration("x", (c) => c[n])], 1));
  const r = new UtilityReasoner(acts, { inertia: 0 });
  const ctx = { a: 1, b: 0.95, c: 0.5 };
  const w = { a: 1, b: 1, c: 1 };
  const count = { a: 0, b: 0, c: 0 };
  const rng = new Rng("choice");
  for (let k = 0; k < 400; k++) count[r.choose(ctx, w, null, rng, 0.08)]++;
  assert.ok(count.a > 100 && count.b > 100, JSON.stringify(count));
  assert.equal(count.c, 0, "далеко от лучшего — никогда");
  assert.equal(r.choose(ctx, w, null), "a", "без генератора — лучший");
  const again = new Rng("choice");
  const seq1 = Array.from({ length: 20 }, () => r.choose(ctx, w, null, again, 0.08)).join("");
  const again2 = new Rng("choice");
  const seq2 = Array.from({ length: 20 }, () => r.choose(ctx, w, null, again2, 0.08)).join("");
  assert.equal(seq1, seq2);
});

test("Такты и бюджеты: дальние мобы думают реже, лучи по бюджету, переезд карты сохраняет память со сдвигом", () => {
  // такты от дальности
  const g = new Grid(160, 160);
  const d = new AIDirector({ seed: "lod", grid: g, spawn: () => null });
  d.truth = { x: 10, z: 10 };
  assert.equal(d.thinkEvery({ x: 12, z: 10 }), DIRECTOR.thinkEvery.near);
  assert.equal(d.thinkEvery({ x: 10 + DIRECTOR.lod.near + 5, z: 10 }), DIRECTOR.thinkEvery.mid);
  assert.equal(d.thinkEvery({ x: 10 + DIRECTOR.lod.mid + 5, z: 10 }), DIRECTOR.thinkEvery.far);
  // в стресс-сессии с 40 мобами лучи укладываются в бюджет, часть проверок откладывается
  const r = runSession({ strategy: "fight", seed: "budget", ticks: 600, stressMobs: 40 });
  assert.ok(r.senses.rays / r.ticks <= DIRECTOR.rayBudget * 1.2 + 8, `лучей за тик ${(r.senses.rays / r.ticks).toFixed(1)}`);
  assert.ok(r.senses.checks > 0);
  // переезд: память мозгов, отряда, карты и район сдвигаются вместе с миром
  const s = new HunterSession({ strategy: "fight", seed: "rebase", style: "alien" });
  for (let t = 0; t < 400 || (!s.dir.brainList.length && t < 4000); t++) s.step();
  const dir = s.dir;
  const b = dir.brainList.find((x) => x.mem.tick > -1e8) ?? dir.brainList[0];
  assert.ok(b, "есть охотник");
  b.mem.sound(dir.tickNo, 20, 22, 0.5);
  const before = { x: b.mem.x, z: b.mem.z, area: dir.alien.area && { ...dir.alien.area } };
  dir.map.noteSighting(20, 22, 3);
  const g2 = new Grid(g.w, g.d);
  dir.rebase(g2, -8, 4);
  assert.equal(dir.grid, g2);
  assert.equal(b.mem.x, before.x - 8);
  assert.equal(b.mem.z, before.z + 4);
  assert.ok(b.mem.known(dir.tickNo), "уверенность не стёрта");
  const hot = dir.map.hottest();
  assert.ok(hot && Math.abs(hot.x - (20 - 8)) <= 4 && Math.abs(hot.z - (22 + 4)) <= 4, JSON.stringify(hot));
  if (before.area) {
    assert.equal(dir.alien.area.x, +(before.area.x - 8).toFixed(2));
    assert.equal(dir.alien.area.z, +(before.area.z + 4).toFixed(2));
  }
});
