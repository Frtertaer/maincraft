import { test } from "node:test";
import assert from "node:assert/strict";
import { decodeToken, capsForRole, normalizeBase, reasonText, fmtDuration, fmtMoney, eventSummary, donationRows, buildChaosBody, overlayUrl, clip } from "../lib.js";
import { issueToken } from "../../bridge/src/token.js";

const SECRET = "panel-test-secret-0123456789-abcdefghijklmn";

test("decodeToken: роль, срок и sub из токена сервиса; ключ ovk_ — overlay; мусор — null", () => {
  const exp = Math.floor(Date.now() / 1000) + 600;
  const t = issueToken(SECRET, { role: "app", exp, sub: "panel" });
  assert.deepEqual(decodeToken(t), { role: "app", exp, sub: "panel", key: false });
  assert.deepEqual(decodeToken("ovk_abc"), { role: "overlay", exp: null, sub: null, key: true });
  for (const bad of ["", "x", "a.b.c", "!!.??", null, issueToken(SECRET, { role: "app", exp }).replace(/^[^.]+/, "eyJyb2xlIjoiZ29kIiwiZXhwIjoxfQ")]) assert.equal(decodeToken(bad), null);
});

test("capsForRole: управление только у app и operator, ключи оверлея — только через /whoami", () => {
  assert.deepEqual(capsForRole("overlay"), { mode: false, chaos: false, overlayKeys: false, overlayKeysManage: false });
  assert.equal(capsForRole("app").mode, false, "режим переключает только operator");
  assert.equal(capsForRole("app").chaos, true);
  assert.equal(capsForRole("operator").mode, true);
  assert.equal(capsForRole("operator").chaos, true);
});

test("normalizeBase: пусто — этот сайт; только http(s), без логина; путь отбрасывается", () => {
  assert.deepEqual(normalizeBase(""), { ok: true, base: "" });
  assert.deepEqual(normalizeBase(" https://show.example.com/x/ "), { ok: true, base: "https://show.example.com" });
  assert.deepEqual(normalizeBase("http://127.0.0.1:8792"), { ok: true, base: "http://127.0.0.1:8792" });
  assert.equal(normalizeBase("javascript:alert(1)").ok, false);
  assert.equal(normalizeBase("https://u:p@show.example.com").ok, false);
  assert.equal(normalizeBase("не адрес").ok, false);
});

test("тексты: причины, длительность, деньги", () => {
  assert.equal(reasonText("clean_mode"), "сервер в CLEAN RUN: воздействия выключены");
  assert.equal(reasonText("weird"), "отказ: weird");
  assert.equal(fmtDuration(42), "42 с");
  assert.equal(fmtDuration(3725), "1 ч 2 мин");
  assert.equal(fmtDuration(90000), "1 д 1 ч");
  assert.match(fmtMoney(100, "RUB"), /^100 ₽$/);
  assert.match(fmtMoney(5, "usd"), /USD/);
});

test("eventSummary и donationRows: события ленты и история донатов", () => {
  const ev = [
    { id: 1, at: 1, t: "mode.state", d: { mode: "show", source: "control" } },
    { id: 2, at: 2, t: "donation.event", d: { id: "webhook:d-1", viewer: "Вася", amount: 100, currency: "RUB", title: "Насмешка", status: "queued", message: "<b>привет</b>" } },
    { id: 3, at: 3, t: "chaos.event", d: { effect: "taunt", status: "cancelled", reason: "clean_mode", viewer: "Оля" } },
    { id: 4, at: 4, t: "donation.event", d: { viewer: "", amount: 50, status: "overlay_only", reason: "clean_mode" } },
  ];
  assert.equal(eventSummary(ev[0]).title, "Режим: SHOW MODE");
  assert.match(eventSummary(ev[2]).title, /Насмешка: отменено/);
  assert.match(eventSummary(ev[2]).detail, /CLEAN RUN/);
  assert.equal(eventSummary(ev[2]).tone, "bad");
  const rows = donationRows(ev);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].viewer, "Аноним");
  assert.equal(rows[0].status, "только оверлей");
  assert.equal(rows[1].message, "<b>привет</b>", "текст как есть: экранирование делает textContent");
  assert.equal(eventSummary({ t: "x" }).title, "x");
});

test("buildChaosBody: тело POST /chaos и проверки формы", () => {
  assert.deepEqual(buildChaosBody("taunt", { text: " держись " }), { ok: true, body: { effect: "taunt", source: "site", params: { text: "держись" } } });
  assert.equal(buildChaosBody("taunt", {}).ok, false);
  assert.equal(buildChaosBody("menace_surge", { amount: "500" }).body.amount, 500);
  assert.equal(buildChaosBody("menace_surge", { amount: "-1" }).ok, false);
  assert.equal(buildChaosBody("boss_mutation", { archetype: "stalker", duration: "45" }).body.params.duration, 45);
  assert.equal(buildChaosBody("boss_mutation", { duration: "9999" }).ok, false);
  assert.equal(buildChaosBody("__proto__").ok, false);
  assert.equal(buildChaosBody("warden_lure").ok, true);
});

test("overlayUrl и clip", () => {
  assert.equal(overlayUrl("", "http://127.0.0.1:8792", "/overlay?token=ovk_x"), "http://127.0.0.1:8792/overlay?token=ovk_x");
  assert.equal(overlayUrl("https://show.example.com", "http://other", "/overlay?token=ovk_x"), "https://show.example.com/overlay?token=ovk_x");
  assert.equal(clip("a\nb"), "a b");
  assert.equal(clip("abcdef", 4), "abc…");
});

test("Директор: сведения из /director или из /state, строки статуса, последние действия", async () => {
  const { directorInfo, directorRows, directorRecent } = await import("../lib.js");
  assert.deepEqual(directorInfo({ ok: true, enabled: false }, null), { enabled: false, full: true, d: { ok: true, enabled: false } });
  const fallback = directorInfo({ ok: false, reason: "not_found" }, { directorHost: { enabled: true, active: false } });
  assert.deepEqual([fallback.enabled, fallback.full], [true, false]);
  assert.deepEqual(directorInfo(null, {}), { enabled: false, full: false, d: null });
  const d = {
    ok: true,
    enabled: true,
    active: true,
    paused: false,
    director: { menace: 0.42, phase: "build", alive: 5 },
    settings: { maxAlive: 12 },
    process: { state: "running", pid: 77, starts: 3, lastExit: "сигнал 9" },
    counts: { frames: 100, acked: 98, failed: { timeout: 2 }, errors: 0 },
    llmProvider: "anthropic",
    llm: { provider: "anthropic", breaker: "open" },
    engine: { lines: 10, llmLines: 4, fallback: 6 },
    recent: [{ at: 1, kind: "process", text: "помощник запущен" }, { at: 2, kind: "operator", text: "пауза", by: "owner" }],
  };
  const rows = Object.fromEntries(directorRows(d).map(([k, v, c]) => [k, [v, c]]));
  assert.deepEqual(rows["Сцена"], ["идёт (SHOW MODE)", "good"]);
  assert.deepEqual(rows["Помощник"], ["работает, pid 77", "good"]);
  assert.deepEqual(rows["Перезапусков"], ["2", "warn"]);
  assert.equal(rows["Последний выход"][0], "сигнал 9");
  assert.equal(rows["Угроза"][0], "42%");
  assert.equal(rows["Мобов"][0], "5 из 12");
  assert.equal(rows["Кадров плагину"][0], "100, принято 98, отказов 2");
  assert.match(rows["Реплики"][0], /^anthropic, предохранитель open, реплик 10/);
  assert.equal(directorRows({ ...d, paused: true })[0][1], "на паузе");
  const rec = directorRecent(d);
  assert.deepEqual(rec.map((r) => r.text), ["пауза", "помощник запущен"], "новые сверху");
  assert.equal(rec[0].by, "owner");
});

test("Директор: тело настроек — только изменённое, пределы как у сервиса", async () => {
  const { directorPatch, eventSummary: ev } = await import("../lib.js");
  const cur = { paused: false, labels: false, maxAlive: 30, stressMobs: 0, llmDeadlineMs: 1500, llmTimeoutMs: 4000 };
  assert.deepEqual(directorPatch({ maxAlive: "30", labels: false }, cur), { ok: true, body: {}, changed: [] });
  assert.deepEqual(directorPatch({ maxAlive: "12", labels: true, paused: false }, cur), { ok: true, body: { labels: true, maxAlive: 12 }, changed: ["labels", "maxAlive"] });
  assert.deepEqual(directorPatch({ paused: true }, cur).body, { paused: true });
  for (const bad of [{ maxAlive: "0" }, { maxAlive: "65" }, { maxAlive: "1.5" }, { maxAlive: "" }, { stressMobs: "-1" }, { llmDeadlineMs: "99" }, { llmTimeoutMs: "60001" }]) {
    assert.equal(directorPatch(bad, cur).ok, false, JSON.stringify(bad));
  }
  assert.equal(ev({ t: "director.settings", d: { by: "owner", changed: ["paused"], paused: true } }).title, "Директор: пауза");
  assert.equal(ev({ t: "director.settings", d: { by: "owner", changed: ["maxAlive"], paused: false } }).detail, "оператор owner · мобов");
  assert.equal(ev({ t: "director.restart", d: { by: "owner" } }).title, "Директор: перезапуск помощника");
});
