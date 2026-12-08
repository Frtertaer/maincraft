import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { SandboxFeed, SANDBOX_KINDS, FLAGS, WARDEN_ID, donationTitle } from "../src/sandbox-feed.js";
import { ChaosBoard, VoteBoard } from "../src/boards.js";
import { DonationQueue } from "../src/widgets.js";

const OPTS = { seed: "t-feed", minutes: 6, drainMinutes: 10, stream: { donationsPerMin: 20, raidEveryMin: 4 } };

/** Прогнать ленту до конца стрима: события по тикам и факты о сущностях радара. */
function runFeed(opts) {
  const feed = new SandboxFeed(opts);
  const ticks = [];
  const facts = { chaosFlag: 0, nemesisFlag: 0, warden: 0, wardenHunting: 0, botFirst: true, kindsOk: true, sceneTicks: [], deathTicks: [] };
  const ents = [];
  for (let ev = feed.step(); ev; ev = feed.step()) {
    ticks.push(ev);
    for (const e of ev) {
      if (e.t === "scene") facts.sceneTicks.push(feed.tick);
      if (e.t === "death") facts.deathTicks.push(feed.tick);
    }
    if (feed.tick % 10 || !feed.cs.world) continue;
    const list = feed.entities(ents);
    if (!list.length) continue;
    if (list[0].id !== 0 || list[0].type !== -1) facts.botFirst = false;
    for (const x of list.slice(1)) {
      if (x.id >= WARDEN_ID) {
        facts.warden++;
        if (SANDBOX_KINDS[x.type] !== "warden") facts.kindsOk = false;
        if (x.flags & FLAGS.hunting) facts.wardenHunting++;
        continue;
      }
      const mob = feed.cs.world.byId.get(x.id);
      if (!mob || SANDBOX_KINDS[x.type] !== mob.kind) facts.kindsOk = false;
      if (x.flags & FLAGS.chaos) {
        facts.chaosFlag++;
        if (!feed.cs.host.chaosMobs.has(x.id)) facts.kindsOk = false;
      }
      if (x.flags & FLAGS.nemesis) facts.nemesisFlag++;
    }
  }
  return { feed, ticks, facts };
}

const A = runFeed(OPTS);

test("Лента песочницы: каждый платный донат — одно событие, заказы и голоса доходят до доски без потерь", () => {
  const { feed, ticks } = A;
  const cd = feed.cs.cd;
  const all = ticks.flat();
  const donations = all.filter((e) => e.t === "donation");
  assert.ok(cd.stats.paid > 100, `платных событий ${cd.stats.paid}`);
  assert.equal(donations.length, cd.stats.paid);
  assert.equal(new Set(donations.map((e) => e.donation.id)).size, donations.length);
  assert.ok(donations.every((e) => typeof e.donation.title === "string" && e.donation.title.length > 0));
  // оверлей: доска хаоса, голосование и очередь донатов на тех же событиях, время показа = время песочницы
  const board = new ChaosBoard();
  const votes = new VoteBoard();
  const queue = new DonationQueue();
  ticks.forEach((ev, i) => {
    const now = i * 50;
    for (const e of ev) {
      if (e.t === "chaos") board.apply(e.order, now);
      else if (e.t === "vote") votes.apply(e.vote, now);
      else if (e.t === "pool") board.applyPool(e.pool);
      else if (e.t === "pools") board.syncPools(e.pools);
      else if (e.t === "donation") queue.push(e.donation);
    }
    queue.update(now);
    board.update(now);
    votes.update(now);
  });
  assert.equal(board.lost, 0);
  assert.equal(board.duplicates, 0);
  assert.equal(board.seen, cd.stats.orders, "каждый заказ режиссёра виден на доске");
  assert.equal(board.finished, cd.stats.orders, "и каждый дошёл до «done»");
  assert.equal(board.active.size, 0);
  assert.equal(board.pools.size, 0);
  assert.ok(votes.started > 0, "в стриме было голосование");
  assert.equal(votes.ended, votes.started);
  assert.equal(queue.pushed, queue.accounted + queue.pendingCount());
  assert.equal(feed.cs.result().audit.lost, 0);
});

test("Лента песочницы: насмешки, карточки немезид, адаптации Директора, HUD и угроза только при изменении", () => {
  const { feed, ticks } = A;
  const all = ticks.flat();
  const doneTaunts = all.filter((e) => e.t === "chaos" && e.order.status === "done" && e.order.effect === "taunt");
  const taunts = all.filter((e) => e.t === "taunt");
  assert.equal(taunts.length, doneTaunts.length);
  assert.ok(taunts.length > 0 && taunts.every((e) => typeof e.taunt.text === "string" && e.taunt.donor));
  assert.ok(taunts.some((e) => e.taunt.text.length > 0), "у насмешек есть текст");
  // немезида зрителя: в тот же тик — карточка с её именем и донатером
  let nemeses = 0;
  for (const ev of ticks) {
    for (const e of ev) {
      if (e.t !== "chaos" || e.order.status !== "done" || e.order.effect !== "nemesis") continue;
      nemeses++;
      const card = ev.find((x) => x.t === "card" && x.card.name === e.order.target);
      assert.ok(card, `карточка немезиды «${e.order.target}»`);
      assert.ok(card.card.badge.includes(e.order.donor), card.card.badge);
      assert.ok(SANDBOX_KINDS.includes(card.card.type));
      assert.ok(card.card.thought.length > 0);
    }
  }
  assert.ok(nemeses > 0, "немезиды в стриме были");
  assert.ok(all.some((e) => e.t === "adapt"), "контр-адаптации Директора на ленте");
  const huds = all.filter((e) => e.t === "hud").map((e) => JSON.stringify(e.hud));
  for (let i = 1; i < huds.length; i++) assert.notEqual(huds[i], huds[i - 1], "HUD без повторов");
  const threats = all.filter((e) => e.t === "threat").map((e) => JSON.stringify(e.threat));
  for (let i = 1; i < threats.length; i++) assert.notEqual(threats[i], threats[i - 1], "угроза без повторов");
  assert.ok(all.some((e) => e.t === "threat" && e.threat.warden), "Варден на ленте угрозы");
  assert.ok(all.every((e) => e.t !== "threat" || (e.threat.risk >= 0 && e.threat.risk <= 1)));
});

test("Сущности радара: бот первым, вид по типу, немезида зрителя с флагом, Варден своим типом; сцены и смерти", () => {
  const { feed, facts, ticks } = A;
  assert.ok(facts.botFirst);
  assert.ok(facts.kindsOk);
  assert.ok(facts.chaosFlag > 0, "немезида зрителя на радаре");
  assert.ok(facts.warden > 0, "Варден на радаре");
  const r = feed.cs.result();
  assert.equal(facts.sceneTicks.length, r.scenes.length);
  assert.equal(facts.deathTicks.length, r.deaths);
  assert.equal(ticks.length, r.ticks);
  // смерть: событие death несёт счёт смертей
  const deaths = ticks.flat().filter((e) => e.t === "death");
  deaths.forEach((e, i) => assert.deepEqual([e.deaths, e.attempts], [i + 1, i + 2]));
  // между сценами радар держит последний кадр
  const f = new SandboxFeed({ ...OPTS, minutes: 1, drainMinutes: 0 });
  const kept = [];
  let last = null;
  for (let ev = f.step(); ev; ev = f.step()) {
    const list = f.entities(kept);
    if (f.cs.sceneEnded) assert.equal(list.length > 0, true, "кадр не пустеет на тике конца сцены");
    last = list.length;
  }
  assert.ok(last > 0);
});

test("Лента песочницы детерминирована по сиду; подпись доната по решению режиссёра", () => {
  const B = runFeed(OPTS);
  const h = (t) => createHash("sha256").update(JSON.stringify(t)).digest("hex");
  assert.equal(h(B.ticks), h(A.ticks));
  assert.equal(donationTitle({ status: "queued", effect: "nemesis" }), "Немезида");
  assert.equal(donationTitle({ status: "queued", effect: "taunt", chosenBy: "director" }), "Насмешка (выбор режиссёра)");
  assert.equal(donationTitle({ status: "pooled", effect: "warden_lure" }), "в копилку: Приманка для Вардена");
  assert.equal(donationTitle({ status: "voted", effect: "vote" }), "голос в голосовании");
  assert.equal(donationTitle({ status: "tribute", effect: null }), "поддержка стрима");
});

test("Подключение к идущему стриму: sync даёт сцену, следующий тик — HUD и угрозу сразу", () => {
  const f = new SandboxFeed({ ...OPTS, minutes: 3, drainMinutes: 1 });
  for (let i = 0; i < 1234; i++) f.step();
  const s = f.sync();
  assert.deepEqual(s, [{ t: "scene", scene: f.cs.scene, deep: f.cs.cur.deep }]);
  const ev = f.step();
  assert.ok(ev.some((e) => e.t === "hud"), "HUD без ожидания изменения");
  assert.ok(ev.some((e) => e.t === "threat"), "угроза без ожидания изменения");
  const prev = JSON.stringify(ev.find((x) => x.t === "hud").hud);
  assert.ok(f.step().every((e) => e.t !== "hud" || JSON.stringify(e.hud) !== prev), "дальше — только изменения");
});
