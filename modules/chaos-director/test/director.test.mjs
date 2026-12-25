import { test } from "node:test";
import assert from "node:assert/strict";
import { ChaosLimiter, LIMITER } from "../src/limiter.js";
import { Vote } from "../src/votes.js";
import { ChaosDirector, CHAOS } from "../src/director.js";
import { CATALOG, validateCatalog, fillBeat, NEMESIS_KINDS, PROTECTED_ITEMS } from "../src/catalog.js";
import { normalize } from "../src/events.js";
import { ViewerBus } from "../src/bus.js";
import { StreamSimulator } from "../src/sim.js";
import { Rng } from "../../core/src/rng.js";

let nid = 0;
const paid = (message, value = 1000, user = "Донатер", source = "donationalerts") =>
  normalize({ id: `e${++nid}`, source, type: "donation", user, amount: value, currency: "RUB", message, ts: 1_800_000_000_000 + nid });
const chat = (message, user) => normalize({ id: `c${++nid}`, source: "twitch", type: "chat", user, message, ts: 1_800_000_000_000 + nid });

/** Хост-заглушка: исполняет всё; fail(effect) → отказ. */
function run(cd, { from = 0, to, dt = 0.25, risk = () => 0, fail = () => null, chaosAlive = () => 0, onAction = () => {} }) {
  const actions = [];
  for (let t = from + dt; t <= to + 1e-9; t += dt) {
    for (const a of cd.update(t, { risk: risk(t), chaosAlive: chaosAlive(t) })) {
      actions.push({ ...a, t });
      onAction(a, t);
      const reason = fail(a, t);
      cd.ack(a.id, reason ? { ok: false, reason } : { ok: true, target: "моб" });
    }
  }
  return actions;
}

test("Каталог: все воздействия описаны, опасные не дешевле безопасных, подстановка текстов", () => {
  assert.deepEqual(validateCatalog(CATALOG), []);
  assert.ok(validateCatalog({ x: { price: 0, danger: 5, cooldown: -1, telegraph: 0, beats: {} } }).length >= 3);
  for (const e of Object.values(CATALOG)) if (e.danger >= 2) assert.ok(e.telegraph >= 3, `${e.title}: у опасного есть предупреждение`);
  assert.equal(fillBeat("{donor} призывает «{name}» {x}", { donor: "A", name: "B" }), "A призывает «B» {x}");
  for (const kinds of Object.values(NEMESIS_KINDS)) assert.ok(kinds.length >= 2);
  assert.ok(PROTECTED_ITEMS.includes("totem_of_undying") && PROTECTED_ITEMS.includes("water_bucket"));
});

test("Лимитер: кулдаун, пауза между опасными, жетоны, ворота риска с выдержкой", () => {
  const l = new ChaosLimiter();
  l.observe(0, 0);
  l.observe(5, 0);
  assert.equal(l.check("nemesis", 5).ok, true);
  l.commit("nemesis", 5);
  assert.equal(l.check("nemesis", 6).reason, "cooldown");
  assert.equal(l.check("warden_lure", 6).reason, "gap");
  assert.equal(l.check("menace_surge", 6).ok, true, "паника (класс 1) не ждёт паузы");
  assert.equal(l.check("taunt", 6).ok, true);
  l.observe(16, 0);
  assert.equal(l.check("warden_lure", 16).ok, true);
  // ведро жетонов: без паузы две «высокие» подряд опустошают его, проклятие ждёт пополнения
  const k = new ChaosLimiter({ params: { gapSec: 0 } });
  k.observe(0, 0);
  k.observe(5, 0);
  k.commit("warden_lure", 5);
  k.commit("nemesis", 5);
  const blocked = k.check("inventory_curse", 6);
  assert.equal(blocked.reason, "tokens");
  assert.ok(Math.abs(blocked.wait - (1 - 1 / 15) * 15) < 1e-6);
  k.observe(20, 0);
  assert.equal(k.check("inventory_curse", 20).ok, true);
  // риск: класс 3 закрыт при риске ≥ 0.5, открывается через calmSec после спада
  const r = new ChaosLimiter();
  r.observe(0, 0.6);
  r.observe(10, 0.6);
  assert.equal(r.check("nemesis", 10).reason, "risk");
  assert.equal(r.check("inventory_curse", 10).ok, true, "класс 2 открыт до 0.65");
  r.observe(11, 0.3);
  assert.equal(r.check("nemesis", 12).reason, "risk", "выдержка calmSec");
  r.observe(14.5, 0.3);
  assert.equal(r.check("nemesis", 14.5).ok, true);
  r.observe(15, 0.9);
  assert.equal(r.check("menace_surge", 15).reason, "risk");
  assert.equal(r.check("taunt", 15).ok, true, "насмешка без ворот");
  assert.ok(r.hold("nemesis"));
  assert.ok(!r.hold("menace_surge"));
});

test("Лимитер: цена растёт со спросом и остывает; кулдаун растёт со стрессом бота", () => {
  const l = new ChaosLimiter();
  assert.equal(l.price("nemesis", 0), CATALOG.nemesis.price);
  for (let i = 0; i < 10; i++) l.request("nemesis", 500, i);
  const hot = l.price("nemesis", 10);
  assert.ok(hot > CATALOG.nemesis.price * 2, `цена при спросе ${hot}`);
  assert.ok(hot <= CATALOG.nemesis.price * LIMITER.priceMaxMul);
  assert.equal(hot % LIMITER.priceStep, 0);
  const cool = l.price("nemesis", 10 + 5 * LIMITER.demandTau);
  assert.ok(cool <= CATALOG.nemesis.price + LIMITER.priceStep, `остыла до ${cool}`);
  assert.equal(l.price("warden_lure", 10), CATALOG.warden_lure.price, "спрос не перетекает между воздействиями");
  const s = new ChaosLimiter();
  s.observe(0, 1);
  s.observe(60, 1);
  assert.ok(s.cooldown("nemesis") > CATALOG.nemesis.cooldown * 1.8);
  assert.ok(new ChaosLimiter().cooldown("nemesis") === CATALOG.nemesis.cooldown);
});

test("Голосование: один зритель — один голос, платный вес, ничья — мягкая пытка, без голосов — сид", () => {
  const opts = [{ effect: "nemesis" }, { effect: "menace_surge" }, { effect: "inventory_curse" }];
  const v = new Vote({ id: "v1", options: opts, startAt: 0, endAt: 40, catalog: CATALOG });
  assert.ok(v.vote("a", 1, 1));
  assert.ok(v.vote("a", 1, 2), "повтор того же зрителя заменяет голос");
  assert.ok(v.vote("b", 2, 3));
  assert.deepEqual(v.tally(), [1, 1, 0]);
  assert.equal(v.winner(new Rng(1)), 1, "ничья — более мягкое воздействие");
  assert.ok(v.vote("c", 1, 4, 350), "платный голос");
  assert.deepEqual(v.tally(), [5, 1, 0]);
  assert.ok(v.vote("c", 3, 5), "передумал бесплатно: вес сохраняется");
  assert.deepEqual(v.tally(), [1, 1, 4]);
  assert.ok(!v.vote("d", 4, 6), "нет такого варианта");
  assert.ok(!v.vote("d", 1, 41), "голосование закрыто");
  assert.equal(v.winner(new Rng(1)), 2);
  const empty = new Vote({ id: "v2", options: opts, startAt: 0, endAt: 1, catalog: CATALOG });
  const picks = new Set(Array.from({ length: 30 }, (_, i) => empty.winner(new Rng(i))));
  assert.ok(picks.size >= 2, "без голосов выбирает генератор");
  assert.equal(empty.winner(new Rng(7)), empty.winner(new Rng(7)));
});

test("Спам немезидами за секунду: опасные начала разнесены паузой и кулдауном, деньги учтены", () => {
  const cd = new ChaosDirector({ seed: "spam", botName: "Бот" });
  for (let i = 0; i < 30; i++) cd.ingest(paid(`!немезида агрессия Номер${i}`, 2000, `u${i}`), 0.5 + i * 0.03);
  const actions = run(cd, { to: 3600 });
  const starts = cd.log.filter((x) => x.kind === "start" && x.danger >= 2).map((x) => x.t);
  for (let i = 1; i < starts.length; i++) assert.ok(starts[i] - starts[i - 1] >= LIMITER.gapSec - 1e-9);
  const nemesisStarts = cd.log.filter((x) => x.kind === "start" && x.effect === "nemesis").map((x) => x.t);
  for (let i = 1; i < nemesisStarts.length; i++) assert.ok(nemesisStarts[i] - nemesisStarts[i - 1] >= CATALOG.nemesis.cooldown - 1e-9);
  // в первую минуту — не больше двух немезид (ведро и кулдаун), а не 30
  assert.ok(actions.filter((a) => a.effect === "nemesis" && a.t < 60).length <= 2);
  const a = cd.audit();
  assert.equal(a.lost, 0);
  assert.equal(a.received, 30);
  assert.equal(a.inFlight, 0, "к концу часа все исполнены (часть — мягкой заменой после maxWaitSec)");
  assert.equal(actions.length, 30);
  assert.ok(actions.filter((x) => x.effect === "nemesis").length >= 10);
  // имена от донатеров, черта — агрессия
  const first = actions.find((x) => x.effect === "nemesis");
  assert.equal(first.args.name, "Номер0");
  assert.equal(first.args.trait, "aggression");
  assert.ok(NEMESIS_KINDS.aggression.includes(first.args.kind));
  assert.deepEqual(first.args.hates, ["Бот"]);
});

test("Ворота риска: при высоком риске опасное ждёт, паника идёт; после спада — срабатывает", () => {
  const cd = new ChaosDirector({ seed: "risk" });
  cd.ingest(paid("!немезида"), 0.1);
  cd.ingest(paid("!угроза"), 0.1);
  const risky = (t) => (t < 60 ? 0.9 : 0.1);
  const actions = run(cd, { to: 120, risk: risky });
  const nem = actions.find((a) => a.effect === "nemesis");
  const men = actions.find((a) => a.effect === "menace_surge");
  assert.ok(nem.t >= 60 + LIMITER.calmSec + CATALOG.nemesis.telegraph - 0.3, `немезида в ${nem.t}`);
  assert.ok(men, "всплеск угрозы тоже ждёт ворот класса 1 (0.85)");
  assert.ok(men.t >= 60);
  const deferred = cd.drainEvents().filter((e) => e.t === "chaos" && e.status === "deferred");
  assert.ok(deferred.some((e) => e.reason === "risk"));
});

test("Удержание: риск подскочил за время предупреждения — опасное ждёт, пока бот выкрутится", () => {
  const cd = new ChaosDirector({ seed: "hold" });
  cd.ingest(paid("!приманка"), 0.1);
  // старт в t = 3 (выдержка calmSec), предупреждение 5 с; риск подскочил в t = 5
  const risk = (t) => (t > 5 && t < 30 ? 0.95 : 0);
  const actions = run(cd, { to: 60, risk });
  assert.equal(actions.length, 1);
  assert.ok(actions[0].t >= 30, `приманка после спада риска: ${actions[0].t}`);
  assert.equal(cd.stats.holds, 1);
  assert.ok(cd.log.some((x) => x.kind === "hold"));
});

test("Копилка: мелкие донаты складываются, аргументы — от крупнейшего; по таймауту — лучшее доступное или дань", () => {
  const cd = new ChaosDirector({ seed: "pool" });
  cd.ingest(paid("!немезида хитрость Шнырь", 200, "a"), 1);
  cd.ingest(paid("!немезида садизм Кусь", 150, "b"), 2);
  assert.equal(cd.audit().byState.pooled, 2);
  cd.ingest(paid("!немезида", 160, "c"), 3);
  const acts = run(cd, { from: 3, to: 30 });
  assert.equal(acts.length, 1);
  assert.equal(acts[0].effect, "nemesis");
  assert.equal(acts[0].args.name, "Шнырь");
  assert.equal(acts[0].args.trait, "cunning");
  assert.deepEqual(acts[0].donors, ["a", "b", "c"]);
  assert.equal(cd.audit().byState.executed, 3);
  // таймаут копилки: 300 ₽ на немезиду → лучшее по цене ≤ 300 (мутация босса)
  const c2 = new ChaosDirector({ seed: "pool2" });
  c2.ingest(paid("!немезида", 300, "a"), 1);
  const a2 = run(c2, { to: CHAOS.poolMaxSec + 30 });
  assert.equal(a2.length, 1);
  assert.equal(a2[0].effect, "boss_mutation");
  assert.equal(c2.stats.downgraded, 1);
  // меньше самой дешёвой цены — дань
  const c3 = new ChaosDirector({ seed: "pool3" });
  c3.ingest(paid("!немезида", 20, "a"), 1);
  run(c3, { to: CHAOS.poolMaxSec + 5 });
  assert.equal(c3.audit().byState.tribute, 1);
  assert.equal(c3.audit().lost, 0);
});

test("Текст на проверке (textWait): заказ со свободным текстом ждёт resolveText; вышел — с именем, снят — без; копилка и maxWaitSec", async () => {
  const { hasFreeText, parseCommand } = await import("../src/commands.js");
  assert.equal(hasFreeText(parseCommand("!немезида Гриша")), true);
  assert.equal(hasFreeText(parseCommand("!насмешка эй")), true);
  assert.equal(hasFreeText(parseCommand("!немезида хитрость")), false, "черта — слово из словаря, не свободный текст");
  assert.equal(hasFreeText(parseCommand("!угроза")), false);
  assert.equal(hasFreeText(null), false);

  // хост отдал команду без свободного текста и пометил донат: заказ ждёт, команды без текста идут
  const cd = new ChaosDirector({ seed: "text-wait" });
  const n = paid("!немезида хитрость", 1000, "a");
  cd.ingest({ ...n, textWait: true }, 1);
  cd.ingest(paid("!угроза", 1000, "b"), 1);
  const first = run(cd, { from: 1, to: 60 });
  assert.deepEqual(
    first.map((a) => a.effect),
    ["menace_surge"],
    "немезида ждёт текста, угроза — нет",
  );
  const deferred = cd.drainEvents().filter((e) => e.t === "chaos" && e.status === "deferred" && e.reason === "text_review");
  assert.equal(deferred.length, 1, "ожидание видно на доске один раз");
  assert.equal(cd.stats.downgraded, 0);
  assert.equal(cd.resolveText(`${n.source}:${n.id}`, { name: "Гриша", trait: "sadism" }, 60), true);
  assert.equal(cd.resolveText(`${n.source}:${n.id}`, { name: "ещё раз" }, 60), false, "второй раз — не ждал");
  const second = run(cd, { from: 60, to: 90 });
  assert.equal(second.length, 1);
  assert.equal(second[0].args.name, "Гриша", "имя — из вышедшего текста");
  assert.equal(second[0].args.trait, "cunning", "из текста берутся только свободные поля");

  // текст не вышел — без свободного текста
  const c2 = new ChaosDirector({ seed: "text-wait-2" });
  const t2 = paid("!насмешка", 1000, "a");
  c2.ingest({ ...t2, textWait: true }, 1);
  assert.equal(run(c2, { from: 1, to: 30 }).length, 0);
  c2.resolveText(`${t2.source}:${t2.id}`, null, 30);
  const [taunt] = run(c2, { from: 30, to: 40 });
  assert.equal(taunt.effect, "taunt");
  assert.equal(taunt.args.text, null);

  // ожидание текста не считается в maxWaitSec: после 15 минут на проверке заказ не заменён
  const c3 = new ChaosDirector({ seed: "text-wait-3" });
  const t3 = paid("!немезида", 1000, "a");
  c3.ingest({ ...t3, textWait: true }, 1);
  run(c3, { from: 1, to: CHAOS.maxWaitSec + 300 });
  assert.equal(c3.stats.downgraded, 0);
  c3.resolveText(`${t3.source}:${t3.id}`, { name: "Кусь" }, CHAOS.maxWaitSec + 300);
  const [late] = run(c3, { from: CHAOS.maxWaitSec + 300, to: CHAOS.maxWaitSec + 330 });
  assert.equal(late.effect, "nemesis", "после проверки — то, что заказано, а не замена");
  assert.equal(late.args.name, "Кусь");

  // копилка: имя от крупнейшего взноса, его текст ещё на проверке — заказ из копилки ждёт
  const c4 = new ChaosDirector({ seed: "text-wait-4" });
  const big = paid("!немезида", 200, "a");
  c4.ingest({ ...big, textWait: true }, 1);
  c4.ingest(paid("!немезида Кусь", 150, "b"), 2);
  c4.ingest(paid("!немезида", 160, "c"), 3);
  assert.equal(run(c4, { from: 3, to: 40 }).length, 0, "копилка собрана, но текст крупнейшего на проверке");
  c4.resolveText(`${big.source}:${big.id}`, { name: "Шнырь" }, 40);
  const [pooled] = run(c4, { from: 40, to: 70 });
  assert.equal(pooled.args.name, "Шнырь");
  assert.deepEqual(pooled.donors, ["a", "b", "c"]);
  assert.equal(c4.audit().lost, 0);

  // взнос ещё в копилке, когда текст решён: аргументы взноса обновлены до срабатывания
  const c5 = new ChaosDirector({ seed: "text-wait-5" });
  const solo = paid("!немезида", 300, "a");
  c5.ingest({ ...solo, textWait: true }, 1);
  c5.resolveText(`${solo.source}:${solo.id}`, { name: "Хрум" }, 2);
  c5.ingest(paid("!немезида", 250, "b"), 3);
  const [fromPool] = run(c5, { from: 3, to: 40 });
  assert.equal(fromPool.args.name, "Хрум");
});

test("Донат без команды: выбор режиссёра по сумме и риску; мелочь — дань", () => {
  const cd = new ChaosDirector({ seed: "free" });
  cd.update(0.25, { risk: 0 });
  cd.update(5, { risk: 0 });
  cd.ingest(paid("держись!", 600), 5);
  cd.ingest(paid("спасибо за стрим", 30), 5);
  const ev = cd.drainEvents().filter((e) => e.t === "donation");
  assert.equal(ev[0].effect, "nemesis");
  assert.equal(ev[0].chosenBy, "director");
  assert.equal(ev[1].status, "tribute");
  // бот в опасности: режиссёр выбирает безопасное
  const c2 = new ChaosDirector({ seed: "free2" });
  c2.update(0.25, { risk: 0.9 });
  c2.update(5, { risk: 0.9 });
  c2.ingest(paid("держись!", 600), 5);
  assert.equal(c2.drainEvents().find((e) => e.t === "donation").effect, "taunt");
  const c3 = new ChaosDirector({ seed: "free3", freeform: "tribute" });
  c3.ingest(paid("держись!", 600), 1);
  assert.equal(c3.audit().byState.tribute, 1);
});

test("Голосование «выбери пытку»: варианты, голоса чата и платные, победитель исполняется на деньги заказа", () => {
  const cd = new ChaosDirector({ seed: "vote" });
  cd.ingest(paid("!голосование", 500, "starter"), 0.5);
  cd.update(1, { risk: 0 });
  const started = cd.drainEvents().find((e) => e.t === "vote" && e.status === "started");
  assert.equal(started.options.length, 3);
  const dangers = started.options.map((o) => CATALOG[o.effect].danger).sort();
  assert.deepEqual(dangers, [1, 2, 3], "по одному варианту каждого класса");
  for (let i = 0; i < 10; i++) cd.ingest(chat("!2", `v${i}`), 2);
  for (let i = 0; i < 6; i++) cd.ingest(chat("!3", `w${i}`), 3);
  cd.ingest(paid("!3", 500, "кит"), 4); // 1 + 5 = 6 голосов
  assert.equal(cd.audit().byState.voted, 1);
  const actions = run(cd, { from: 1, to: 120 });
  const ended = cd.drainEvents().find((e) => e.t === "vote" && e.status === "ended");
  assert.equal(ended.winner, 3);
  assert.deepEqual(ended.tally, [0, 10, 12]);
  assert.equal(actions.length, 1);
  assert.equal(actions[0].effect, started.options[2].effect);
  assert.deepEqual(actions[0].donors, ["starter"]);
  assert.equal(cd.audit().lost, 0);
  assert.equal(cd.audit().inFlight, 0);
});

test("Отказ хоста: повторы, затем мягкая замена; насмешка без мобов остаётся на оверлее", () => {
  const cd = new ChaosDirector({ seed: "fail" });
  cd.ingest(paid("!немезида"), 0.1);
  cd.ingest(paid("!насмешка черепаха", 100, "t"), 0.1);
  const actions = run(cd, { to: 200, fail: (a) => (a.effect === "nemesis" || a.effect === "taunt" ? "no_spawn_point" : null) });
  const nem = actions.filter((a) => a.effect === "nemesis");
  assert.equal(nem.length, 1 + CHAOS.maxRetries);
  assert.ok(nem[1].t - nem[0].t >= CHAOS.retryAfterSec);
  assert.ok(actions.some((a) => a.effect === "menace_surge"), "немезида заменена всплеском угрозы");
  assert.equal(cd.stats.overlayOnly, 1);
  const a = cd.audit();
  assert.equal(a.lost, 0);
  assert.equal(a.inFlight, 0);
  assert.equal(a.byState.executed, 2);
});

test("Ожидание дольше maxWaitSec: опасный заказ заменяется мягким, а не висит вечно", () => {
  const cd = new ChaosDirector({ seed: "wait", params: { maxWaitSec: 30 } });
  cd.ingest(paid("!приманка"), 0.1);
  const actions = run(cd, { to: 60, risk: () => 0.99 });
  assert.equal(actions.length, 0, "при риске 0.99 даже паника ждёт");
  assert.equal(cd.stats.downgraded, 1);
  const later = run(cd, { from: 60, to: 80, risk: () => 0.2 });
  assert.deepEqual(later.map((a) => a.effect), ["menace_surge"]);
});

test("Справедливость: кит с десятью заказами не задерживает заказ другого зрителя до конца очереди", () => {
  const cd = new ChaosDirector({ seed: "fair" });
  for (let i = 0; i < 10; i++) cd.ingest(paid("!проклятие", 1000, "кит"), 0.1 + i * 0.01);
  cd.ingest(paid("!проклятие", 1000, "малыш"), 1);
  const actions = run(cd, { to: 2000 });
  const order = actions.map((a) => a.donor);
  assert.ok(order.indexOf("малыш") <= 2, `малыш на месте ${order.indexOf("малыш")}`);
});

test("Равные заказы одного тика идут в порядке оплаты: десятый не раньше второго", () => {
  const cd = new ChaosDirector({ seed: "order" });
  const donors = Array.from({ length: 12 }, (_, i) => `зритель ${i + 1}`);
  for (const d of donors) cd.ingest(paid("!насмешка привет", 200, d), 1);
  assert.deepEqual(run(cd, { from: 1, to: 600 }).map((a) => a.donor), donors);
});

test("Детерминизм: тот же сид и поток — те же действия и события; другой сид — другие решения", () => {
  const go = (seed) => {
    const cd = new ChaosDirector({ seed, botName: "Бот" });
    const sim = new StreamSimulator({ seed: "same-stream", donationsPerMin: 6 });
    const bus = new ViewerBus();
    const acts = [];
    const events = [];
    for (let t = 0.25; t <= 1200; t += 0.25) {
      for (const e of sim.advance(250)) bus.push(e);
      for (const e of bus.drain()) cd.ingest(e, t);
      for (const a of cd.update(t, { risk: (Math.sin(t / 30) + 1) / 2 })) {
        acts.push(a);
        cd.ack(a.id, { ok: true, target: "x" });
      }
      sim.voting = cd.vote ? cd.vote.options.length : 0;
      events.push(...cd.drainEvents());
    }
    return { acts, events, audit: cd.audit() };
  };
  const a = go("s1");
  const b = go("s1");
  assert.equal(JSON.stringify(a), JSON.stringify(b));
  const c = go("s2");
  assert.notEqual(JSON.stringify(a.acts.map((x) => x.args)), JSON.stringify(c.acts.map((x) => x.args)));
  assert.equal(a.audit.lost, 0);
  assert.ok(a.acts.length > 20);
});

test("Прогноз риска хоста: ворота и удержание видят опасность, которая наступит после воздействия", () => {
  const l = new ChaosLimiter();
  l.observe(0, 0);
  l.observe(5, 0);
  assert.equal(l.check("warden_lure", 5, { projected: 0.2 }).ok, true);
  assert.equal(l.check("warden_lure", 5, { projected: 0.9 }).reason, "projected");
  assert.equal(l.check("warden_lure", 5, { projected: null }).ok, true, "нет прогноза — только текущий риск");
  assert.equal(l.check("taunt", 5, { projected: 1 }).ok, true, "у класса 0 ворот нет");
  assert.equal(l.hold("warden_lure", 0.85), true);
  assert.equal(l.hold("warden_lure", 0.5), false);
  assert.equal(l.hold("warden_lure"), false);
  assert.equal(l.hold("menace_surge", 0.99), false, "класс 1 не удерживается");

  // приманка ждёт, пока прогноз высок (Варден придёт слишком близко), и уходит, когда он ниже ворот
  const cd = new ChaosDirector({ seed: "proj" });
  cd.ingest(paid("!приманка"), 0.1);
  const acts = [];
  for (let t = 0.25; t <= 40; t += 0.25) {
    for (const a of cd.update(t, { risk: 0, projected: { warden_lure: t < 15 ? 0.9 : 0.1 } })) {
      acts.push({ ...a, t });
      cd.ack(a.id, { ok: true });
    }
  }
  assert.deepEqual(acts.map((a) => a.effect), ["warden_lure"]);
  assert.ok(acts[0].t >= 15 + CATALOG.warden_lure.telegraph, `сработала в ${acts[0].t}`);
  assert.ok(cd.stats.deferred.projected >= 1);

  // прогноз подскочил за время предупреждения → удержание до спада
  const cd2 = new ChaosDirector({ seed: "proj2" });
  cd2.ingest(paid("!приманка"), 0.1);
  let fired = null;
  for (let t = 0.25; t <= 40; t += 0.25) {
    for (const a of cd2.update(t, { risk: 0, projected: { warden_lure: t >= 4 && t < 20 ? 0.95 : 0.1 } })) {
      fired = t;
      cd2.ack(a.id, { ok: true });
    }
  }
  assert.equal(cd2.stats.holds, 1);
  assert.equal(fired, 20);
});

test("Замена ждёт не дольше substituteWaitSec, потом — насмешка: задержка доната ограничена", () => {
  assert.equal(CHAOS.substituteWaitSec, 60);
  const cd = new ChaosDirector({ seed: "sub", params: { maxWaitSec: 30, substituteWaitSec: 10 } });
  cd.ingest(paid("!приманка"), 0.1);
  // риск 0.9: закрыты и приманка (класс 3), и её замена — всплеск угрозы (класс 1, ворота 0.85)
  const actions = run(cd, { to: 60, risk: () => 0.9 });
  assert.deepEqual(actions.map((a) => a.effect), ["taunt"]);
  assert.ok(actions[0].t >= 40.1 && actions[0].t <= 41, `насмешка в ${actions[0].t}`);
  assert.equal(cd.stats.downgraded, 2);
  const a = cd.audit();
  assert.equal(a.lost, 0);
  assert.equal(a.inFlight, 0);
  assert.ok(cd.latencies[0] <= 30 + 10 + 1, `задержка ${cd.latencies[0]}`);
});

test("Отмена: cancel и cancelAll — копилка, ожидание и исполнение; донаты не теряются, жетоны вернулись", () => {
  const cd = new ChaosDirector({ seed: "cancel" });
  cd.ingest(paid("!немезида Гриша", 600, "А"), 0); // заказ
  cd.ingest(paid("!проклятие еда", 100, "Б"), 0); // копилка (цена 250)
  cd.ingest(paid("!мутация берсерк", 400, "В"), 0); // заказ: ждёт паузу между опасными
  const actions = [];
  for (let t = 0.25; t <= 12 && !actions.length; t += 0.25) actions.push(...cd.update(t));
  const nemesis = actions.find((a) => a.effect === "nemesis");
  assert.ok(nemesis, "немезида после предупреждения ушла хосту");
  assert.equal(cd.snapshot().queue.find((q) => q.effect === "boss_mutation").status, "deferred");
  cd.drainEvents();
  const tokens = cd.limiter.tokens;
  // хост отказал окончательно — отмена одного заказа
  assert.equal(cd.cancel(nemesis.id, "donations_off"), true);
  assert.ok(cd.limiter.tokens > tokens, "жетоны опасности возвращены");
  assert.equal(cd.cancel(nemesis.id, "donations_off"), false, "второй раз — нечего отменять");
  assert.equal(cd.ack(nemesis.id, { ok: true }), false, "ack отменённого ничего не меняет");
  // переход в CLEAN RUN — всё остальное
  assert.equal(cd.cancelAll(cd.t + 0.5, "clean_mode"), 1, "в очереди оставалась мутация");
  const ev = cd.drainEvents();
  const cancelled = ev.filter((e) => e.t === "chaos" && e.status === "cancelled");
  assert.deepEqual(cancelled.map((e) => [e.effect, e.reason]), [["nemesis", "donations_off"], ["boss_mutation", "clean_mode"]]);
  assert.ok(ev.some((e) => e.t === "pool" && e.status === "cancelled" && e.effect === "inventory_curse"));
  const audit = cd.audit();
  assert.equal(audit.lost, 0);
  assert.equal(audit.inFlight, 0);
  assert.deepEqual(audit.byState, { cancelled: 3 });
  assert.equal(cd.stats.cancelled, 3);
  assert.deepEqual(cd.snapshot().queue, []);
  assert.deepEqual(cd.snapshot().pools, {});
  assert.ok(cd.log.some((l) => l.kind === "cancel" && l.reason === "clean_mode"));
});

test("Сверка находит потерю: заказ исчез, а его донат не закрыт", () => {
  const cd = new ChaosDirector({ seed: "audit" });
  cd.ingest(paid("!немезида Гриша", 600, "А"), 0);
  cd.ingest(paid("!проклятие еда", 100, "Б"), 0);
  assert.deepEqual([cd.audit().inFlight, cd.audit().lost], [2, 0]);
  cd.orders.delete(cd.queue[0]);
  assert.deepEqual([cd.audit().inFlight, cd.audit().lost], [1, 1]);
  cd.pools = {};
  assert.deepEqual([cd.audit().inFlight, cd.audit().lost], [0, 2]);
});

test("Отмена: голосование и заказы в ожидании; cancelAll на пустом режиссёре", () => {
  const cd = new ChaosDirector({ seed: "cancel-vote" });
  assert.equal(cd.cancelAll(0, "clean_mode"), 0);
  cd.ingest(paid("!голосование", 500, "А"), 0);
  for (let t = 0.25; t <= 1; t += 0.25) cd.update(t);
  assert.ok(cd.vote, "голосование идёт");
  cd.cancelAll(1.5, "clean_mode");
  assert.equal(cd.vote, null);
  assert.equal(cd.audit().byState.cancelled, 1);
  assert.equal(cd.audit().lost, 0);
});
