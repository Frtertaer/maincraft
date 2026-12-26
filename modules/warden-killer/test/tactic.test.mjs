import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { WardenTactic, TACTIC_OUTCOME, checkLoadout, findWarden, prepareTactic, isPrepared } from "../tactic/index.js";
import { SimBot, runAdapterEpisode, Vec3, WARDEN_ENTITY_ID } from "../tactic/testing.js";
import { SiteAnalysis } from "../src/planner.js";
import { Episode } from "../src/sim.js";
import { engineOf } from "../src/engines.js";

const MODULE = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const MODULES = resolve(MODULE, "..");

/**
 * Граф импортов от входов (import/export … from; с dynamic — и import("…") со строкой): пути относительно modules/.
 * Статический граф — то, что грузится сразу; ленивые import() (прогрев) входят только в полный пакет.
 */
function closure(entries, { dynamic = false } = {}) {
  const seen = new Set();
  const builtins = new Set();
  const stack = entries.map((e) => resolve(MODULE, e));
  const re = /(?:^|[\s;])(?:import|export)\s[^"'`;]*?from\s*["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)|^import\s*["']([^"']+)["']/gm;
  while (stack.length) {
    const f = stack.pop();
    if (seen.has(f)) continue;
    seen.add(f);
    const src = readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    for (const m of src.matchAll(re)) {
      if (m[2] && !dynamic) continue;
      const spec = m[1] ?? m[2] ?? m[3];
      if (spec.startsWith("node:")) builtins.add(spec);
      else if (spec.startsWith(".")) stack.push(resolve(dirname(f), spec));
      else builtins.add(`npm:${spec}`);
    }
  }
  return { files: [...seen].map((f) => relative(MODULES, f).split("\\").join("/")).sort(), builtins: [...builtins].sort() };
}

test("prepare: прогрев один раз на процесс, повторные вызовы ждут первый", async () => {
  let calls = 0;
  const warm = () => {
    calls++;
    return "warmed";
  };
  const [a, b] = await Promise.all([prepareTactic({ warmup: warm }), prepareTactic({ warmup: warm })]);
  assert.equal(calls, 1);
  assert.equal(a, b);
  assert.equal(a.kind, "custom");
  assert.equal(a.detail, "warmed");
  assert.ok(isPrepared());
  const c = await new WardenTactic(new SimBot({ seed: "val0" }), { warmup: warm, params: {} }).prepare();
  assert.equal(c, a, "фасад берёт тот же прогрев");
  assert.equal(calls, 1);
});

test("prepare: бот берёт движок на Rust; у каждого движка свой прогрев; незнакомый движок — отказ", async () => {
  assert.equal(new WardenTactic(new SimBot({ seed: "val0" })).engine, "wasm");
  assert.ok(!isPrepared("js"), "прогрев WASM тактике на JS не помогает");
  const { kind, detail } = await new WardenTactic(new SimBot({ seed: "val0" }), { engine: "js" }).prepare();
  assert.equal(kind, "sim");
  assert.equal(detail.episodes, 3);
  assert.ok(isPrepared("js"));
  await assert.rejects(prepareTactic({ engine: "lua" }), /движок тактики "lua" — ожидается js или wasm/);
  assert.throws(() => new WardenTactic(new SimBot({ seed: "val0" }), { engine: "lua" }), /движок тактики "lua"/);
});

test("переносимость: рантайм тактики не тянет симулятор, обучение и код вне модуля", () => {
  const rt = closure(["tactic/index.js"]);
  for (const f of rt.files) assert.ok(f.startsWith("warden-killer/"), `рантайм вне модуля: ${f}`);
  for (const banned of ["sim.js", "warden.js", "arena.js", "learn.js", "evalpool.js", "evalworker.js", "vibrations.js", "player.js", "body.js", "loadout.js", "warmup.js", "simbot.js"]) {
    assert.ok(!rt.files.some((f) => f.endsWith(`/${banned}`)), `рантайм тянет ${banned}`);
  }
  assert.deepEqual(rt.builtins, ["node:events", "node:fs"], "только встроенные модули Node, без npm");
  assert.ok(rt.files.includes("warden-killer/src/controller.js") && rt.files.includes("warden-killer/adapter/mineflayer.js"));
  // полный пакет: рантайм + ленивый прогрев + мок для тестов агента — внутри модуля и генератора случайностей core
  const full = closure(["tactic/index.js", "tactic/testing.js"], { dynamic: true });
  assert.ok(full.files.includes("warden-killer/src/warmup.js"), "ленивый прогрев входит в пакет");
  for (const f of full.files) assert.ok(f.startsWith("warden-killer/") || f === "core/src/rng.js", `пакет вне модуля: ${f}`);
  assert.ok(!full.files.some((f) => /evalpool|evalworker|learn\.js/.test(f)), "обучение в пакет не входит");
  assert.ok(full.builtins.every((b) => b.startsWith("node:")), `npm в пакете: ${full.builtins}`);
});

test("фасад: бой на моке Mineflayer совпадает с адаптером в контуре; уборка слушателей, клавиш, pathfinder", async () => {
  for (const [seed, engine] of [
    ["val19", "js"], // T0: стрелы тратятся
    ["val1", "js"], // T1
    ["val19", "wasm"],
    ["val1", "wasm"],
  ]) {
    const bot = new SimBot({ seed });
    const goals = [];
    bot.pathfinder = { setGoal: (g) => goals.push(g) };
    const hooks = [];
    const base = { tick: bot.listenerCount("physicsTick"), block: bot.listenerCount("blockUpdate"), status: bot._client.listenerCount("entity_status") };
    const tactic = new WardenTactic(bot, { engine, warmup: "none", onPause: () => hooks.push("pause"), onResume: () => hooks.push("resume") });
    const events = [];
    let controller = null;
    tactic.on("start", () => {
      controller = tactic.adapter.ctl;
    });
    tactic.on("start", (e) => events.push(["start", e.warden.id, e.snapshot?.unloadedChunks]));
    tactic.on("phase", (e) => events.push(["phase", e.phase, e.tick]));
    tactic.on("end", (r) => events.push(["end", r.outcome]));
    const fight = tactic.engage();
    assert.equal(tactic.active, true);
    assert.deepEqual(tactic.canEngage().reasons, ["busy"]);
    const busy = await tactic.engage();
    assert.equal(busy.outcome, TACTIC_OUTCOME.REFUSED);
    assert.equal(busy.reason, "busy");
    while (await bot.tick());
    const r = await fight;
    assert.ok(controller instanceof engineOf(engine).Controller, `бой ведёт ${engine}`);
    const ref = await runAdapterEpisode({ seed, params: tactic.params });
    assert.equal(r.outcome, TACTIC_OUTCOME.WIN, `${seed}: ${r.reason}`);
    assert.equal(ref.outcome, "win");
    assert.equal(r.ticks, ref.killTick, `${seed}: тик победы как у адаптера в контуре`);
    assert.equal(r.used.arrow ?? 0, ref.itemsUsed.arrow ?? 0, `${seed}: стрелы`);
    assert.deepEqual(r.plan.type, ref.plan.type);
    assert.equal(r.warden.hp, 0);
    assert.equal(r.adapter.errors, 0, `${seed}: ${r.adapter.lastError}`);
    assert.equal(r.timing.n, r.ticks);
    assert.ok(r.timing.p50 <= r.timing.p99 && r.timing.p99 <= r.timing.p999 && r.timing.p999 <= r.timing.max + 1e-9);
    // снимок 128×64×128 шире арены: столбцы за краем мира мока не загружены и считаются бедроком, как в симуляторе
    assert.deepEqual(r.snapshot.size, [128, 64, 128]);
    assert.ok(r.snapshot.unloadedChunks < r.snapshot.chunks);
    assert.deepEqual(
      r.phases.map((p) => p.phase).filter((p, i, a) => a.indexOf(p) === i),
      r.phases.map((p) => p.phase),
      "фазы не повторяются",
    );
    assert.equal(r.phases[0].phase, "analyze");
    assert.equal(r.phases.at(-1).phase, "engage");
    assert.deepEqual(events[0], ["start", WARDEN_ENTITY_ID, r.snapshot.unloadedChunks]);
    assert.deepEqual(events.at(-1), ["end", "win"]);
    assert.equal(events.filter((e) => e[0] === "phase").length, r.phases.length - 1);
    assert.equal(tactic.active, false);
    assert.equal(tactic.status().active, false);
    assert.deepEqual(goals, [null], "цель pathfinder снята на старте");
    assert.deepEqual(hooks, ["pause", "resume"]);
    assert.deepEqual(
      { tick: bot.listenerCount("physicsTick"), block: bot.listenerCount("blockUpdate"), status: bot._client.listenerCount("entity_status") },
      base,
      "слушатели сняты",
    );
    for (const k of ["entityDead", "entityGone", "death", "end", "kicked"]) assert.equal(bot.listenerCount(k), 0, k);
    assert.ok(Object.values(bot.controlState).every((v) => v === false), "клавиши отпущены");
  }
});

test("фасад: Варден виден с задержкой (пинг 100 мс) — исход всё равно ловится; тайм-аут в тиках", async () => {
  const bot = new SimBot({ seed: "val4", lag: 2 });
  const tactic = new WardenTactic(bot, { warmup: "none" });
  const fight = tactic.engage();
  while (await bot.tick());
  const r = await fight;
  assert.equal(r.outcome, TACTIC_OUTCOME.WIN);
  assert.equal(r.reason, "warden_dead");

  const bot2 = new SimBot({ seed: "val4" });
  const t2 = new WardenTactic(bot2, { warmup: "none", maxTicks: 300 });
  const f2 = t2.engage();
  for (let i = 0; i < 400 && (await bot2.tick()); i++);
  const r2 = await f2;
  assert.equal(r2.outcome, TACTIC_OUTCOME.TIMEOUT);
  assert.equal(r2.ticks, 300);
  assert.equal(bot2.listenerCount("physicsTick"), 0);
  assert.equal(bot2.ep.outcome, null, "эпизод идёт дальше без тактики");
});

// ---------- фасад на заглушке адаптера: исходы по событиям ----------


class FakeBot extends EventEmitter {
  constructor({ items = defaultItems(), wardenAt = [10, 64, 0], health = 20 } = {}) {
    super();
    this.entity = { id: 1, position: new Vec3(0, 64, 0) };
    this.health = health;
    this.food = 20;
    this.entities = { 1: this.entity };
    if (wardenAt) {
      this.warden = { id: 9, name: "warden", position: new Vec3(...wardenAt), metadata: { 6: 0, 9: 500, 16: 0 }, isValid: true };
      this.entities[9] = this.warden;
    }
    this.inventory = { slots: new Array(46).fill(null), items: () => items };
    this.controls = 0;
  }
  clearControlStates() {
    this.controls++;
  }
}

function it(name, count = 1, extra = {}) {
  return { name, count, ...extra };
}

function defaultItems() {
  return [it("bow"), it("arrow", 64), it("white_wool", 64), it("iron_pickaxe"), it("snowball", 16), it("cooked_beef", 16)];
}

class StubAdapter {
  constructor(bot, o) {
    this.bot = bot;
    this.o = o;
    this.ctl = { phase: "analyze", plan: null, planSummary: () => ({ type: this.ctl.plan?.type ?? "none" }) };
    this.stats = { errors: 0 };
    this.starts = 0;
    this.stops = 0;
    this.snapshotInfo = { unloadedChunks: 0 };
  }
  start() {
    this.starts++;
    return this;
  }
  stop() {
    this.stops++;
  }
  timing() {
    return { n: 0 };
  }
}

function stubTactic(bot, o = {}) {
  const made = [];
  const tactic = new WardenTactic(bot, {
    warmup: "none",
    params: {},
    adapterFactory: (b, opts) => {
      const a = new StubAdapter(b, opts);
      made.push(a);
      return a;
    },
    ...o,
  });
  return { tactic, made };
}

const ticks = (bot, n) => {
  for (let i = 0; i < n; i++) bot.emit("physicsTick");
};

test("фасад: исходы — смерть Вардена, закапывание, пропажа, смерть бота, отключение, ошибки, отмена", async () => {
  const cases = [
    ["entityDead", (b) => b.emit("entityDead", b.warden), "win", "warden_dead"],
    ["здоровье 0", (b) => ((b.warden.metadata[9] = 0), ticks(b, 1)), "win", "warden_dead"],
    ["закопался", (b) => ((b.warden.metadata[6] = 14), ticks(b, 2), b.emit("entityGone", b.warden)), "dug", "warden_dug"],
    ["пропал живым и не вернулся", (b) => (b.emit("entityGone", b.warden), ticks(b, 599), b.emit("entitySpawn", { id: 5, name: "warden" }), ticks(b, 1)), "lost", "warden_gone"],
    ["чужая сущность ушла", (b) => (b.emit("entityGone", { id: 5 }), b.emit("entityDead", { id: 5 }), b.emit("death")), "death", "bot_died"],
    ["отключение", (b) => b.emit("end", "socketClosed"), "disconnected", "end:socketClosed"],
    ["кик", (b) => b.emit("kicked", { text: "x" }), "disconnected", 'kicked:{"text":"x"}'],
  ];
  for (const [name, act, outcome, reason] of cases) {
    const bot = new FakeBot();
    const { tactic, made } = stubTactic(bot);
    const fight = tactic.engage();
    ticks(bot, 3);
    act(bot);
    const r = await fight;
    assert.equal(r.outcome, outcome, name);
    assert.equal(r.reason, reason, name);
    assert.equal(made[0].starts, 1, name);
    assert.equal(made[0].stops, 1, name);
    for (const ev of ["physicsTick", "entityDead", "entityGone", "entitySpawn", "death", "end", "kicked"]) assert.equal(bot.listenerCount(ev), 0, `${name}: ${ev}`);
    assert.equal(tactic.active, false, name);
  }
  // ошибки адаптера errorTicks тиков подряд
  const bot = new FakeBot();
  const { tactic, made } = stubTactic(bot, { errorTicks: 5 });
  const fight = tactic.engage();
  for (let i = 0; i < 4; i++) {
    made[0].stats.errors++;
    ticks(bot, 1);
  }
  ticks(bot, 1); // серия прервалась
  for (let i = 0; i < 5; i++) {
    made[0].stats.errors++;
    ticks(bot, 1);
  }
  const r = await fight;
  assert.equal(r.outcome, TACTIC_OUTCOME.ERROR);
  assert.equal(r.ticks, 10);
  assert.equal(r.reason, "adapter_errors");
  assert.deepEqual([r.adapter.digFails, r.adapter.lastDigError], [0, null]);
  // bot.dig() отказывает errorTicks тиков подряд (digTime Mineflayer с зачарованной киркой без dig-fix.js)
  const botD = new FakeBot();
  const sd = stubTactic(botD, { errorTicks: 5 });
  const fd = sd.tactic.engage();
  sd.made[0].stats.digFails = 0;
  sd.made[0].lastDigError = new TypeError("enchantments.concat is not a function");
  for (let i = 0; i < 3; i++) {
    sd.made[0].stats.digFails++;
    ticks(botD, 1);
  }
  ticks(botD, 1); // копание пошло — серия прервалась
  for (let i = 0; i < 5; i++) {
    sd.made[0].stats.digFails++;
    ticks(botD, 1);
  }
  const rd = await fd;
  assert.deepEqual([rd.outcome, rd.reason, rd.ticks], [TACTIC_OUTCOME.ERROR, "dig_failed", 9]);
  assert.deepEqual([rd.adapter.digFails, rd.adapter.lastDigError], [8, "enchantments.concat is not a function"]);
  assert.equal(sd.made[0].stops, 1);
  // отмена, фазы, повторный бой тем же объектом
  const bot2 = new FakeBot();
  const s = stubTactic(bot2);
  assert.equal(s.tactic.abort(), false, "без боя отменять нечего");
  const phases = [];
  s.tactic.on("phase", (e) => phases.push(`${e.phase}@${e.tick}`));
  const f2 = s.tactic.engage();
  ticks(bot2, 2);
  s.made[0].ctl.phase = "goto";
  ticks(bot2, 3);
  s.made[0].ctl.phase = "engage";
  s.made[0].ctl.plan = { type: "pillar" };
  ticks(bot2, 1);
  assert.deepEqual(s.tactic.status(), { active: true, phase: "engage", plan: "pillar", ticks: 6, warden: { id: 9, hp: 500, pose: "standing", anger: 0, visible: true } });
  assert.equal(s.tactic.abort("agent"), true);
  const r2 = await f2;
  assert.equal(r2.outcome, TACTIC_OUTCOME.ABORTED);
  assert.equal(r2.reason, "agent");
  assert.deepEqual(phases, ["goto@3", "engage@6"]);
  assert.deepEqual(r2.phases, [{ phase: "analyze", tick: 0 }, { phase: "goto", tick: 3 }, { phase: "engage", tick: 6 }]);
  assert.equal(r2.plan.type, "pillar");
  const f3 = s.tactic.engage();
  bot2.emit("entityDead", bot2.warden);
  assert.equal((await f3).outcome, "win", "второй бой тем же объектом");
  assert.equal(s.made.length, 2);
  // адаптер не стартовал
  const bot3 = new FakeBot();
  const bad = new WardenTactic(bot3, {
    warmup: "none",
    params: {},
    adapterFactory: () => ({
      start() {
        throw new Error("нет снимка");
      },
    }),
  });
  const r3 = await bad.engage();
  assert.equal(r3.outcome, TACTIC_OUTCOME.ERROR);
  assert.equal(r3.reason, "adapter_start");
  assert.equal(bad.active, false);
  assert.equal(bot3.listenerCount("physicsTick"), 0);
});

test("canEngage и checkLoadout: отказы и предупреждения", async () => {
  const none = new FakeBot({ wardenAt: null });
  assert.deepEqual(new WardenTactic(none, { params: {} }).canEngage().reasons, ["no_warden"]);
  const far = new FakeBot({ wardenAt: [100, 64, 0] });
  const tFar = new WardenTactic(far, { params: {} });
  assert.deepEqual(tFar.canEngage().reasons, ["no_warden"], "дальше engageRadius — не найден");
  assert.deepEqual(tFar.canEngage({ warden: far.warden }).reasons, ["too_far"]);
  assert.equal(findWarden(far, 200), far.warden);
  assert.equal(findWarden(far, 50), null);
  const dead = new FakeBot({ health: 0 });
  assert.deepEqual(new WardenTactic(dead, { params: {} }).canEngage().reasons, ["dead"]);
  const r = await new WardenTactic(new FakeBot({ items: [it("arrow", 64)] }), { params: {}, warmup: "none" }).engage();
  assert.equal(r.outcome, TACTIC_OUTCOME.REFUSED);
  assert.deepEqual(r.reasons, ["no_bow"]);
  assert.deepEqual(checkLoadout(new FakeBot({ items: [it("bow")] })).reasons, ["no_arrows"]);
  const bare = checkLoadout(new FakeBot({ items: [it("bow"), it("arrow", 10)], health: 9 }));
  assert.ok(bare.ok);
  assert.deepEqual(bare.warnings, ["no_blocks", "no_pickaxe", "no_snowballs", "no_food", "few_arrows", "low_health"]);
  const stone = checkLoadout(new FakeBot({ items: [it("bow"), it("arrow", 64), it("cobbled_deepslate", 64), it("diamond_pickaxe"), it("snowball", 4), it("bread", 3)] }));
  assert.deepEqual(stone.warnings, ["no_wool"]);
  // Бесконечность (компонент enchantments 1.21.1, имя по реестру): одной стрелы хватает
  const inf = new FakeBot({
    items: [it("bow", 1, { componentMap: new Map([["enchantments", { data: { enchantments: [{ id: 16, level: 1 }] } }]]) }), it("arrow", 1), it("white_wool", 64), it("netherite_pickaxe"), it("snowball", 16), it("golden_carrot", 32)],
  });
  inf.registry = { enchantments: { 16: { name: "infinity" } } };
  assert.deepEqual(checkLoadout(inf).warnings, []);
  inf.registry = { enchantments: { 16: { name: "power" } } };
  assert.deepEqual(checkLoadout(inf).warnings, ["few_arrows"]);
  assert.deepEqual(checkLoadout(new FakeBot()).warnings, []);
});

test("без кирки и с деревянной: анализ считает камень рукой или медленной киркой — без NaN, тоннели дороже", () => {
  const ep = new Episode({ seed: "dev3" });
  const run = (pickaxe) => {
    const sa = new SiteAnalysis(ep.world, { warden: ep.arena.warden, bot: ep.arena.bot, loadout: { ...ep.loadout, pickaxe }, inv: ep.inv, params: { marginH: 1, marginV: 1 } });
    sa.finish();
    const tunnels = sa.candidates.filter((c) => c.type === "tunnel");
    for (const c of sa.candidates) assert.ok(Number.isFinite(c.prepTicks), `prepTicks ${c.type}: ${c.prepTicks}`);
    return tunnels.length ? Math.min(...tunnels.map((c) => c.prepTicks)) : Infinity;
  };
  const diamond = run({ tier: "diamond", efficiency: 0 });
  const wooden = run({ tier: "wooden", efficiency: 0 });
  const hand = run(null);
  assert.ok(Number.isFinite(diamond), "с алмазной киркой тоннели есть");
  assert.ok(wooden > diamond, `деревянная медленнее: ${wooden} > ${diamond}`);
  assert.ok(hand > wooden, `рукой медленнее всего: ${hand} > ${wooden}`);
});

test("фасад: Варден вышел из дальности отслеживания и вернулся — бой продолжается с новым объектом сущности", async () => {
  const bot = new FakeBot();
  const rebinds = [];
  const { tactic, made } = stubTactic(bot, { lostTicks: 100 });
  const fight = tactic.engage();
  made[0].rebindWarden = (e) => rebinds.push(e);
  ticks(bot, 10);
  bot.emit("entityGone", bot.warden);
  delete bot.entities[9];
  ticks(bot, 40);
  assert.equal(tactic.active, true, "живой ушёл из вида — бой не кончился");
  assert.equal(tactic.status().warden.visible, false);
  const back = { id: 9, name: "warden", position: new Vec3(20, 64, 0), metadata: { 6: 0, 9: 420, 16: 80 }, isValid: true };
  bot.entities[9] = back;
  bot.emit("entitySpawn", back);
  assert.deepEqual(rebinds, [back], "адаптер перепривязан к новому объекту");
  ticks(bot, 5);
  assert.equal(tactic.status().warden.visible, true);
  assert.equal(tactic.status().warden.hp, 420, "метаданные — с нового объекта");
  back.metadata[9] = 0;
  ticks(bot, 1);
  const r = await fight;
  assert.equal(r.outcome, TACTIC_OUTCOME.WIN);
  assert.deepEqual(r.outOfView, [{ from: 10, to: 50 }]);
});
