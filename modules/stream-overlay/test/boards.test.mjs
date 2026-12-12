import { test } from "node:test";
import assert from "node:assert/strict";
import { ChaosBoard, VoteBoard, reasonTitle } from "../src/boards.js";

const order = (id, status, extra = {}) => ({ id, status, effect: "nemesis", title: "Немезида", danger: 3, donor: "Кирилл", donors: 1, text: "", counterplay: "", ...extra });

test("ChaosBoard: путь заказа от очереди до срабатывания, обратный отсчёт, лента последних, ничего не теряется", () => {
  const b = new ChaosBoard({ maxRows: 3, recentMax: 2, recentMs: 5000 });
  b.apply(order("o1", "queued"), 0);
  b.apply(order("o1", "deferred", { reason: "gap" }), 100);
  assert.equal(ChaosBoard.statusText(b.active.get("o1")), "ждёт: пауза между опасными");
  b.apply(order("o1", "telegraph", { inSec: 6, text: "Кирилл призывает немезиду…" }), 1000, 2); // источник ×2: 6 с → 3 с показа
  const row = b.active.get("o1");
  assert.equal(row.telegraphMs, 3000);
  assert.equal(row.fireAt, 4000);
  assert.equal(row.text, "Кирилл призывает немезиду…");
  b.apply(order("o1", "hold"), 4000);
  assert.equal(ChaosBoard.statusText(row), "ждёт затишья");
  b.apply(order("o1", "executing"), 5000);
  b.apply(order("o1", "done", { text: "«Кирилл» вышла на охоту", counterplay: "отступить к укрытию", target: "Кирилл" }), 5000);
  assert.equal(b.active.size, 0);
  assert.equal(b.recent[0].text, "«Кирилл» вышла на охоту");
  assert.equal(b.recent[0].counterplay, "отступить к укрытию");
  // повтор события уже исполненного заказа не воскрешает строку
  b.apply(order("o1", "executing"), 5100);
  assert.equal(b.active.size, 0);
  assert.equal(b.duplicates, 1);
  assert.deepEqual([b.seen, b.finished, b.lost], [1, 1, 0]);
  // строка ленты последних уходит через recentMs, версия меняется (слой перерисуется)
  const v = b.version;
  b.update(9999);
  assert.equal(b.recent.length, 1);
  b.update(10001);
  assert.equal(b.recent.length, 0);
  assert.ok(b.version > v);
});

test("ChaosBoard: строки по срочности, лишние считаются, замена и повтор с причиной; заказ, увиденный впервые на середине пути", () => {
  const b = new ChaosBoard({ maxRows: 3 });
  b.apply(order("o7", "queued", { effect: "taunt", title: "Насмешка", danger: 0 }), 0);
  b.apply(order("o3", "deferred", { reason: "risk" }), 0);
  b.apply(order("o12", "telegraph", { inSec: 5 }), 0);
  b.apply(order("o9", "telegraph", { inSec: 2 }), 0);
  b.apply(order("o5", "downgraded", { from: "Приманка для Вардена", reason: "warden_far", effect: "menace_surge", title: "Всплеск угрозы", danger: 1 }), 0);
  const { rows, hidden } = b.rows();
  assert.deepEqual(rows.map((r) => r.id), ["o9", "o12", "o5"], "сначала ближайшее предупреждение, затем замена");
  assert.equal(hidden, 2);
  assert.equal(b.active.get("o5").from, "Приманка для Вардена");
  assert.equal(ChaosBoard.statusText(b.active.get("o5")), "замена: Варден далеко");
  b.apply(order("o3", "retry", { reason: "no_spot" }), 10);
  assert.equal(ChaosBoard.statusText(b.active.get("o3")), "повтор: нет места вне взгляда");
  // оверлей подключился посреди стрима: первое событие заказа — уже «done»
  b.apply(order("o1", "done", { text: "готово" }), 20);
  assert.equal(b.lost, 0);
  assert.equal(b.seen, 6);
  assert.equal(b.finished, 1);
  assert.equal(reasonTitle("unknown_reason"), "unknown_reason");
});

test("ChaosBoard: копилки обновляются событиями, закрываются данью и сверяются со снимком режиссёра", () => {
  const b = new ChaosBoard();
  b.applyPool({ effect: "nemesis", title: "Немезида", value: 120, price: 500, contributors: 1 });
  b.applyPool({ effect: "warden_lure", title: "Приманка для Вардена", value: 50, price: 350, contributors: 1 });
  const v = b.version;
  b.applyPool({ effect: "nemesis", title: "Немезида", value: 120, price: 500, contributors: 1 });
  assert.equal(b.version, v, "то же значение — слой не перерисовывается");
  b.applyPool({ effect: "nemesis", title: "Немезида", value: 320, price: 500, contributors: 3 });
  assert.deepEqual(b.pools.get("nemesis"), { effect: "nemesis", title: "Немезида", value: 320, price: 500, contributors: 3 });
  b.syncPools({ warden_lure: 80 }); // немезида собрана — стала заказом
  assert.equal(b.pools.has("nemesis"), false);
  assert.equal(b.pools.get("warden_lure").value, 80);
  b.applyPool({ effect: "warden_lure", value: 80, closed: true });
  assert.equal(b.pools.size, 0);
});

test("VoteBoard: варианты и вес голосов, обратный отсчёт в реальном времени показа, победитель держится holdMs", () => {
  const v = new VoteBoard({ holdMs: 3000 });
  const options = [
    { n: 1, effect: "menace_surge", title: "Всплеск угрозы" },
    { n: 2, effect: "boss_mutation", title: "Мутация босса" },
    { n: 3, effect: "nemesis", title: "Немезида" },
  ];
  v.apply({ status: "started", id: "v1", options, tally: [0, 0, 0], voters: 0, left: 40 }, 1000, 4); // ×4: 40 с → 10 с
  assert.equal(v.started, 1);
  assert.equal(v.left(1000), 1);
  assert.equal(v.left(6000), 0.5);
  v.apply({ status: "running", id: "v1", options, tally: [10, 250, 30], voters: 5, left: 20 }, 6000, 4);
  assert.deepEqual(v.cur.tally, [10, 250, 30]);
  assert.equal(v.left(6000), 0.5, "отсчёт сверяется с режиссёром");
  v.apply({ status: "ended", id: "v1", options, tally: [10, 250, 30], voters: 5, left: 0, winner: 2 }, 11000, 4);
  assert.equal(v.cur.winner, 2);
  assert.equal(v.left(11000), 0);
  v.update(13999);
  assert.ok(v.cur);
  v.update(14000);
  assert.equal(v.cur, null);
  assert.equal(v.ended, 1);
  // оверлей подключился во время голосования: «running» без «started»
  v.apply({ status: "running", id: "v2", options, tally: [1, 0, 0], voters: 1, left: 30 }, 20000);
  assert.equal(v.cur.id, "v2");
  assert.equal(v.started, 1);
});
