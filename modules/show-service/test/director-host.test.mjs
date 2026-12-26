// DirectorHost без моста и сервиса: профиль охотников от LLM, прогрев, память между сценами. Сквозь сервис, с подставным
// плагином, — service-director.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DirectorHost } from "../src/director-host.js";
import { AIDirector } from "../../ai-director/src/director.js";
import { Grid } from "../../ai-director/src/grid.js";
import { DEFAULT_PROFILE } from "../../ai-director/src/profile.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function until(fn, ms = 8000, step = 20) {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - t0 > ms) return null;
    await sleep(step);
  }
}

/** Таймеры под рукой теста: срок дедлайна LLM наступает, когда тест скажет. */
function manualTimers() {
  const due = new Map();
  let next = 1;
  return {
    due,
    setTimeout: (fn, ms) => (due.set(next, { fn, ms }), next++),
    clearTimeout: (id) => due.delete(id),
    fire() {
      const all = [...due.values()];
      due.clear();
      for (const t of all) t.fn();
    },
  };
}

test("Профиль охотников от LLM (M16): запрос не чаще profileSec и не в тике, JSON — в Директор, мусор и опоздание — прежний профиль", async () => {
  let t = 1_000_000;
  const now = () => t;
  const timers = manualTimers();
  const calls = [];
  let reply = () => Promise.resolve({ ok: true, text: JSON.stringify({ ...DEFAULT_PROFILE, aggression: 0.8, menaceThreshold: 0.7, branches: ["check_hideouts"] }) });
  const llm = { ready: () => true, complete: (req) => (calls.push(req), reply()), stats: () => ({ provider: "stub" }) };
  const published = [];
  const logs = [];
  const host = new DirectorHost({
    upstream: { open: false, world: null, control: async () => ({ ok: false, reason: "closed" }) },
    mode: () => "show",
    publish: (type, d) => published.push({ type, d }),
    cfg: { llm, profileSec: 60, style: "alien" },
    log: (l) => logs.push(l),
    now,
    timers,
  });
  const flush = () => new Promise((r) => setImmediate(r));
  host.active = true;
  host.state();
  assert.equal(calls.length, 0, "пока нет среза (Директора) — профиль не спрашивают");

  const dir = new AIDirector({ seed: "svc-tuner", grid: new Grid(48, 48), spawn: () => null, style: "alien" });
  host.live.dir = dir;
  const before = dir.alien.profile;
  host.state();
  assert.equal(host.tuner.state().stats.asked, 1, "первый опрос — запрос назначен");
  assert.equal(calls.length, 0, "сам вызов LLM — уже вне опроса (микрозадача)");
  assert.equal(dir.alien.profile, before, "ответ не применяется в том же опросе: запрос асинхронный");
  await flush();
  assert.equal(calls.length, 1);
  assert.ok(!/death|смерт/i.test(calls[0].user), "смерти игрока в запрос не попадают");
  host.state();
  assert.equal(dir.alien.profile.aggression, 0.8);
  assert.equal(dir.alien.profile.menaceThreshold, 0.7);
  assert.deepEqual([...dir.alien.profile.branches], [], "ветка без доказанной привычки не открылась");
  assert.equal(dir.externalProfile, true, "правила Директора больше не перезаписывают профиль LLM");
  assert.ok(logs.some((l) => l.includes("профиль охотников от LLM")));
  const st = published.findLast((m) => m.type === "director.state").d;
  assert.equal(st.tuner.stats.accepted, 1, "состояние настройщика уходит с director.state");
  assert.equal(st.style, "alien");
  host.state();
  assert.equal(calls.length, 1, "раньше profileSec — без нового запроса");

  // мусор вместо JSON: профиль прежний, причина в счётчиках
  t += 60_000;
  reply = () => Promise.resolve({ ok: true, text: "агрессия: высокая, иди к нему" });
  host.state();
  await flush();
  host.state();
  assert.equal(calls.length, 2);
  assert.equal(dir.alien.profile.aggression, 0.8);
  assert.equal(host.tuner.state().stats.rejected, 1);
  // ключ вне схемы и число вне границ: ответ целиком отклонён или обрезан, но не управляет мобом
  t += 60_000;
  reply = () => Promise.resolve({ ok: true, text: JSON.stringify({ ...DEFAULT_PROFILE, aggression: 7, branches: [], target: { x: 1, z: 2 } }) });
  host.state();
  await flush();
  host.state();
  assert.equal(dir.alien.profile.aggression, 0.8, "лишний ключ (target) — ответ отклонён");
  assert.equal(host.tuner.state().stats.rejected, 2);

  // LLM висит: дедлайн срабатывает, запрос снят, профиль прежний, следующий — через период
  t += 60_000;
  reply = () => new Promise(() => {});
  host.state();
  await flush();
  assert.equal(host.tuner.state().inFlight, true);
  host.state();
  await flush();
  assert.equal(calls.length, 4, "пока запрос в полёте — второго нет");
  timers.fire();
  assert.equal(host.tuner.state().inFlight, false);
  assert.equal(host.tuner.state().stats.late, 1);
  assert.equal(dir.alien.profile.aggression, 0.8);

  // отряды (horde) — охотников нет, LLM о профиле не спрашивают
  t += 60_000;
  host.live.dir = new AIDirector({ seed: "svc-tuner-horde", grid: new Grid(48, 48), spawn: () => null, style: "horde" });
  host.state();
  assert.equal(calls.length, 4);
  assert.equal(host.status().tuner.stats.asked, 4);
  assert.equal(host.status().style, "alien");
});

/** Хост без моста: «плагин» на связи, SHOW MODE, мир есть; кадры и срезы подтверждать некому. */
function bareHost(cfg, extra = {}) {
  const logs = [];
  const entities = new Map([[7, { id: 7, type: "player", x: 0.5, y: 64, z: 0.5, yaw: 0, hp: 20, maxHp: 20, flags: 0 }]]);
  const host = new DirectorHost({
    upstream: { open: true, world: { ready: true, entities, tick: 1 }, control: async () => ({ ok: false, reason: "closed" }) },
    mode: () => "show",
    publish: () => {},
    cfg,
    log: (l) => logs.push(l),
    ...extra,
  });
  return { host, logs };
}

test("Прогрев до первого показа: на сцену Директор выходит прогретым, порциями; ошибка прогрева показу не мешает", async () => {
  const a = bareHost({ warmupSteps: 300, seed: "svc-warm" });
  a.host.start();
  try {
    assert.equal(a.host.ready(), false, "пока идёт прогрев — не на сцене");
    assert.deepEqual(a.host.status().warmup, { steps: 0, of: 300 });
    let free = 0;
    const busy = setInterval(() => free++, 1);
    assert.ok(await until(() => a.host.active), "после прогрева — на сцене");
    clearInterval(busy);
    assert.ok(free >= 3, `цикл событий между порциями свободен (${free})`);
    assert.equal(a.host.status().warmup.steps, 300);
    assert.ok(a.logs.findIndex((l) => l.includes("прогрет (300 шагов")) < a.logs.findIndex((l) => l.includes("включён (SHOW MODE)")), a.logs.join(" | "));
    assert.equal(a.host.live.stats.ticks, 0, "счётчики показа — без прогрева");
    assert.equal(a.host.counts.errors, 0);
  } finally {
    a.host.stop();
  }

  const b = bareHost({ warmupSteps: 300 });
  b.host.start();
  try {
    b.host.warmup.slice = () => {
      throw new Error("сломан");
    };
    assert.ok(await until(() => b.host.active), "показ начался и без прогрева");
    assert.equal(b.host.lastError, "сломан");
    assert.ok(b.logs.some((l) => l.includes("прогрев не удался (сломан)")));
  } finally {
    b.host.stop();
  }

  const c = bareHost({ warmupSteps: 1e6 });
  c.host.start();
  await sleep(20);
  c.host.stop();
  const steps = c.host.status();
  assert.equal(steps.warmup, null, "остановка обрывает прогрев");
  await sleep(20);
  assert.equal(c.host.active, false);
});

test("Без LLM профиль ведут правила Директора; привычки и профиль переходят в следующий show", () => {
  const host = new DirectorHost({
    upstream: { open: false, world: null, control: async () => ({ ok: false }) },
    mode: () => "clean",
    publish: () => {},
    cfg: { noLook: [{ x: 100, z: 100, r: 8 }] },
  });
  assert.equal(host.tuner.enabled, false);
  assert.equal(host.live.style, "alien");
  assert.deepEqual(host.live.noLook, [{ x: 100, z: 100, r: 8 }], "зоны без взгляда дошли до живого Директора");
  const dir = new AIDirector({ seed: "svc-carry", grid: new Grid(48, 48), spawn: () => null, style: "alien" });
  host.live.dir = dir;
  host.active = true;
  host.state();
  assert.equal(dir.externalProfile, false, "без LLM внешний профиль не ставится");
  dir.alien.habits.counts.hide_spot = 5;
  dir.alien.setProfile({ ...DEFAULT_PROFILE, aggression: 0.65 }, "rules");
  host.deactivate("тест");
  assert.equal(host.live.dir, null, "новая сцена");
  assert.equal(host.live.profile.aggression, 0.65, "профиль перешёл");
  assert.equal(host.live.habits.counts.hide_spot, 5, "привычки перешли");
});
