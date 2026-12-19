import { test } from "node:test";
import assert from "node:assert/strict";
import { enchantList, fixDigTime, isDigTimeFixed, itemComponent } from "../adapter/dig-fix.js";
import { WardenAdapter, enchantLevel } from "../adapter/mineflayer.js";
import { SimBot } from "../adapter/simbot.js";
import * as tactic from "../tactic/index.js";

const REGISTRY = { enchantments: { 0: { name: "aqua_affinity" }, 8: { name: "efficiency" }, 27: { name: "protection" }, 38: { name: "unbreaking" } } };

/** Предмет как у prismarine-item 1.18 на 1.21.1: компонент enchantments, а item.enchants — его сырые данные (баг). */
function componentItem(type, name, enchantments) {
  const data = { enchantments, showTooltip: true };
  return {
    type,
    name,
    componentMap: new Map([["enchantments", { type: "enchantments", data }]]),
    get enchants() {
      return this.componentMap.get("enchantments").data;
    },
  };
}

/** Блок с тем же разбором зачарований, что prismarine-block 1.23 (for…of по списку, {name, lvl}). */
function recordingBlock() {
  const calls = [];
  return {
    calls,
    digTime(type, creative, inWater, notOnGround, enchantments = [], effects = {}) {
      calls.push({ type, creative, inWater, notOnGround, enchantments, effects });
      let eff = 0;
      for (const e of enchantments) if (typeof e.name === "string" && e.name.includes("efficiency")) eff = e.lvl;
      return eff > 0 ? 150 : 500;
    },
  };
}

/** Бот с bot.digTime как в mineflayer 4.37 digging.js (тот же порядок полей), чтобы воспроизвести отказ. */
function stubBot({ held = null, head = null, eye = "air", onGround = true, gameMode = "survival", effects = { 3: { amplifier: 1 } } } = {}) {
  const bot = {
    registry: REGISTRY,
    heldItem: held,
    inventory: { slots: [] },
    getEquipmentDestSlot: (d) => (d === "head" ? 5 : null),
    game: { gameMode },
    entity: { onGround, effects },
    _getBlockAtEyeLevel: () => ({ name: eye }),
  };
  if (head) bot.inventory.slots[5] = head;
  bot.digTime = function digTime(block) {
    let type = null;
    let enchantments = [];
    const currentlyHeldItem = bot.heldItem;
    if (currentlyHeldItem) {
      type = currentlyHeldItem.type;
      enchantments = currentlyHeldItem.enchants;
    }
    const headEquippedItem = bot.inventory.slots[bot.getEquipmentDestSlot("head")];
    if (headEquippedItem) enchantments = enchantments.concat(headEquippedItem.enchants);
    return block.digTime(type, bot.game.gameMode === "creative", ["water", "flowing_water"].includes(bot._getBlockAtEyeLevel()?.name), !bot.entity.onGround, enchantments, bot.entity.effects);
  };
  return bot;
}

test("enchantList: компонент 1.20.5+, массив [{name, lvl}], сырые данные компонента в item.enchants, сломанный геттер", () => {
  const pick = componentItem(870, "netherite_pickaxe", [{ id: 8, level: 5 }, { id: 38, level: 3 }]);
  assert.deepEqual(enchantList(pick, REGISTRY), [
    { name: "efficiency", lvl: 5 },
    { name: "unbreaking", lvl: 3 },
  ]);
  // компоненты массивом (без componentMap)
  const arr = { components: [{ type: "enchantments", data: { enchantments: [{ id: 27, level: 4 }] } }] };
  assert.equal(itemComponent(arr, "enchantments"), arr.components[0]);
  assert.deepEqual(enchantList(arr, REGISTRY), [{ name: "protection", lvl: 4 }]);
  // до 1.20.5: item.enchants уже [{name, lvl}]
  assert.deepEqual(enchantList({ enchants: [{ name: "minecraft:efficiency", lvl: 2 }] }, REGISTRY), [{ name: "minecraft:efficiency", lvl: 2 }]);
  // без componentMap, но item.enchants — сырые данные компонента
  assert.deepEqual(enchantList({ enchants: { enchantments: [{ id: 0, level: 1 }], showTooltip: true } }, REGISTRY), [{ name: "aqua_affinity", lvl: 1 }]);
  // неизвестный id — имя null; геттер бросает; пусто
  assert.deepEqual(enchantList({ enchants: { enchantments: [{ id: 99, level: 1 }] } }, REGISTRY), [{ name: null, lvl: 1 }]);
  assert.deepEqual(
    enchantList(
      {
        get enchants() {
          throw new Error("unknown format");
        },
      },
      REGISTRY,
    ),
    [],
  );
  assert.deepEqual(enchantList(null, REGISTRY), []);
  assert.deepEqual(enchantList({ enchants: undefined }, REGISTRY), []);
  // адаптер и фасад читают уровни тем же разбором
  assert.equal(enchantLevel(pick, "efficiency", REGISTRY), 5);
  assert.equal(enchantLevel({ enchants: { enchantments: [{ id: 8, level: 4 }] } }, "efficiency", REGISTRY), 4);
  assert.equal(enchantLevel(null, "efficiency", REGISTRY), 0);
  assert.equal(tactic.enchantList, enchantList);
  assert.equal(tactic.fixDigTime, fixDigTime);
  assert.equal(tactic.isDigTimeFixed, isDigTimeFixed);
});

test("fixDigTime: digTime Mineflayer падает на зачарованной кирке (со шлемом и без) — исправленный считает с [{name, lvl}]", () => {
  const pick = componentItem(870, "netherite_pickaxe", [{ id: 8, level: 5 }]);
  const helmet = componentItem(900, "netherite_helmet", [{ id: 0, level: 1 }, { id: 27, level: 4 }]);
  const block = recordingBlock();
  // баг: со шлемом — .concat у объекта, без шлема — for…of по объекту
  assert.throws(() => stubBot({ held: pick, head: helmet }).digTime(block), TypeError);
  assert.throws(() => stubBot({ held: pick }).digTime(block), TypeError);
  // незачарованная кирка + зачарованный шлем: не падает, но аква-сродство теряется (объект вместо {name, lvl})
  const plain = { type: 860, name: "iron_pickaxe", enchants: [] };
  const lossy = stubBot({ held: plain, head: helmet });
  lossy.digTime(block);
  assert.deepEqual(block.calls.at(-1).enchantments, [helmet.enchants]);

  const bot = stubBot({ held: pick, head: helmet, eye: "flowing_water", onGround: false });
  const orig = bot.digTime;
  const restore = fixDigTime(bot);
  assert.notEqual(bot.digTime, orig);
  assert.ok(isDigTimeFixed(bot));
  assert.equal(bot.digTime(block), 150, "эффективность V учтена");
  assert.deepEqual(block.calls.at(-1), {
    type: 870,
    creative: false,
    inWater: true,
    notOnGround: true,
    enchantments: [
      { name: "efficiency", lvl: 5 },
      { name: "aqua_affinity", lvl: 1 },
      { name: "protection", lvl: 4 },
    ],
    effects: { 3: { amplifier: 1 } },
  });
  // пустая рука, творческий режим, без шлема
  bot.heldItem = null;
  bot.inventory.slots[5] = undefined;
  bot.game.gameMode = "creative";
  bot.entity.onGround = true;
  bot._getBlockAtEyeLevel = () => null;
  assert.equal(bot.digTime(block), 500);
  assert.deepEqual(block.calls.at(-1), { type: null, creative: true, inWater: false, notOnGround: false, enchantments: [], effects: { 3: { amplifier: 1 } } });

  // повторно — не оборачивает второй раз, откат пустой
  const fixed = bot.digTime;
  const again = fixDigTime(bot);
  assert.equal(bot.digTime, fixed);
  again();
  assert.equal(bot.digTime, fixed);
  restore();
  assert.equal(bot.digTime, orig);
  assert.ok(!isDigTimeFixed(bot));
  restore(); // повторный откат безвреден
  assert.equal(bot.digTime, orig);

  // поверх фикса поставили своё — откат не трогает
  const bot2 = stubBot({ held: pick });
  const r2 = fixDigTime(bot2);
  const theirs = () => 42;
  bot2.digTime = theirs;
  r2();
  assert.equal(bot2.digTime, theirs);

  // digTime с прототипа: откат удаляет собственное свойство
  const proto = { digTime() {} };
  const bot3 = Object.create(proto);
  const r3 = fixDigTime(bot3);
  assert.ok(Object.hasOwn(bot3, "digTime"));
  r3();
  assert.ok(!Object.hasOwn(bot3, "digTime"));
  assert.equal(bot3.digTime, proto.digTime);

  // без digTime (не Mineflayer, SimBot) — ничего
  const plainBot = {};
  fixDigTime(plainBot)();
  assert.deepEqual(plainBot, {});
  assert.doesNotThrow(() => fixDigTime(null)());
});

test("WardenAdapter: фикс digTime на время боя (start → stop), отказы bot.dig() — в stats.digFails, отмена — нет", async () => {
  const bot = new SimBot({ seed: "dev10" });
  const mfDigTime = function digTime() {
    throw new TypeError("enchantments.concat is not a function");
  };
  bot.digTime = mfDigTime;
  const ad = new WardenAdapter(bot);
  ad.start();
  assert.ok(isDigTimeFixed(bot), "адаптер ставит фикс в start()");
  assert.deepEqual([ad.stats.digFails, ad.lastDigError], [0, null]);

  // цель — блок под ногами: в досягаемости и виден сверху
  const p = bot.entity.position;
  const target = { x: Math.floor(p.x) - ad.origin[0], y: Math.floor(p.y) - 1 - ad.origin[1], z: Math.floor(p.z) - ad.origin[2] };
  assert.ok(ad.world.solid(target.x, target.y, target.z) && ad.canDig(target.x, target.y, target.z));
  ad.loadout.pickaxe = null; // без смены предмета в руке
  // bot.dig отказывает не отменой (как dig() Mineflayer с падающим digTime) — считается
  bot.dig = () => Promise.reject(new TypeError("enchantments.concat is not a function"));
  ad.applyDig(target);
  assert.deepEqual(ad.mining, target);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(ad.mining, null);
  assert.equal(ad.stats.digFails, 1);
  assert.match(String(ad.lastDigError.message), /concat/);
  // отмена (stopDigging) — штатно, не считается
  bot.dig = () => Promise.reject(new Error("Digging aborted"));
  ad.applyDig(target);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(ad.stats.digFails, 1);
  assert.equal(ad.mining, null);

  ad.stop();
  assert.equal(bot.digTime, mfDigTime, "stop() снимает фикс");
  assert.equal(ad.restoreDig, null);
  ad.stop(); // повторный stop безвреден
  assert.equal(bot.digTime, mfDigTime);

  // агент поставил фикс сам при старте — адаптер его не снимает
  const bot2 = new SimBot({ seed: "dev10" });
  bot2.digTime = mfDigTime;
  fixDigTime(bot2);
  const agentFixed = bot2.digTime;
  const ad2 = new WardenAdapter(bot2);
  ad2.start();
  ad2.stop();
  assert.equal(bot2.digTime, agentFixed);
});

test("WardenAdapter: копание как sim.stepDig — только в досягаемости и на виду, 5 тиков между блоками (быстрая кирка не уходит вперёд)", async () => {
  const bot = new SimBot({ seed: "dev10" });
  const ad = new WardenAdapter(bot);
  ad.start();
  ad.loadout.pickaxe = null;
  const calls = [];
  let finish = null;
  bot.dig = (block) => {
    calls.push(block.position);
    return new Promise((resolve) => (finish = resolve));
  };
  const stops = [];
  bot.stopDigging = () => stops.push(ad.mining);
  const p = bot.entity.position;
  const [ox, oy, oz] = ad.origin;
  const under = { x: Math.floor(p.x) - ox, y: Math.floor(p.y) - 1 - oy, z: Math.floor(p.z) - oz };
  // вне досягаемости (4.5 от глаз): копание не начинается — сервер отклонил бы блок («too far») и вернул его
  let far = null;
  for (let d = 6; d < 20 && !far; d++) for (const [dx, dz] of [[d, 0], [-d, 0], [0, d], [0, -d]]) if (!far && ad.world.solid(under.x + dx, under.y, under.z + dz)) far = { x: under.x + dx, y: under.y, z: under.z + dz };
  assert.ok(far, "нет твёрдой клетки вдали");
  assert.equal(ad.canDig(far.x, far.y, far.z), false);
  ad.applyDig(far);
  assert.deepEqual([calls.length, ad.mining], [0, null]);
  // не видно из глаз: клетка под блоком под ногами закрыта им самим и соседями
  const hidden = { x: under.x, y: under.y - 1, z: under.z };
  if (ad.world.solid(hidden.x, hidden.y, hidden.z) && ad.world.solid(under.x + 1, under.y - 1, under.z) && ad.world.solid(under.x - 1, under.y - 1, under.z) && ad.world.solid(under.x, under.y - 1, under.z + 1) && ad.world.solid(under.x, under.y - 1, under.z - 1) && ad.world.solid(under.x, under.y - 2, under.z)) {
    assert.equal(ad.canDig(hidden.x, hidden.y, hidden.z), false);
    ad.applyDig(hidden);
    assert.equal(calls.length, 0);
  }
  // в досягаемости — копает; цель ушла из досягаемости во время копания — остановка (прогресс сброшен, как в симуляторе)
  ad.applyDig(under);
  assert.equal(calls.length, 1);
  assert.deepEqual(ad.mining, under);
  ad.applyDig(far);
  assert.deepEqual(stops, [under]);
  assert.equal(ad.mining, null);
  // блок сломан — 5 тиков (destroyDelay клиента) новая цель не берётся, на шестой — берётся
  ad.applyDig(under);
  assert.equal(calls.length, 2);
  finish();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(ad.mining, null);
  assert.equal(ad.digDelay, 5);
  for (let i = 0; i < 5; i++) {
    ad.applyDig(under);
    assert.equal(calls.length, 2, `тик ${i + 1} задержки`);
  }
  ad.applyDig(under);
  assert.equal(calls.length, 3);
  ad.stop();
});
