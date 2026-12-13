import { test } from "node:test";
import assert from "node:assert/strict";
import { chaosForUpstream, isChaosSource, OWNER_SOURCES, VIEWER_SOURCES, CHAOS_SOURCES } from "../src/chaos-source.js";

test("источник воздействия: владелец app/site/director, зрители donation/chat/vote — и больше ничего", () => {
  assert.deepEqual([...OWNER_SOURCES], ["app", "site", "director"]);
  assert.deepEqual([...VIEWER_SOURCES], ["donation", "chat", "vote"]);
  assert.deepEqual([...CHAOS_SOURCES], [...OWNER_SOURCES, ...VIEWER_SOURCES]);
  for (const s of CHAOS_SOURCES) assert.equal(isChaosSource(s), true, s);
  // внешний критик, раунд 0: незнакомый источник молча становился «site» — командой владельца
  for (const s of [undefined, null, "", " ", "evil", "Donation", "SITE", "app ", " chat", "vote\u0000", "аpp" /* кириллица */, 5, {}, ["app"]]) {
    assert.equal(isChaosSource(s), false, JSON.stringify(s));
    assert.deepEqual(chaosForUpstream({ effect: "taunt", params: { text: "x" }, source: s }), { ok: false, reason: "bad_source" }, JSON.stringify(s));
  }
  assert.deepEqual(chaosForUpstream(null), { ok: false, reason: "bad_source" });
});

test("наверх уходят только поля протокола: params — объект, amount — неотрицательное конечное число", () => {
  const ok = chaosForUpstream({ effect: "nemesis", params: { donor: "Ann", kind: "zombie" }, amount: 300, source: "donation", requestId: "r1", extra: 1 });
  assert.deepEqual(ok, { ok: true, d: { effect: "nemesis", params: { donor: "Ann", kind: "zombie" }, source: "donation", amount: 300 } });
  assert.deepEqual(chaosForUpstream({ effect: "taunt", params: ["x"], source: "site" }).d.params, {});
  assert.deepEqual(chaosForUpstream({ effect: "taunt", params: null, source: "site" }).d.params, {});
  for (const amount of [-1, Number.NaN, Infinity, "300", null]) assert.equal("amount" in chaosForUpstream({ effect: "taunt", source: "app", amount }).d, false, String(amount));
  assert.equal(chaosForUpstream({ effect: "taunt", source: "app", amount: 0 }).d.amount, 0);
});
