import { test } from "node:test";
import assert from "node:assert/strict";
import { normalize, valueOf, cleanName, cleanMessage, isPaid, parseTime, RATES } from "../src/events.js";
import { ViewerBus } from "../src/bus.js";
import { parseCommand } from "../src/commands.js";
import { StreamSimulator } from "../src/sim.js";

const ev = (o = {}) => ({ id: "1", source: "donationalerts", type: "donation", user: "Вася", amount: 100, currency: "RUB", message: "привет", ts: 1_800_000_000_000, ...o });

test("normalize: ценность в рублях, очистка имени и текста, неизменяемость", () => {
  const e = normalize(ev({ amount: 5, currency: "usd", user: " <b>Тёмный\u0007Крипер</b> ", message: "текст\u200bс\u0000мусором <script>" }));
  assert.equal(e.value, 5 * RATES.USD);
  assert.equal(e.currency, "USD");
  assert.equal(e.user, "bТёмныйКрипер/b");
  assert.equal(e.message, "текст с мусором script");
  assert.ok(Object.isFrozen(e));
  assert.equal(normalize(ev({ type: "chat", amount: 999 })).value, 0);
  assert.equal(normalize(ev({ user: "   " })).user, "Аноним");
  assert.equal(cleanName("x".repeat(80)).length, 32);
  assert.equal(cleanMessage("y".repeat(500)).length, 300);
  assert.equal(valueOf(1000, "BITS"), 900);
  assert.equal(valueOf(10, "XYZ"), 0);
  assert.equal(valueOf(-5, "RUB"), 0);
  assert.ok(isPaid(normalize(ev())));
  assert.ok(!isPaid(normalize(ev({ type: "chat" }))));
});

test("имя, текст и аргументы команд не обрываются на половине эмодзи", () => {
  assert.equal(cleanName("a".repeat(31) + "😀"), "a".repeat(31));
  assert.equal(cleanMessage("a".repeat(299) + "😀!"), "a".repeat(299));
  assert.equal(parseCommand("!немезида " + "a".repeat(39) + "😀").args.name, "a".repeat(39));
  assert.equal(parseCommand("!насмешка " + "a".repeat(199) + "😀").args.text, "a".repeat(199));
});

test("время доната: ISO 8601 и «ГГГГ-ММ-ДД ЧЧ:ММ:СС»; без пояса — UTC; несуществующая дата — не время", () => {
  const noon = Date.UTC(2026, 11, 25, 12, 0, 0);
  for (const s of ["2026-12-25 12:00:00", "2026-12-25T12:00:00", "2026-12-25T12:00:00Z", "2026-12-25T15:00:00+03:00", "2026-12-25T06:30:00-0530"]) assert.equal(parseTime(s), noon, s);
  assert.equal(parseTime("2026-12-25T12:00:00.25Z"), noon + 250);
  assert.equal(parseTime("2024-02-29 00:00:01"), Date.UTC(2024, 1, 29, 0, 0, 1));
  for (const s of ["", null, "вчера", "2026-12-25", "2026-13-01 00:00:00", "2026-02-30 10:00:00", "2026-02-29 10:00:00", "2026-12-25 25:00:00", "2026-12-25 12:00:00 MSK", "1969-12-31 23:59:59", "0099-01-01 00:00:00", "1970-01-01 00:00:00"]) {
    assert.ok(Number.isNaN(parseTime(s)), String(s));
  }
});

test("normalize отвергает события без источника, типа, id, времени или с плохой суммой", () => {
  assert.throws(() => normalize(ev({ source: "vk" })), /источник/);
  assert.throws(() => normalize(ev({ type: "gift" })), /тип/);
  assert.throws(() => normalize(ev({ id: "" })), /id/);
  assert.throws(() => normalize(ev({ ts: 0 })), /времени/);
  assert.throws(() => normalize(ev({ amount: "много" })), /сумма/);
  assert.throws(() => normalize(null), /объект/);
});

test("Шина: повтор доставки отсеивается, платные не теряются при флуде чата, порядок прихода сохраняется", () => {
  const bus = new ViewerBus({ maxChat: 50 });
  assert.equal(bus.push(ev({ id: "d1" })), "ok");
  assert.equal(bus.push(ev({ id: "d1" })), "duplicate");
  assert.equal(bus.push(ev({ id: "d1", source: "twitch", type: "cheer", currency: "BITS" })), "ok", "другой источник — другое событие");
  assert.equal(bus.push({ id: "bad", source: "donationalerts", type: "donation", ts: 1 }), "invalid");
  for (let i = 0; i < 1000; i++) {
    bus.push(ev({ id: `c${i}`, type: "chat", source: "twitch", message: `${i}` }));
    if (i % 100 === 0) bus.push(ev({ id: `p${i}` }));
  }
  assert.equal(bus.stats.duplicates, 1);
  assert.equal(bus.stats.invalid, 1);
  assert.equal(bus.stats.chatDropped, 950);
  const out = bus.drain();
  const paid = out.filter(isPaid);
  assert.equal(paid.length, 2 + 10, "все платные на месте");
  assert.equal(out.filter((e) => e.type === "chat").length, 50);
  // последние 50 сообщений чата, по порядку
  assert.deepEqual(out.filter((e) => e.type === "chat").map((e) => e.message), Array.from({ length: 50 }, (_, i) => `${950 + i}`));
  // платные d1 и twitch:d1 пришли раньше всего чата
  assert.equal(out[0].id, "d1");
  assert.equal(bus.depth(), 0);
});

test("Шина: drain(limit) отдаёт по частям без потерь", () => {
  const bus = new ViewerBus();
  for (let i = 0; i < 25; i++) bus.push(ev({ id: `x${i}`, type: i % 2 ? "chat" : "donation" }));
  const got = [...bus.drain(10), ...bus.drain(10), ...bus.drain(10)];
  assert.deepEqual(got.map((e) => e.id), Array.from({ length: 25 }, (_, i) => `x${i}`));
});

test("Команды: эффекты, черты, имена, мутации, проклятия, голоса, английские синонимы", () => {
  assert.deepEqual(parseCommand("!немезида агрессия Гриша"), { effect: "nemesis", args: { trait: "aggression", name: "Гриша" } });
  assert.deepEqual(parseCommand("привет стример! !Немезида Хитрый"), { effect: "nemesis", args: { trait: "cunning" } });
  assert.deepEqual(parseCommand("!nemesis sadist Bob the Builder"), { effect: "nemesis", args: { trait: "sadism", name: "Bob the Builder" } });
  assert.deepEqual(parseCommand("!угроза"), { effect: "menace_surge", args: {} });
  assert.deepEqual(parseCommand("!приманка!"), { effect: "warden_lure", args: {} });
  assert.deepEqual(parseCommand("!проклятие еда"), { effect: "inventory_curse", args: { variant: "rotten_food" } });
  assert.deepEqual(parseCommand("!curse shuffle"), { effect: "inventory_curse", args: { variant: "shuffle_hotbar" } });
  assert.deepEqual(parseCommand("!мутация охотник за едой"), { effect: "boss_mutation", args: { archetype: "food_hunter" } });
  assert.deepEqual(parseCommand("!мутация Берсерк!!!"), { effect: "boss_mutation", args: { archetype: "berserker" } });
  assert.deepEqual(parseCommand("!голосование"), { effect: "vote_torture", args: {} });
  assert.deepEqual(parseCommand("!насмешка ну ты и черепаха"), { effect: "taunt", args: { text: "ну ты и черепаха" } });
  assert.deepEqual(parseCommand("!2"), { vote: 2 });
  assert.deepEqual(parseCommand("голосую !3 за лаву"), { vote: 3 });
  assert.equal(parseCommand("!10"), null);
  assert.equal(parseCommand("просто текст"), null);
  assert.equal(parseCommand("почта a!угроза"), null, "команда — отдельное слово");
  assert.equal(parseCommand("!неизвестно"), null);
  assert.deepEqual(parseCommand("!немезида !угроза"), { effect: "nemesis", args: {} }, "аргументы — до следующей команды");
});

test("Симулятор потока: детерминирован от сида, рейды усиливают поток, повторы доставки есть", () => {
  const run = (seed) => {
    const s = new StreamSimulator({ seed, raidEveryMin: 5 });
    const out = [];
    for (let i = 0; i < 20 * 60; i++) out.push(...s.advance(1000));
    return { out, s };
  };
  const a = run("t1");
  const b = run("t1");
  assert.deepEqual(a.out, b.out);
  const c = run("t2");
  assert.notDeepEqual(a.out.slice(0, 50), c.out.slice(0, 50));
  const { out, s } = a;
  // первые доставки упорядочены по времени (повтор несёт время исходного события)
  const firstSeen = new Set();
  let lastTs = 0;
  for (const e of out) {
    const k = `${e.source}:${e.id}`;
    if (firstSeen.has(k)) continue;
    firstSeen.add(k);
    assert.ok(e.ts >= lastTs);
    lastTs = e.ts;
  }
  // рейды: интенсивность платных событий в окне рейда выше в разы
  const start = s.startTs;
  let inRaid = 0;
  let outRaid = 0;
  for (const e of out) {
    if (!isPaid(e)) continue;
    if (s.raidAt(e.ts - start)) inRaid++;
    else outRaid++;
  }
  const raidSec = 3 * s.raidSec; // рейды на 5, 10, 15 минуте
  const rateIn = inRaid / raidSec;
  const rateOut = outRaid / (1200 - raidSec);
  assert.ok(rateIn > 3 * rateOut, `рейд ${rateIn.toFixed(3)}/с против ${rateOut.toFixed(3)}/с`);
  // повторы доставки: id повторяется
  const ids = out.filter(isPaid).map((e) => `${e.source}:${e.id}`);
  assert.equal(ids.length - new Set(ids).size, s.stats.dup);
  assert.ok(s.stats.dup >= 1);
  // постоянные донатеры: самый активный зритель даёт заметную долю платных событий (закон Ципфа)
  const by = {};
  for (const e of out.filter(isPaid)) by[e.user] = (by[e.user] ?? 0) + 1;
  const top = Math.max(...Object.values(by));
  assert.ok(top / s.stats.paid > 0.05, `доля самого активного ${(top / s.stats.paid).toFixed(3)}`);
  // все события проходят нормализацию (уже нормализованы)
  for (const e of out.slice(0, 200)) assert.ok(Object.isFrozen(e));
});

test("Симулятор: голоса в чате появляются только во время голосования", () => {
  const s = new StreamSimulator({ seed: "v", chatPerSec: 10 });
  const quiet = s.advance(30_000).filter((e) => /^!\d$/.test(e.message));
  assert.equal(quiet.length, 0);
  s.voting = 3;
  const votes = s.advance(30_000).filter((e) => /^!\d$/.test(e.message));
  assert.ok(votes.length > 50);
  assert.ok(votes.every((e) => ["!1", "!2", "!3"].includes(e.message)));
});
