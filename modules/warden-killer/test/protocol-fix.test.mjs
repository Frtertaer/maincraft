// Обход ошибки minecraft-data 1.21.1 (potion_contents.customName): правка описания, пакет-проба, проверка клиента.
// Разбор настоящим minecraft-protocol — scripts/test/protocol-fix-wire.test.mjs (нужен agent/node_modules).
import { test } from "node:test";
import assert from "node:assert/strict";
import { patchPotionContents, patchMinecraftData, potionSetSlotPacket, potionWireCheck, potionContentsFields, POTION_FIX_PROTOCOL } from "../adapter/protocol-fix.js";
import { checkLoadout } from "../tactic/tactic.js";
import { patchMinecraftData as fromIndex, potionWireCheck as checkFromIndex } from "../tactic/index.js";
import { SimBot } from "../adapter/simbot.js";

/** Описание протокола в форме minecraft-data 3.112–3.119 для 1.21.1 (только нужные части). */
function protocolFixture({ customName = true } = {}) {
  const fields = [
    { name: "potionId", type: ["option", "varint"] },
    { name: "customColor", type: ["option", "i32"] },
    { name: "customEffects", type: ["array", { countType: "varint", type: "ItemPotionEffect" }] },
  ];
  if (customName) fields.push({ name: "customName", type: ["option", "string"] });
  return {
    types: {
      SlotComponentType: ["mapper", { type: "varint", mappings: { 0: "custom_data", 31: "potion_contents" } }],
      SlotComponent: [
        "container",
        [
          { name: "type", type: "SlotComponentType" },
          { name: "data", type: ["switch", { compareTo: "type", fields: { custom_data: "anonymousNbt", potion_contents: ["container", fields] } }] },
        ],
      ],
    },
    play: { toClient: { types: { packet: ["container", [{ name: "name", type: ["mapper", { type: "varint", mappings: { "0x13": "window_items", "0x15": "set_slot" } }] }, { name: "params", type: ["switch", {}] }]] } } },
  };
}
const names = (protocol) => potionContentsFields(protocol).map((f) => f.name);

test("patchPotionContents: убирает customName один раз; чужая структура не трогается", () => {
  const p = protocolFixture();
  assert.deepEqual(names(p), ["potionId", "customColor", "customEffects", "customName"]);
  assert.equal(patchPotionContents(p), "patched");
  assert.deepEqual(names(p), ["potionId", "customColor", "customEffects"]);
  assert.equal(patchPotionContents(p), "already");
  assert.deepEqual(names(p), ["potionId", "customColor", "customEffects"]);
  assert.equal(patchPotionContents({}), "absent");
  assert.equal(patchPotionContents({ types: { SlotComponent: ["container", [{ name: "data", type: "varint" }]] } }), "absent");
  assert.equal(patchPotionContents(null), "absent");
});

test("patchMinecraftData: только протокол 767; модуль-функция получает версию; повтор безопасен", () => {
  const proto767 = protocolFixture();
  const calls = [];
  const mod = (v) => {
    calls.push(v);
    return { version: { version: POTION_FIX_PROTOCOL, minecraftVersion: v }, protocol: proto767 };
  };
  assert.deepEqual(patchMinecraftData(mod), { patched: true, already: false, protocol: 767 });
  assert.deepEqual(calls, ["1.21.1"]);
  assert.deepEqual(patchMinecraftData(mod, "1.21"), { patched: false, already: true, protocol: 767 });
  assert.deepEqual(calls, ["1.21.1", "1.21"]);
  assert.deepEqual(names(proto767), ["potionId", "customColor", "customEffects"]);
  // 1.21.2+ (768): поле настоящее — не трогать
  const proto768 = protocolFixture();
  assert.deepEqual(patchMinecraftData({ version: { version: 768 }, protocol: proto768 }), { patched: false, reason: "not_needed", protocol: 768 });
  assert.deepEqual(names(proto768), ["potionId", "customColor", "customEffects", "customName"]);
  assert.deepEqual(patchMinecraftData(() => null), { patched: false, reason: "no_data" });
  assert.deepEqual(patchMinecraftData({ protocol: protocolFixture() }), { patched: false, reason: "no_data" });
  assert.deepEqual(patchMinecraftData({ version: { version: 767 }, protocol: { types: {} } }), { patched: false, reason: "unknown_layout", protocol: 767 });
  assert.equal(fromIndex, patchMinecraftData);
  assert.equal(checkFromIndex, potionWireCheck);
});

test("potionSetSlotPacket: проводной формат сервера 1.21.1 — три поля potion_contents", () => {
  const reg = { protocol: protocolFixture(), itemsByName: { potion: { id: 998 } } };
  // id 0x15, windowId 0, stateId 1, slot 36 (i16), count 1, предмет 998 (varint e6 07), +1 −0 компонентов,
  // тип 31, potion: есть, 25; customColor: нет; customEffects: 0
  assert.deepEqual([...potionSetSlotPacket(reg)], [0x15, 0, 1, 0, 36, 1, 0xe6, 0x07, 1, 0, 31, 1, 25, 0, 0]);
  assert.deepEqual([...potionSetSlotPacket(reg, { potionId: 33, slot: 300 })].slice(3, 5), [1, 44]);
  assert.equal(potionSetSlotPacket(reg, { potionId: 33 })[12], 33);
  assert.equal(potionSetSlotPacket({ protocol: protocolFixture() }), null); // нет реестра предметов
  assert.equal(potionSetSlotPacket({ itemsByName: { potion: { id: 998 } } }), null);
  assert.equal(potionSetSlotPacket(null), null);
});

test("potionWireCheck: true/false по разбору клиента; null — не Mineflayer 1.21.1", () => {
  const registry = { version: { version: 767 }, protocol: protocolFixture(), itemsByName: { potion: { id: 998 } } };
  const seen = [];
  const good = {
    parsePacketBuffer(buf) {
      seen.push([...buf]);
      return { data: { name: "set_slot", params: { item: { components: [{ type: "potion_contents", data: { potionId: 25 } }] } } }, metadata: { size: buf.length } };
    },
  };
  assert.equal(potionWireCheck({ registry, _client: { deserializer: good } }), true);
  assert.deepEqual(seen[0], [...potionSetSlotPacket(registry)]);
  const partial = {
    parsePacketBuffer() {
      throw Object.assign(new Error("Read error for undefined : Missing characters in string"), { partialReadError: true });
    },
  };
  assert.equal(potionWireCheck({ registry, _client: { deserializer: partial } }), false);
  const short = { parsePacketBuffer: (buf) => ({ ...good.parsePacketBuffer(buf), metadata: { size: buf.length - 1 } }) };
  assert.equal(potionWireCheck({ registry, _client: { deserializer: short } }), false);
  const wrongPotion = { parsePacketBuffer: (buf) => ({ data: { name: "set_slot", params: { item: { components: [{ data: { potionId: 7 } }] } } }, metadata: { size: buf.length } }) };
  assert.equal(potionWireCheck({ registry, _client: { deserializer: wrongPotion } }), false);
  assert.equal(potionWireCheck({ registry: { ...registry, version: { version: 768 } }, _client: { deserializer: good } }), null);
  assert.equal(potionWireCheck({ registry }), null);
  assert.equal(potionWireCheck({ registry, _client: {} }), null);
  assert.equal(potionWireCheck({ registry: { version: { version: 767 } }, _client: { deserializer: good } }), null);
  assert.equal(potionWireCheck(null), null);
});

test("checkLoadout: предупреждение potions_unreadable только при неудачной проверке клиента", () => {
  const mk = (deserializer) => {
    const bot = new SimBot({ seed: "val1" });
    if (deserializer) {
      bot.registry = { version: { version: 767 }, protocol: protocolFixture(), itemsByName: { potion: { id: 998 } } };
      bot._client = { deserializer };
    }
    return bot;
  };
  assert.ok(!checkLoadout(mk(null)).warnings.includes("potions_unreadable")); // SimBot: проверять нечего
  const bad = checkLoadout(
    mk({
      parsePacketBuffer() {
        throw new Error("Read error");
      },
    }),
  );
  assert.ok(bad.warnings.includes("potions_unreadable"));
  assert.equal(bad.ok, true); // предупреждение, не отказ
  const ok = checkLoadout(
    mk({ parsePacketBuffer: (buf) => ({ data: { name: "set_slot", params: { item: { components: [{ data: { potionId: 25 } }] } } }, metadata: { size: buf.length } }) }),
  );
  assert.ok(!ok.warnings.includes("potions_unreadable"));
});
