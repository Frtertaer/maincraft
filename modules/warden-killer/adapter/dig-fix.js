/**
 * Обход бага Mineflayer 4.x + prismarine-item 1.18 на 1.20.5+ (найден вживую на Paper 1.21.1, M12, сид val0).
 *
 * item.enchants у предмета с компонентом enchantments отдаёт сырые данные компонента
 * {enchantments: [{id, level}], showTooltip} вместо документированного массива [{name, lvl}]. bot.digTime()
 * (mineflayer/lib/plugins/digging.js) делает enchantments.concat(helmetEnchantments) и отдаёт список в
 * block.digTime() (prismarine-block), где по нему идёт for…of → TypeError. bot.dig() отклоняется ещё до пакета
 * START_DIGGING: зачарованным инструментом бот не ломает ничего (со шлемом — .concat, без шлема — not iterable),
 * незачарованным ломает, но аква-сродство зачарованного шлема теряется (объект вместо {name, lvl}).
 * Обёртка над dig() ловит отказ и пробует снова — снаружи это выглядит как «стоит и не копает».
 *
 * fixDigTime(bot) подменяет bot.digTime тем же расчётом, что digging.js 4.37 (тип предмета в руке, творческий
 * режим, вода на уровне глаз, не на земле, зачарования руки и шлема, эффекты), но со списком зачарований,
 * приведённым к [{name, lvl}]. dig() зовёт bot.digTime(block) динамически, так что node_modules не трогаем.
 * Возвращает функцию отката. Повторный вызов на уже исправленном боте ничего не делает (откат — пустой).
 * Без зависимостей: только поля бота Mineflayer.
 */

const FIXED = Symbol.for("maincraft.warden-killer.digTimeFix");

/** Компонент предмета 1.20.5+ по типу (prismarine-item: componentMap или массив components). */
export function itemComponent(item, type) {
  return item?.componentMap?.get?.(type) ?? item?.components?.find?.((c) => c?.type === type) ?? null;
}

/** [{id, level}] из данных компонента enchantments → [{name, lvl}] по реестру бота (у ванильного 1.21.1 id по алфавиту). */
function fromComponentData(data, registry) {
  const list = Array.isArray(data?.enchantments) ? data.enchantments : [];
  return list.map((e) => ({ name: registry?.enchantments?.[e.id]?.name ?? null, lvl: e.level ?? 0 }));
}

/**
 * Зачарования предмета в документированном формате prismarine-item [{name, lvl}], на любой версии:
 * компонент enchantments (1.20.5+), item.enchants массивом (до 1.20.5) или сырыми данными компонента (баг выше).
 * @param {object|null} item предмет prismarine-item
 * @param {object} [registry] bot.registry (имена по id)
 * @returns {{name: string|null, lvl: number}[]}
 */
export function enchantList(item, registry) {
  if (!item) return [];
  const c = itemComponent(item, "enchantments");
  if (c) return fromComponentData(c.data, registry);
  let raw;
  try {
    raw = item.enchants;
  } catch {
    return []; // prismarine-item бросает на версиях без известного формата
  }
  if (Array.isArray(raw)) return raw.map((e) => ({ name: e?.name ?? null, lvl: e?.lvl ?? 0 }));
  if (raw && typeof raw === "object") return fromComponentData(raw, registry);
  return [];
}

/** Тот же расчёт, что bot.digTime в digging.js 4.37, но с нормализованными зачарованиями. */
function digTimeFixed(bot, block) {
  const held = bot.heldItem;
  let ench = held ? enchantList(held, bot.registry) : [];
  const headSlot = typeof bot.getEquipmentDestSlot === "function" ? bot.getEquipmentDestSlot("head") : 5;
  const head = bot.inventory?.slots?.[headSlot];
  if (head) ench = ench.concat(enchantList(head, bot.registry));
  const eye = typeof bot._getBlockAtEyeLevel === "function" ? bot._getBlockAtEyeLevel() : null;
  return block.digTime(
    held ? held.type : null,
    bot.game?.gameMode === "creative",
    eye?.name === "water" || eye?.name === "flowing_water",
    !bot.entity.onGround,
    ench,
    bot.entity.effects ?? {},
  );
}

/** Стоит ли уже исправленный bot.digTime (этим модулем). */
export function isDigTimeFixed(bot) {
  return !!bot?.digTime?.[FIXED];
}

/**
 * Подменить bot.digTime исправленным расчётом (см. шапку). Безопасно звать один раз при старте агента — тогда
 * чинится и копание вне боя; WardenAdapter ставит фикс сам на время боя и снимает после.
 * @param {object} bot бот Mineflayer
 * @returns {() => void} откат: вернуть прежний bot.digTime (если его с тех пор никто не подменил)
 */
export function fixDigTime(bot) {
  if (!bot || typeof bot.digTime !== "function" || bot.digTime[FIXED]) return () => {};
  const own = Object.prototype.hasOwnProperty.call(bot, "digTime");
  const prev = bot.digTime;
  const fixed = function digTime(block) {
    return digTimeFixed(bot, block);
  };
  fixed[FIXED] = true;
  bot.digTime = fixed;
  return () => {
    if (bot.digTime !== fixed) return; // поверх поставили своё — не трогаем
    if (own) bot.digTime = prev;
    else delete bot.digTime;
  };
}
