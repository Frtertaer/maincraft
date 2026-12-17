// M16: настройщик профиля охотников (Система A) — асинхронно, строго, прежний профиль при любой ошибке.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ProfileTuner, TUNER } from "../src/profile-tuner.js";
import { DEFAULT_PROFILE } from "../../ai-director/src/profile.js";

/** Ручные таймеры и часы. */
function fakeTime() {
  const t = { ms: 0, list: [] };
  t.now = () => t.ms;
  t.timers = {
    setTimeout: (fn, ms) => {
      const h = { fn, at: t.ms + ms, done: false };
      t.list.push(h);
      return h;
    },
    clearTimeout: (h) => {
      if (h) h.done = true;
    },
  };
  t.advance = (ms) => {
    t.ms += ms;
    for (const h of t.list) if (!h.done && h.at <= t.ms) {
      h.done = true;
      h.fn();
    }
  };
  return t;
}

const flush = () => new Promise((r) => setImmediate(r));
const input = (habits = { hide_spot: 3 }) => ({ profile: DEFAULT_PROFILE, habits, stats: { minutes: 2, contacts: 1, playerDeaths: 4 } });
const good = { aggression: 0.7, curiosity: 0.6, caution: 0.35, menaceThreshold: 0.85, cooldownSec: 25, branches: ["check_hideouts"] };

test("Настройщик: не чаще раза в everySec, ответ — через take(), запрос без смертей игрока", async () => {
  const t = fakeTime();
  const asks = [];
  const llm = { complete: async (req) => (asks.push(req), { ok: true, text: JSON.stringify(good) }) };
  const tuner = new ProfileTuner({ llm, everySec: 60, now: t.now, timers: t.timers });
  assert.equal(tuner.maybeRun(input()), true);
  assert.equal(tuner.maybeRun(input()), false, "в полёте");
  assert.equal(tuner.take(), null, "ответа ещё нет: тик не ждёт");
  await flush();
  const p = tuner.take();
  assert.equal(p.ok, true);
  assert.deepEqual([...p.profile.branches], ["check_hideouts"]);
  assert.equal(tuner.take(), null, "один раз");
  assert.ok(!/death/i.test(asks[0].user), "в запросе нет смертей игрока");
  assert.equal(asks[0].maxTokens, TUNER.maxTokens);
  t.advance(30_000);
  assert.equal(tuner.maybeRun(input()), false, "раньше минуты — нет");
  t.advance(30_000);
  assert.equal(tuner.maybeRun(input()), true);
  // интервал зажат в 60–300 с
  assert.equal(new ProfileTuner({ llm, everySec: 5 }).everyMs, 60_000);
  assert.equal(new ProfileTuner({ llm, everySec: 9999 }).everyMs, 300_000);
});

test("Настройщик: отказ клиента, неверный JSON, лишние ключи, опоздание — профиль не меняется", async () => {
  const t = fakeTime();
  const answers = [
    { ok: false, reason: "breaker_open" },
    { ok: true, text: "Конечно! Вот профиль: {}" },
    { ok: true, text: JSON.stringify({ ...good, spawn: "wither" }) },
    { ok: true, text: JSON.stringify({ ...good, branches: ["wait_exit"] }) }, // привычки нет — ветка отброшена
  ];
  let k = 0;
  const llm = { complete: async () => answers[k++] };
  const tuner = new ProfileTuner({ llm, everySec: 60, now: t.now, timers: t.timers });
  for (let i = 0; i < 4; i++) {
    assert.equal(tuner.maybeRun(input()), true);
    await flush();
    t.advance(60_000);
  }
  assert.equal(tuner.stats.failed, 1);
  assert.equal(tuner.stats.rejected, 2);
  assert.equal(tuner.stats.accepted, 1);
  assert.equal(tuner.stats.dropped, 1);
  const last = tuner.take();
  assert.deepEqual([...last.profile.branches], [], "ветка без доказанной привычки не открыта");
  // опоздание: ответ после дедлайна выбрасывается
  const slow = { complete: () => new Promise((r) => setTimeout(() => r({ ok: true, text: JSON.stringify(good) }), 30)) };
  const t2 = fakeTime();
  const late = new ProfileTuner({ llm: slow, everySec: 60, deadlineMs: 1000, now: t2.now, timers: t2.timers });
  late.maybeRun(input());
  t2.advance(1000);
  assert.equal(late.stats.late, 1);
  assert.equal(late.inFlight, false);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(late.take(), null, "поздний ответ не применяется");
  // занятый клиент: не спрашивать, попробовать позже
  const busy = new ProfileTuner({ llm: { ready: () => false, complete: async () => ({ ok: true, text: "{}" }) }, now: t.now, timers: t.timers });
  assert.equal(busy.maybeRun(input()), false);
  assert.equal(busy.stats.skipped, 1);
  // без клиента — выключен
  assert.equal(new ProfileTuner({ llm: null }).maybeRun(input()), false);
});
