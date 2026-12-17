import { test } from "node:test";
import assert from "node:assert/strict";
import { BridgeFeed, LIVE_KINDS } from "../src/bridge-feed.js";
import { ChaosBoard } from "../src/boards.js";
import { CURSE_TITLES } from "../../chaos-director/src/catalog.js";

const msg = (t, d, tick = 100) => ({ v: 1, t, seq: 1, tick, ts: 0, d });

test("режим: welcome.mode и mode.state → событие mode; чужие значения не проходят", () => {
  const f = new BridgeFeed();
  assert.deepEqual(f.apply(msg("welcome", { sessionId: "s", mode: "clean" })), [
    { t: "mode", mode: "clean" },
    { t: "labels", labels: { ai: false } },
  ]);
  assert.deepEqual(f.apply(msg("mode.state", { mode: "show", label: "SHOW MODE", since: 1, source: "control" })), [{ t: "mode", mode: "show" }]);
  assert.deepEqual(f.apply(msg("mode.state", { mode: "party" })), []);
  assert.equal(f.mode, "show");
});

test("HUD: bot.status как у плагина (здоровье, еда, инвентарь, проклятия) и угроза Директора", () => {
  const f = new BridgeFeed();
  const [hud] = f.apply(
    msg("bot.status", { username: "Streamer", entityId: 7, health: 13.5, maxHealth: 20, food: 9, armor: 4, inventory: [{ name: "bread", count: 5 }, { name: "cobblestone", count: 64 }], curses: ["rotten_food"] }),
  );
  assert.equal(hud.t, "hud");
  assert.equal(hud.hud.hp, 13.5);
  assert.equal(hud.hud.food, 9);
  assert.equal(hud.hud.armor, 4);
  assert.match(hud.hud.items, /^bread ×5 • cobblestone ×64 • /);
  assert.equal(f.streamerId, 7);
  const [h2] = f.apply(msg("director.state", { menace: 0.62, phase: "pressure", risk: 0.3 }));
  assert.equal(h2.hud.menace, 0.62);
  assert.equal(h2.hud.phase, "давление");
  assert.equal(h2.hud.hp, 13.5, "угроза не стирает здоровье");
  const [threat] = f.apply(msg("warden.state", { present: true, id: 55, anger: 80, angerLevel: "angry", pose: "roar", dist: 9.4, hunting: true }));
  assert.deepEqual(threat, { t: "threat", threat: { risk: 0.3, warden: { pose: "roar", activity: "angry", anger: 80, dist: 9.4, hunting: true } } });
  assert.deepEqual(f.apply(msg("warden.state", { present: false })), [{ t: "threat", threat: { risk: 0.3, warden: null } }]);
});

test("хаос: executed и failed закрывают строку доски, ended и повторы не дают второй", () => {
  const f = new BridgeFeed();
  const board = new ChaosBoard();
  const feed = (m) => {
    for (const ev of f.apply(m)) if (ev.t === "chaos") board.apply(ev.order, 0);
  };
  feed(msg("chaos.event", { id: "r1", source: "app", effect: "nemesis", amount: 300, viewer: "Donor_1", status: "executed", reason: null, target: "Donor_1", kind: "vindicator" }));
  feed(msg("chaos.event", { id: "r2", source: "donation", effect: "menace_surge", amount: null, viewer: null, status: "failed", reason: "no_spot", target: null }));
  feed(msg("chaos.event", { id: "r3", source: "app", effect: "inventory_curse", viewer: "V", status: "executed", reason: null, target: "rotten_food", variant: "rotten_food" }));
  feed(msg("chaos.event", { id: "r3", source: "app", effect: "inventory_curse", viewer: "V", status: "executed", reason: null, target: "rotten_food", variant: "rotten_food" }));
  feed(msg("chaos.event", { id: "e9", source: "server", effect: "inventory_curse", variant: "rotten_food", viewer: null, status: "ended", reason: "clean_mode" }));
  assert.equal(board.active.size, 0, "на доске ничего не висит");
  assert.equal(board.finished, 3);
  assert.equal(board.lost, 0);
  const [cur, failed] = board.recent;
  assert.equal(cur.title, "Проклятие инвентаря");
  assert.equal(cur.text, CURSE_TITLES.rotten_food);
  assert.equal(failed.title, "Всплеск угрозы");
  assert.equal(failed.text, "не вышло: no_spot");
});

test("насмешка: executed с текстом — строка доски и событие taunt голосом моба", () => {
  const f = new BridgeFeed();
  const evs = f.apply(msg("chaos.event", { id: "t1", source: "app", effect: "taunt", viewer: "Zr", status: "executed", reason: null, target: "zombie", text: "Ты не пройдёшь!" }));
  assert.deepEqual(
    evs.map((e) => e.t),
    ["chaos", "taunt"],
  );
  assert.deepEqual(evs[1].taunt, { name: "zombie", text: "Ты не пройдёшь!", donor: "Zr" });
  assert.equal(evs[0].order.text, "Ты не пройдёшь!");
});

test("донаты: каждый ровно раз, даже при повторной доставке после resume", () => {
  const f = new BridgeFeed();
  const d = { id: "da:1", viewer: "Ann", amount: 150, currency: "RUB", message: "удачи", effect: "taunt", status: "queued" };
  const [ev] = f.apply(msg("donation.event", d));
  assert.deepEqual(ev, { t: "donation", donation: { id: "da:1", viewer: "Ann", amount: 150, currency: "RUB", title: "Насмешка", message: "удачи", pending: false } });
  assert.deepEqual(f.apply(msg("donation.event", { ...d, status: "executed" })), []);
  assert.equal(f.counts.donation, 1);
});

test("личность: persona.update → карточка", () => {
  const f = new BridgeFeed();
  const [ev] = f.apply(msg("persona.update", { entityId: 12, name: "Грызля", type: "zombie", traits: ["злопамятный"], likes: ["тьма"], hates: ["факелы"], emotion: "ярость", thought: "найду его" }));
  assert.equal(ev.t, "card");
  assert.deepEqual(ev.card, { entityId: 12, name: "Грызля", type: "zombie", badge: "", emotion: "ярость", loves: "тьма", hates: "факелы", thought: "найду его" });
  assert.deepEqual(f.apply(msg("persona.update", { entityId: 12 })), [], "без имени карточки нет");
});

test("радар: стример — id 0 и тип player, виды по LIVE_KINDS, неизвестные — other", () => {
  const f = new BridgeFeed();
  f.apply(msg("bot.status", { entityId: 7, health: 20, food: 20 }));
  const world = [
    { id: 7, type: "player", x: 10, y: 64, z: -5, yaw: 90, hp: 20, maxHp: 20, flags: 0 },
    { id: 0, type: "zombie", x: 12, y: 64, z: -5, yaw: 0, hp: 20, maxHp: 20, flags: 2 },
    { id: 31, type: "warden", x: 30, y: 64, z: 2, yaw: 180, hp: 500, maxHp: 500, flags: 8 },
    { id: 32, type: "axolotl", x: 1, y: 60, z: 1, yaw: 0, hp: 14, maxHp: 14, flags: 0 },
  ];
  const out = f.entities(world);
  assert.deepEqual(
    out.map((e) => [e.id, LIVE_KINDS[e.type], e.flags]),
    [
      [0, "player", 0],
      [0x7fffff, "zombie", 2],
      [31, "warden", 8],
      [32, "other", 0],
    ],
  );
  const again = f.entities(world.slice(0, 2), out);
  assert.equal(again, out, "массив переиспользуется");
  assert.equal(again.length, 2);
});

test("очередь донатов: путь заказа queued → telegraph → executed одной строкой; cancelled закрывает строку", () => {
  const f = new BridgeFeed();
  const board = new ChaosBoard();
  const feed = (m) => {
    for (const ev of f.apply(m)) if (ev.t === "chaos") board.apply(ev.order, 0);
  };
  const base = { source: "donation", effect: "nemesis", viewer: "Вася", donors: 1, amount: 600, title: "Немезида", danger: 3 };
  feed(msg("chaos.event", { ...base, id: "dab12-o1", status: "queued" }));
  feed(msg("chaos.event", { ...base, id: "dab12-o1", status: "telegraph", inSec: 6, text: "Вася призывает немезиду «Гриша»…" }));
  assert.equal(board.active.size, 1, "заказ на доске, пока не исполнен");
  feed(msg("chaos.event", { ...base, id: "dab12-o1", status: "executed", target: "Гриша", kind: "zombie" }));
  assert.equal(board.active.size, 0);
  feed(msg("chaos.event", { ...base, id: "dab12-o2", effect: "inventory_curse", status: "queued" }));
  feed(msg("chaos.event", { ...base, id: "dab12-o2", effect: "inventory_curse", status: "cancelled", reason: "clean_mode" }));
  feed(msg("chaos.event", { ...base, id: "dab12-o2", effect: "inventory_curse", status: "telegraph" }));
  assert.equal(board.active.size, 0, "отменённый заказ не возвращается на доску");
  assert.equal(board.finished, 2);
  assert.equal(board.recent[0].text, "отменено: CLEAN RUN");
});

test("донаты: только оверлей (CLEAN RUN) — карточка с подписью сервиса", () => {
  const f = new BridgeFeed();
  const [ev] = f.apply(msg("donation.event", { id: "webhook:w1", viewer: "Оля", amount: 100, currency: "RUB", value: 100, title: "поддержка стрима · CLEAN RUN", effect: null, message: "", status: "overlay_only", reason: "clean_mode" }));
  assert.deepEqual(ev.donation, { id: "webhook:w1", viewer: "Оля", amount: 100, currency: "RUB", title: "поддержка стрима · CLEAN RUN", message: "", pending: false });
});

test("текст доната после модерации: donation.text → donation_text ровно раз; карточка доната знает, что текст на проверке", () => {
  const f = new BridgeFeed();
  const [card] = f.apply(msg("donation.event", { id: "webhook:w2", viewer: "Оля", amount: 300, currency: "RUB", title: "Насмешка", effect: "taunt", message: "", textState: "pending", status: "queued" }));
  assert.equal(card.donation.pending, true);
  assert.equal(card.donation.message, "");
  const text = { id: "webhook:w2", viewer: "Оля", amount: 300, currency: "RUB", message: "удачи в забеге, не умирай", tts: "удачи в забеге не умирай", by: "auto" };
  assert.deepEqual(f.apply(msg("donation.text", text)), [{ t: "donation_text", text: { id: "text:webhook:w2", of: "webhook:w2", viewer: "Оля", amount: 300, currency: "RUB", message: "удачи в забеге, не умирай", by: "auto" } }]);
  assert.deepEqual(f.apply(msg("donation.text", text)), [], "повторная доставка после resume — без второй карточки");
  assert.deepEqual(f.apply(msg("donation.text", { ...text, id: "webhook:w3", message: "   " })), [], "пустой текст не показывается");
  assert.deepEqual(f.apply(msg("donation.text", { ...text, id: "webhook:w4", message: "x".repeat(500), by: "moderator:mod-1" }))[0].text.message.length, 200, "длина ограничена");
  assert.equal(f.apply(msg("donation.text", { ...text, id: "webhook:w5", by: "moderator" }))[0].text.by, "moderator");
  assert.equal(f.counts.text, 3);
  assert.equal(f.counts.donation, 1, "текст — не донат: сверка донатов оверлея его не считает");
});

test("пометки площадки: welcome.labels → labels; Kick — значок «ИИ», без поля — без пометок", () => {
  const f = new BridgeFeed();
  assert.deepEqual(f.apply(msg("welcome", { sessionId: "s", mode: "show", labels: { ai: true } })).at(-1), { t: "labels", labels: { ai: true } });
  assert.deepEqual(f.labels, { ai: true });
  assert.deepEqual(f.apply(msg("welcome", { sessionId: "s2", mode: "show" })).at(-1), { t: "labels", labels: { ai: false } }, "новый welcome без пометок их снимает");
  assert.deepEqual(f.apply(msg("welcome", { sessionId: "s3", labels: { ai: "yes" } })), [{ t: "labels", labels: { ai: false } }], "только true");
});
