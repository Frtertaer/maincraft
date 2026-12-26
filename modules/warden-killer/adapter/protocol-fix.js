/**
 * Обход ошибки minecraft-data для Minecraft 1.21/1.21.1 (протокол 767): зелья в инвентаре бота.
 *
 * В minecraft-data (проверено 3.112.0 и последняя 3.119.0) компонент предмета potion_contents для 1.21.1 описан
 * с четвёртым полем customName (option string). Это поле появилось только в 1.21.2 (протокол 768): сервер 1.21.1
 * (ванилла и Paper 1.21.1-133, record PotionContents(potion, customColor, customEffects)) шлёт три поля. Клиент
 * minecraft-protocol читает лишний байт:
 *   - set_slot с зельем обрывается PartialReadError и молча отбрасывается (FullPacketParser, hideErrors);
 *   - window_items с зельем посередине разбирается со сдвигом (следующие ячейки съезжают или пакет теряется).
 * Итог: бот не видит выданные зелья, его инвентарь расходится с серверным. Найдено живым тестом warden-live
 * на Paper 1.21.1 (/give выдал 4+2+1 зелья, бот увидел 0).
 *
 * Использование (до ПЕРВОГО mineflayer.createBot этой версии в процессе: протокол компилируется и кешируется
 * при создании клиента):
 *   import { createRequire } from "node:module";
 *   import { patchMinecraftData } from "@maincraft/warden-tactic";
 *   patchMinecraftData(createRequire(import.meta.url)("minecraft-data"), "1.21.1");
 *   const bot = mineflayer.createBot({ version: "1.21.1", ... });
 *   potionWireCheck(bot); // true — зелья разбираются
 *
 * Патч правит общий объект протокола minecraft-data в памяти процесса (тот же, что у minecraft-protocol и
 * bot.registry); на других версиях ничего не меняет. Без зависимостей: модуль minecraft-data передаёт вызывающий.
 */

/** Версия протокола, для которой нужен обход (1.21 и 1.21.1). */
export const POTION_FIX_PROTOCOL = 767;

/** Поля container компонента potion_contents в описании протокола minecraft-data или null. */
export function potionContentsFields(protocol) {
  const comp = protocol?.types?.SlotComponent;
  if (!Array.isArray(comp) || comp[0] !== "container" || !Array.isArray(comp[1])) return null;
  const sw = comp[1].find((f) => f?.name === "data")?.type;
  if (!Array.isArray(sw) || sw[0] !== "switch") return null;
  const pc = sw[1]?.fields?.potion_contents;
  if (!Array.isArray(pc) || pc[0] !== "container" || !Array.isArray(pc[1])) return null;
  return pc[1];
}

/** Убрать лишнее поле customName из potion_contents: "patched" | "already" (поля нет) | "absent" (структура не найдена). */
export function patchPotionContents(protocol) {
  const fields = potionContentsFields(protocol);
  if (!fields) return "absent";
  const i = fields.findIndex((f) => f?.name === "customName");
  if (i < 0) return "already";
  fields.splice(i, 1);
  return "patched";
}

/**
 * Исправить описание протокола 1.21/1.21.1 в minecraft-data.
 * @param {Function|object} mcData модуль minecraft-data (функция версии) или данные одной версии
 * @param {string} [version]
 * @returns {{patched: boolean, already?: boolean, reason?: "no_data" | "not_needed" | "unknown_layout", protocol?: number}}
 */
export function patchMinecraftData(mcData, version = "1.21.1") {
  const data = typeof mcData === "function" ? mcData(version) : mcData;
  const proto = data?.version?.version;
  if (!data?.protocol || typeof proto !== "number") return { patched: false, reason: "no_data" };
  if (proto !== POTION_FIX_PROTOCOL) return { patched: false, reason: "not_needed", protocol: proto };
  const r = patchPotionContents(data.protocol);
  if (r === "absent") return { patched: false, reason: "unknown_layout", protocol: proto };
  return { patched: r === "patched", already: r === "already", protocol: proto };
}

function varint(n) {
  const out = [];
  do {
    let b = n & 0x7f;
    n >>>= 7;
    if (n) b |= 0x80;
    out.push(b);
  } while (n);
  return out;
}

/** Идентификатор по значению в mappings протокола. */
function mappingKey(mappings, value) {
  if (!mappings) return null;
  const k = Object.keys(mappings).find((key) => mappings[key] === value);
  return k == null ? null : Number(k);
}

/**
 * Пакет set_slot с зельем в проводном формате сервера 1.21.1 (три поля potion_contents) или null без данных реестра.
 * @param {object} registry bot.registry (или данные minecraft-data той же версии)
 */
export function potionSetSlotPacket(registry, { potionId = 25, slot = 36 } = {}) {
  const P = registry?.protocol;
  const id = mappingKey(P?.play?.toClient?.types?.packet?.[1]?.[0]?.type?.[1]?.mappings, "set_slot");
  const comp = mappingKey(P?.types?.SlotComponentType?.[1]?.mappings, "potion_contents");
  const item = registry?.itemsByName?.potion?.id;
  if (id == null || comp == null || item == null) return null;
  return Buffer.from([
    ...varint(id),
    0, // windowId (u8): инвентарь игрока
    ...varint(1), // stateId
    (slot >> 8) & 0xff,
    slot & 0xff, // slot (i16)
    ...varint(1), // itemCount
    ...varint(item),
    ...varint(1), // addedComponentCount
    ...varint(0), // removedComponentCount
    ...varint(comp),
    1,
    ...varint(potionId), // potion: option(varint)
    0, // customColor: option(i32) — нет
    ...varint(0), // customEffects: пусто
  ]);
}

/**
 * Разбирает ли клиент бота зелья сервера 1.21.1.
 * @returns {boolean|null} true — да; false — нет (нужен patchMinecraftData до createBot); null — не проверить
 *   (другая версия протокола, не Mineflayer или нет доступа к разборщику пакетов)
 */
export function potionWireCheck(bot) {
  const reg = bot?.registry;
  if (reg?.version?.version !== POTION_FIX_PROTOCOL) return null;
  const des = bot?._client?.deserializer;
  if (typeof des?.parsePacketBuffer !== "function") return null;
  const buf = potionSetSlotPacket(reg);
  if (!buf) return null;
  try {
    const p = des.parsePacketBuffer(buf);
    return p?.data?.name === "set_slot" && p.metadata?.size === buf.length && p.data.params?.item?.components?.[0]?.data?.potionId === 25;
  } catch {
    return false;
  }
}
