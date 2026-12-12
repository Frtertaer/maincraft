// Баг digTime на настоящих библиотеках агента (mineflayer 4.x digging.js, prismarine-item 1.18, prismarine-block 1.23)
// и его обход modules/warden-killer/adapter/dig-fix.js: зачарованная кирка 1.21.1 — dig() отказывает до START_DIGGING,
// с фиксом — пакеты START/STOP и время по формуле ванили (эффективность, вода, аква-сродство, не на земле).
// node_modules агента только читаются (createRequire), не меняются.
import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { fixDigTime, enchantList } from "../../modules/warden-killer/tactic/index.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const HAVE = existsSync(join(ROOT, "agent/node_modules/mineflayer/lib/plugins/digging.js"));
const SKIP = HAVE ? false : "нет agent/node_modules (cd agent && npm ci)";

function setup() {
  const req = createRequire(join(ROOT, "agent/package.json"));
  const registry = req("prismarine-registry")("1.21.1");
  const Item = req("prismarine-item")(registry);
  const Block = req("prismarine-block")(registry);
  const { Vec3 } = req("vec3");
  const inject = req("mineflayer/lib/plugins/digging.js");
  const ench = (list) => (list.length ? [{ type: "enchantments", data: { enchantments: list.map(([name, level]) => ({ id: registry.enchantmentsByName[name].id, level })), showTooltip: true } }] : []);
  const item = (name, list = []) =>
    Item.fromNotch({ itemCount: 1, itemId: registry.itemsByName[name].id, addedComponentCount: list.length ? 1 : 0, removedComponentCount: 0, components: ench(list), removeComponents: [] });
  const block = (name, pos = new Vec3(10, 5, 10)) => {
    const b = Block.fromStateId(registry.blocksByName[name].defaultState, 0);
    b.position = pos;
    return b;
  };
  const bot = new EventEmitter();
  const sent = [];
  Object.assign(bot, {
    registry,
    heldItem: null,
    inventory: { slots: new Array(46).fill(null) },
    getEquipmentDestSlot: (d) => ({ head: 5, torso: 6, legs: 7, feet: 8, hand: 36, "off-hand": 45 })[d],
    game: { gameMode: "survival" },
    entity: { position: new Vec3(10.5, 6, 10.5), eyeHeight: 1.62, onGround: true, effects: {} },
    eyeBlock: "air",
    blockAt: () => ({ name: bot.eyeBlock }),
    swingArm: () => {},
    _updateBlockState: () => {},
    _client: { write: (name, data) => sent.push({ name, status: data.status }) },
  });
  inject(bot, {});
  return { registry, item, block, bot, sent };
}

test("digTime Mineflayer на 1.21.1: зачарованная кирка — TypeError (item.enchants — сырые данные компонента); fixDigTime — время ванили", { skip: SKIP }, () => {
  const { registry, item, block, bot } = setup();
  const deepslate = block("deepslate");
  const pick5 = item("netherite_pickaxe", [["efficiency", 5]]);
  assert.ok(!Array.isArray(pick5.enchants), "баг prismarine-item: enchants не массив");
  assert.deepEqual(pick5.enchants.enchantments, [{ id: registry.enchantmentsByName.efficiency.id, level: 5 }]);
  assert.deepEqual(enchantList(pick5, registry), [{ name: "efficiency", lvl: 5 }]);

  bot.heldItem = pick5;
  assert.throws(() => bot.digTime(deepslate), TypeError, "без шлема: for…of по объекту");
  const helmet = item("netherite_helmet", [["protection", 4]]);
  bot.inventory.slots[5] = helmet;
  assert.throws(() => bot.digTime(deepslate), /concat/, "со шлемом: .concat у объекта");

  const restore = fixDigTime(bot);
  // незачарованная netherite: скорость 9, сланец твёрдость 3 → 9/3/30 = 0.1 за тик → 10 тиков
  // эффективность V: 9 + 5² + 1 = 35 → 35/90 за тик → 3 тика; железная (6): 15 тиков
  bot.heldItem = item("netherite_pickaxe");
  assert.equal(bot.digTime(deepslate), 500);
  bot.heldItem = pick5;
  assert.equal(bot.digTime(deepslate), 150);
  bot.heldItem = item("iron_pickaxe");
  assert.equal(bot.digTime(deepslate), 750);
  // вода на уровне глаз — ×1/5 (35/5 = 7 → 13 тиков), аква-сродство шлема снимает штраф; не на земле — ×1/5
  bot.heldItem = pick5;
  bot.eyeBlock = "water";
  assert.equal(bot.digTime(deepslate), 650);
  bot.inventory.slots[5] = item("netherite_helmet", [["aqua_affinity", 1], ["protection", 4]]);
  assert.equal(bot.digTime(deepslate), 150);
  bot.eyeBlock = "air";
  bot.entity.onGround = false;
  assert.equal(bot.digTime(deepslate), 650);
  bot.entity.onGround = true;
  // спешка II (+40%) и творческий режим
  bot.entity.effects = { [registry.effectsByName.Haste.id]: { amplifier: 1 } };
  bot.heldItem = item("netherite_pickaxe");
  assert.equal(bot.digTime(deepslate), 400); // 9·1.4/90 = 0.14 → 8 тиков
  bot.entity.effects = {};
  bot.game.gameMode = "creative";
  assert.equal(bot.digTime(deepslate), 0);
  bot.game.gameMode = "survival";
  assert.equal(bot.digTime(block("bedrock")), Infinity);
  restore();
  bot.heldItem = pick5;
  assert.throws(() => bot.digTime(deepslate), TypeError, "откат вернул digTime Mineflayer");
});

test("bot.dig() Mineflayer: без фикса отказ до START_DIGGING, с фиксом — START, STOP через 3 тика и блок сломан", { skip: SKIP }, async () => {
  const { item, block, bot, sent } = setup();
  const deepslate = block("deepslate");
  bot.heldItem = item("netherite_pickaxe", [["efficiency", 5]]);
  bot.inventory.slots[5] = item("diamond_helmet", [["protection", 2]]);
  await assert.rejects(bot.dig(deepslate, "ignore"), /concat/);
  assert.deepEqual(sent, [], "пакет START_DIGGING не ушёл");

  fixDigTime(bot);
  const t0 = performance.now();
  const done = bot.dig(deepslate, "ignore");
  assert.deepEqual(sent, [{ name: "block_dig", status: 0 }]);
  await new Promise((r) => {
    const iv = setInterval(() => {
      if (sent.length < 2) return;
      clearInterval(iv);
      r();
    }, 5);
  });
  const ms = performance.now() - t0;
  assert.deepEqual(sent[1], { name: "block_dig", status: 2 });
  assert.ok(ms >= 145 && ms < 1000, `STOP через ${ms.toFixed(0)} мс (ждали 150)`);
  bot.emit(`blockUpdate:${deepslate.position}`, deepslate, { type: 0 }); // сервер подтвердил воздух
  await done;
});
