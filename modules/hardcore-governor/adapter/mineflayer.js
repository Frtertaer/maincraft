/**
 * Адаптер Mineflayer для HardcoreGovernor (Система B: без LLM, без сети, решения не зависят от часов).
 *
 * Тик — событие physicsTick (20 TPS; Mineflayer шлёт его после своего шага физики и до пакета позиции этого тика):
 *   снимок RiskSnapshot из состояния бота → предложение → governor.review (замер) → применение итогового действия.
 * Два режима:
 *   - ведущий (задан propose): планировщик отдаёт предложение в формате Governor, адаптер исполняет итог целиком;
 *   - охрана (propose не задан): предложение — намерение другого кода, который уже выставил управление в этом же
 *     physicsTick (pathfinder, агент; адаптер подписывается после него): клавиши и взгляд → move, sprint, sneak,
 *     jump; bot.targetDigBlock → dig; поедание (usingHeldItem с едой) → eat. Пока Governor ничего не меняет,
 *     адаптер не трогает бота; при вето или спасении меняет только отличающиеся части, а когда вмешательство
 *     кончилось — возвращает управление, ячейку хотбара и взгляд намерению. Намерение, которое никто не
 *     переписывал после адаптера (планировщик выставил клавиши один раз), берётся прежним: вето держится, пока
 *     ход опасен, и снимается само, когда опасность ушла.
 *
 * Снимок:
 *   местность — классы клеток terrain.blockAt по stateId с кешем (blockCode): воздух; вода, пузырьковый столб,
 *     водоросли, затопленные блоки без формы — water; лава; огонь и горящий костёр — fire; порошковый снег —
 *     unknown (тонет и мёрзнет); прочее по высоте формы столкновений: ≥ 0.75 — solid (полные блоки, ступени,
 *     заборы, сундуки), ниже — air (ковры, нижние плиты, кровати; по ним ходят как по полу клетки ниже); лестницы
 *     и лозы — air с пометкой «лезть» (падения нет); незагруженный чанк — unknown (getBlockStateId отдаёт там 0 —
 *     воздух, поэтому колонка проверяется отдельно), ниже minY мира — void. Классы клеток кешируются на тик; версия
 *     местности растёт по blockUpdate в 48 блоках от бота и при загрузке/выгрузке чанков (кеш столбцов Governor);
 *     тики копания — bot.digTime лучшим инструментом из инвентаря (стоя на земле);
 *   угрозы — мобы из THREATS (и синонимы: bogged → skeleton, wither_skeleton → vindicator — профиль не слабее)
 *     в 32 блоках по горизонтали; эндермен — только злой (метаданные creepy); крипер: запал копится по swell_dir
 *     из метаданных, как Creeper.tick у клиента (swell += dir, 0..30), заряженный — сила взрыва 6; видимость — луч
 *     по классам местности от глаз моба (0.85 роста) до глаз бота;
 *   игрок — здоровье, сытость, насыщение; поглощение — метаданные player_absorption; броня и твёрдость — по
 *     надетым предметам (таблица 1.21); эффекты — имя реестра → оставшиеся тики (отсчёт от прихода пакета,
 *     −1 — бесконечно); высота падения — по смещениям, как Entity.checkFallDamage (на земле, в воде, на лестнице
 *     и при медленном падении — 0, в лаве ×0.5 за тик — вода и лава по боксу тела после шага, как в baseTick
 *     сервера; телепорт — сброс); на лестнице vy не ниже −0.1 (не
 *     падение); горение — по биту 0x01 метаданных (оставшиеся тики оценкой: в лаве 300, иначе с 160 вниз);
 *   еда — своя: от activateItem до уменьшения счёта предмета (bot.usingHeldItem ненадёжен: Mineflayer 4.x
 *     сбрасывает его на любом entity_status любой сущности), чужая (охрана) — по usingHeldItem с едой в руке;
 *   инвентарь — по именам Governor: cooked_beef → steak, строительные блоки (SCAFFOLD) → cobblestone (сумма),
 *     зачарованное золотое яблоко → golden_apple, зелье огнестойкости (potion_contents 11/12) →
 *     potion_fire_resistance; вторая рука — отдельно (offhand), как в песочнице.
 *
 * Действия (соглашения WardenAdapter): move — взгляд по ходу и «вперёд» (направление точное, длина < 1 и
 *   замедление ×0.2 при еде — доля тиков с нажатием); при прицеливании ведром — клавиши относительно взгляда (8
 *   направлений); бег — только вперёд, без подкрадывания, еды и при сытости > 6 (как клиент); dig — лучший
 *   инструмент в руку, bot.dig без поворота головы, смена цели — stopDigging; place — клик по грани твёрдого соседа
 *   (низ, бока, верх: _placeBlockWithOptions, forceLook ignore), блок в руку и пакет — после пакета позиции этого
 *   тика (queueMicrotask); use (ведро) — взгляд в точку terrain.bucketAim (луч до грани опоры или поверхности воды
 *   ≤ 4.5) и activateItem после пакета позиции; eat — еда в руку и activateItem, пока не съедена (счёт уменьшился),
 *   отмена — deactivateItem; equip.offhand — bot.equip(…, "off-hand"); attack — bot.attack с откатом 13 тиков, если
 *   бокс цели в 3 блоках от глаз. Ведро и блок — задержка 4 тика (rightClickDelay клиента). Еда и ведро/блок
 *   исключают копание в том же тике (рука одна).
 */
import { HardcoreGovernor } from "../src/governor.js";
import { GOV, THREATS } from "../src/risk.js";
import { clearLine, bucketAim } from "../src/terrain.js";
import { FOODS } from "../src/rescue.js";
import { yawAlong, moveKeys } from "../../warden-killer/adapter/mineflayer.js";

const DEG = Math.PI / 180;
const fl = Math.floor;

/** Классы клеток местности (terrain.blockAt); код адаптера — индекс класса | флаги. */
export const CLASSES = Object.freeze(["air", "solid", "water", "lava", "fire", "void", "unknown"]);
const AIR = 0;
const SOLID = 1;
const WATER = 2;
const LAVA = 3;
const FIRE = 4;
const VOID = 5;
const UNKNOWN = 6;
/** Флаг кода: по клетке лезут (лестница, лоза) — падения нет. */
export const CLIMB = 8;

export const ADAPTER = Object.freeze({
  radius: 32, // угрозы: по горизонтали от бота
  versionRadius: 48, // смена блока дальше — не трогает кеш местности Governor
  reach: GOV.blockReach, // луч ведра (Player.blockInteractionRange)
  hitReach: 3, // удар: до бокса цели от глаз (entity_interaction_range)
  placeDelay: 4, // rightClickDelay клиента
  attackTicks: GOV.attackTicks,
  useSlow: 0.2, // замедление ходьбы при использовании предмета (LocalPlayer.aiStep)
  lavaFire: 300, // поджог лавой: 15 с
  fireTicks: 160, // поджог огнём: 8 с
  eatTimeout: 48, // еда не закончилась за столько тиков — начать заново
  samples: 4096, // окно замеров времени
});

const AIR_NAMES = new Set(["air", "cave_air", "void_air"]);
const WATER_NAMES = new Set(["water", "bubble_column", "kelp", "kelp_plant", "seagrass", "tall_seagrass"]);
const FIRE_NAMES = new Set(["fire", "soul_fire"]);
const CAMPFIRES = new Set(["campfire", "soul_campfire"]);
const CLIMBABLE = new Set(["ladder", "vine", "twisting_vines", "twisting_vines_plant", "weeping_vines", "weeping_vines_plant", "cave_vines", "cave_vines_plant"]);

const truthy = (v) => v === true || v === "true" || v === 1;

/**
 * Код клетки по блоку Mineflayer: info = {name, shapes: [[x0, y0, z0, x1, y1, z1], …], props} (props —
 * block.getProperties()); null — чанк не загружен. Возвращает индекс CLASSES | CLIMB.
 */
export function blockCode(info) {
  if (!info) return UNKNOWN;
  const n = info.name;
  if (AIR_NAMES.has(n)) return AIR;
  if (n === "lava") return LAVA;
  if (WATER_NAMES.has(n)) return WATER;
  if (FIRE_NAMES.has(n)) return FIRE;
  if (CAMPFIRES.has(n)) return info.props && !truthy(info.props.lit) ? AIR : FIRE;
  if (n === "powder_snow") return UNKNOWN;
  if (CLIMBABLE.has(n)) return AIR | CLIMB;
  let h = 0;
  for (const s of info.shapes ?? []) h = Math.max(h, s[4]);
  if (h >= 0.75) return SOLID;
  return truthy(info.props?.waterlogged) ? WATER : AIR;
}

/** Класс клетки по блоку Mineflayer (для тестов и отладки). */
export const blockClass = (info) => CLASSES[blockCode(info) & 7];

/** Синонимы угроз: мобы вне таблицы THREATS → профиль не слабее. */
export const ALIASES = Object.freeze({ bogged: "skeleton", wither_skeleton: "vindicator" });

/** Строительные блоки (полный куб без гравитации, не ценные): в снимке — cobblestone, в руку — по порядку. */
export const SCAFFOLD = Object.freeze([
  "cobblestone",
  "cobbled_deepslate",
  "dirt",
  "coarse_dirt",
  "rooted_dirt",
  "netherrack",
  "stone",
  "deepslate",
  "andesite",
  "diorite",
  "granite",
  "tuff",
  "calcite",
  "blackstone",
  "basalt",
  "smooth_basalt",
  "end_stone",
  "mossy_cobblestone",
  "stone_bricks",
  "sandstone",
  "red_sandstone",
  "mud_bricks",
  "packed_mud",
]);
const SCAFFOLD_RANK = new Map(SCAFFOLD.map((n, i) => [n, i]));
export const isScaffold = (name) => SCAFFOLD_RANK.has(name) || name.endsWith("_planks");
const scaffoldRank = (name) => SCAFFOLD_RANK.get(name) ?? SCAFFOLD.length;

/** Зелья огнестойкости по id реестра зелий 1.21.1 (potion_contents.potionId): 11 — 3:00, 12 — 8:00. */
export const FIRE_POTIONS = Object.freeze([11, 12]);

/** Компонент предмета 1.20.5+ по типу (prismarine-item: componentMap или массив components). */
function component(item, type) {
  return item.componentMap?.get?.(type) ?? item.components?.find?.((c) => c?.type === type) ?? null;
}

function potionName(item) {
  const id = component(item, "potion_contents")?.data?.potionId;
  if (id != null) return FIRE_POTIONS.includes(id) ? "potion_fire_resistance" : null;
  const nbt = item.nbt?.value?.Potion?.value; // до 1.20.5: NBT Potion "minecraft:fire_resistance"
  return typeof nbt === "string" && nbt.endsWith("fire_resistance") ? "potion_fire_resistance" : null;
}

const GOV_ITEMS = new Set(["water_bucket", "bucket", "golden_apple", "totem_of_undying", ...FOODS]);
/** Что едят и пьют (eat). */
export const EDIBLE = new Set([...FOODS, "golden_apple", "potion_fire_resistance"]);

/** Имя предмета для Governor (null — Governor он не нужен). */
export function govItem(item) {
  if (!item) return null;
  const n = item.name;
  if (isScaffold(n)) return "cobblestone";
  if (n === "cooked_beef") return "steak";
  if (n === "enchanted_golden_apple") return "golden_apple";
  if (n === "potion") return potionName(item);
  return GOV_ITEMS.has(n) ? n : null;
}

/** Очки брони по материалу: шлем, нагрудник, поножи, ботинки (ArmorMaterials 1.21); твёрдость — на предмет. */
const ARMOR = Object.freeze({
  leather: [1, 3, 2, 1],
  golden: [2, 5, 3, 1],
  chainmail: [2, 5, 4, 1],
  iron: [2, 6, 5, 2],
  diamond: [3, 8, 6, 3],
  netherite: [3, 8, 6, 3],
});
const TOUGHNESS = Object.freeze({ diamond: 2, netherite: 3 });
const PIECES = ["helmet", "chestplate", "leggings", "boots"];

/** Броня и твёрдость по слотам 5–8 инвентаря Mineflayer (шлем, нагрудник, поножи, ботинки). */
export function armorOf(slots) {
  let armor = 0;
  let toughness = 0;
  for (let i = 0; i < 4; i++) {
    const n = slots[5 + i]?.name;
    if (!n) continue;
    if (i === 0 && n === "turtle_helmet") {
      armor += 2;
      continue;
    }
    const cut = n.lastIndexOf("_");
    const mat = n.slice(0, cut);
    if (n.slice(cut + 1) !== PIECES[i] || !ARMOR[mat]) continue;
    armor += ARMOR[mat][i];
    toughness += TOUGHNESS[mat] ?? 0;
  }
  return { armor, toughness };
}

/** Имя эффекта реестра (FireResistance или fire_resistance) → fire_resistance. */
export const effectKey = (name) => name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();

/** Индекс ключа метаданных сущности по реестру (minecraft-data metadataKeys), иначе запасной 1.21.1. */
const META_FALLBACK = Object.freeze({ shared_flags: 0, health: 9, player_absorption: 15, swell_dir: 16, is_powered: 17, creepy: 17 });

const TOOL = /_(pickaxe|shovel|axe|hoe)$|^shears$/;
const DIRS = ["forward", "back", "left", "right"];
const CONTROLS = ["forward", "back", "left", "right", "jump", "sprint", "sneak"];
const NO_KEYS = Object.freeze({ forward: false, back: false, left: false, right: false });
const FORWARD = Object.freeze({ forward: true, back: false, left: false, right: false });
const ZERO = Object.freeze({ x: 0, z: 0 });
/** Опора для блока: низ, бока, верх (как у ведра). */
const SUPPORT = [
  [0, -1, 0],
  [1, 0, 0],
  [-1, 0, 0],
  [0, 0, 1],
  [0, 0, -1],
  [0, 1, 0],
];

/** Угол в (−π, π]. */
const wrap = (a) => a - 2 * Math.PI * Math.round(a / (2 * Math.PI));

/** Мировое направление движения по клавишам и yaw Mineflayer (prismarine-physics applyHeading). */
export function keysToMove(c, yaw) {
  const f = (c.forward ? 1 : 0) - (c.back ? 1 : 0);
  const s = (c.right ? 1 : 0) - (c.left ? 1 : 0);
  if (!f && !s) return { x: 0, z: 0 };
  const t = Math.PI - yaw;
  const x = -(s * Math.cos(t) + f * Math.sin(t));
  const z = f * Math.cos(t) - s * Math.sin(t);
  const n = Math.hypot(x, z);
  return { x: x / n, z: z / n };
}

const sameMove = (a, b) => Math.abs((a?.x ?? 0) - (b?.x ?? 0)) < 1e-6 && Math.abs((a?.z ?? 0) - (b?.z ?? 0)) < 1e-6;
const sameCell = (a, b) => (!a && !b) || (!!a && !!b && a.x === b.x && a.y === b.y && a.z === b.z);

export class GovernorAdapter {
  /**
   * @param {object} bot бот Mineflayer (или совместимый мок)
   * @param {object} [o]
   * @param {HardcoreGovernor} [o.governor] свой экземпляр (иначе новый с o.disabled)
   * @param {string[]} [o.disabled] отключённые правила Governor
   * @param {Function} [o.propose] (snap, bot) → предложение: ведущий режим; без него — охрана
   * @param {Function} [o.onReview] (out, snap) → void: телеметрия после каждого тика
   * @param {object} [o.aliases] синонимы угроз (имя моба → вид THREATS)
   * @param {Function} [o.defer] отложить вызов до после пакета позиции (по умолчанию queueMicrotask)
   */
  constructor(bot, { governor = null, disabled = [], propose = null, onReview = null, aliases = ALIASES, defer = null } = {}) {
    this.bot = bot;
    this.gov = governor ?? new HardcoreGovernor({ disabled });
    this.propose = propose;
    this.guard = !propose;
    this.onReview = onReview;
    this.aliases = aliases;
    this.defer = defer ?? ((fn) => queueMicrotask(fn));
    this.t = 0;
    this.version = 0;
    this.codes = new Map(); // stateId → код
    this.memo = new Map(); // клетка → код (в пределах тика)
    this.cols = new Map(); // чанк → колонка (в пределах тика)
    this.tools = new Map(); // stateId → лучший инструмент (в пределах тика)
    this.meta = new Map();
    this.anchor = [0, 0, 0];
    this.minY = -64;
    this.maxY = 320;
    this.V = null;
    this.vec = null;
    this.fall = 0;
    this.prevY = null;
    this.fire = 0;
    this.burning = false;
    this.swell = new Map(); // id крипера → запал
    this.seenEffects = new Map(); // id эффекта → {obj, t}
    this.mining = null;
    this.using = null;
    this.placeDelay = 0;
    this.attackCd = 0;
    this.equipping = false;
    this.duty = 0;
    this.intent = null; // охрана: управление и взгляд планировщика
    this.written = null; // охрана: что записал адаптер в прошлый тик
    this.savedSlot = null;
    this.last = null;
    this.lastError = null;
    this.stats = { ticks: 0, reviewMs: 0, maxMs: 0, over2ms: 0, errors: 0, interventions: 0 };
    this.samples = new Float64Array(ADAPTER.samples); // review Governor
    this.tickSamples = new Float64Array(ADAPTER.samples); // весь тик: снимок + review + применение
    this.terrain = {
      blockAt: (x, y, z) => CLASSES[this.code(fl(x), fl(y), fl(z)) & 7],
      digTicks: (x, y, z) => this.digTicks(fl(x), fl(y), fl(z)),
      minY: this.minY,
      version: 0,
    };
    this.onTick = () => this.tick();
    this.onBlock = (o, n) => this.blockUpdate(o, n);
    this.onChunk = () => {
      this.version++;
    };
    this.onMoved = () => {
      this.prevY = null;
    };
  }

  start() {
    const bot = this.bot;
    this.V = bot.entity.position.constructor;
    this.vec = new this.V(0, 0, 0);
    bot.on("physicsTick", this.onTick);
    bot.on("blockUpdate", this.onBlock);
    bot.on("chunkColumnLoad", this.onChunk);
    bot.on("chunkColumnUnload", this.onChunk);
    bot.on("forcedMove", this.onMoved);
    return this;
  }

  stop() {
    const bot = this.bot;
    bot.removeListener("physicsTick", this.onTick);
    bot.removeListener("blockUpdate", this.onBlock);
    bot.removeListener("chunkColumnLoad", this.onChunk);
    bot.removeListener("chunkColumnUnload", this.onChunk);
    bot.removeListener("forcedMove", this.onMoved);
    if (this.guard) this.release();
    else {
      if (this.mining && bot.targetDigBlock) bot.stopDigging();
      if (this.using) bot.deactivateItem();
      bot.clearControlStates();
    }
    this.mining = null;
    this.using = null;
  }

  // ------------------------------------------------------------------ местность

  blockUpdate(o, n) {
    const b = n ?? o;
    const p = this.bot.entity?.position;
    if (b?.position && p && (Math.abs(b.position.x - p.x) > ADAPTER.versionRadius || Math.abs(b.position.z - p.z) > ADAPTER.versionRadius)) return;
    this.version++;
  }

  /** Код клетки (кеш на тик по упакованным координатам относительно бота). */
  code(x, y, z) {
    if (y < this.minY) return VOID;
    if (y >= this.maxY) return AIR;
    const dx = x - this.anchor[0] + 128;
    const dy = y - this.anchor[1] + 128;
    const dz = z - this.anchor[2] + 128;
    const key = ((dx | dy | dz) & ~255) === 0 ? (dx << 16) | (dy << 8) | dz : -1;
    if (key >= 0) {
      const c = this.memo.get(key);
      if (c !== undefined) return c;
    }
    const c = this.lookup(x, y, z);
    if (key >= 0) this.memo.set(key, c);
    return c;
  }

  lookup(x, y, z) {
    const bot = this.bot;
    const v = this.vec;
    const ck = (x >> 4) * 4194304 + (z >> 4);
    let col = this.cols.get(ck);
    if (col === undefined) {
      v.x = x;
      v.y = 0;
      v.z = z;
      col = bot.world.getColumnAt(v) ?? null;
      this.cols.set(ck, col);
    }
    if (!col) return UNKNOWN;
    v.x = x;
    v.y = y;
    v.z = z;
    const sid = bot.world.getBlockStateId(v);
    let c = this.codes.get(sid);
    if (c === undefined) {
      const b = bot.blockAt(v);
      c = b ? blockCode({ name: b.name, shapes: b.shapes, props: b.getProperties?.() }) : UNKNOWN;
      this.codes.set(sid, c);
    }
    return c;
  }

  /** Лучший инструмент для блока из инвентаря (или рука): {item, ms} по block.digTime стоя на земле. */
  bestTool(block) {
    let r = this.tools.get(block.stateId);
    if (r) return r;
    const bot = this.bot;
    const fx = bot.entity.effects ?? {};
    r = { item: null, ms: block.digTime(null, false, false, false, [], fx) };
    for (const it of bot.inventory.items()) {
      if (!TOOL.test(it.name)) continue;
      let ench = [];
      try {
        ench = it.enchants ?? [];
      } catch {
        ench = []; // prismarine-item бросает на незнакомом формате зачарований
      }
      const ms = block.digTime(it.type, false, false, false, ench, fx);
      if (ms < r.ms) r = { item: it, ms };
    }
    this.tools.set(block.stateId, r);
    return r;
  }

  /** Тиков копания клетки лучшим инструментом стоя на земле (жидкость и воздух — 0, неразрушимое — ∞). */
  digTicks(x, y, z) {
    const c = this.code(x, y, z) & 7;
    if (c !== SOLID) return c === UNKNOWN || c === VOID ? Infinity : 0;
    const b = this.bot.blockAt(new this.V(x, y, z));
    if (!b) return Infinity;
    const ms = this.bestTool(b).ms;
    return Number.isFinite(ms) ? Math.max(1, Math.ceil(ms / 50)) : Infinity;
  }

  // ------------------------------------------------------------------ снимок

  metaIndex(entity, key) {
    const k = `${entity}:${key}`;
    let i = this.meta.get(k);
    if (i === undefined) {
      const keys = this.bot.registry?.entitiesByName?.[entity]?.metadataKeys;
      i = keys ? keys.indexOf(key) : -1;
      if (i < 0) i = META_FALLBACK[key];
      this.meta.set(k, i);
    }
    return i;
  }

  /** Вид угрозы по сущности Mineflayer (null — не угроза). */
  kindOf(e) {
    const n = e.name;
    if (!n || e.type === "player") return null;
    const kind = THREATS[n] ? n : this.aliases[n];
    if (!kind || !THREATS[kind]) return null;
    if (n === "enderman" && !truthy(e.metadata?.[this.metaIndex("enderman", "creepy")])) return null;
    return kind;
  }

  /** Эффекты: имя → оставшиеся тики (длительность из пакета минус прошедшие тики). */
  effects() {
    const bot = this.bot;
    const out = {};
    const seen = new Map();
    const list = bot.entity.effects ?? {};
    for (const id in list) {
      const e = list[id];
      const name = bot.registry?.effects?.[e.id ?? id]?.name;
      if (!name) continue;
      const prev = this.seenEffects.get(id);
      const t0 = prev && prev.obj === e ? prev.t : this.t;
      seen.set(id, { obj: e, t: t0 });
      out[effectKey(name)] = e.duration < 0 ? 1e9 : Math.max(0, e.duration - (this.t - t0));
    }
    this.seenEffects = seen;
    return out;
  }

  /** Жидкость в боксе тела 0.6 × 1.8 (лава важнее воды), иначе AIR. */
  bodyFluid(p) {
    let out = AIR;
    for (let y = fl(p.y); y <= fl(p.y + 1.8 - 1e-6); y++) {
      for (let x = fl(p.x - 0.3); x <= fl(p.x + 0.3 - 1e-6); x++) {
        for (let z = fl(p.z - 0.3); z <= fl(p.z + 0.3 - 1e-6); z++) {
          const c = this.code(x, y, z) & 7;
          if (c === LAVA) return LAVA;
          if (c === WATER) out = WATER;
        }
      }
    }
    return out;
  }

  count(name) {
    let n = 0;
    for (const it of this.bot.inventory.items()) if (govItem(it) === name) n += it.count;
    return n;
  }

  /** RiskSnapshot по состоянию бота (формат HazardWorld.snapshot). */
  snapshot() {
    const bot = this.bot;
    const e = bot.entity;
    const p = e.position;
    if (!this.V) {
      this.V = p.constructor;
      this.vec = new this.V(0, 0, 0);
    }
    this.anchor = [fl(p.x), fl(p.y), fl(p.z)];
    this.memo.clear();
    this.cols.clear();
    this.tools.clear();
    this.minY = bot.game?.minY ?? -64;
    this.maxY = this.minY + (bot.game?.height ?? 384);
    this.terrain.minY = this.minY;
    this.terrain.version = this.version;
    const effects = this.effects();
    // высота падения (Entity.checkFallDamage): на земле, в воде, на лестнице и при медленном падении — 0; вода и
    // лава — по боксу после шага, как сервер в baseTick (isInWater/isInLava Mineflayer — состояние до шага)
    const climbing = (this.code(fl(p.x), fl(p.y + 1e-6), fl(p.z)) & CLIMB) !== 0;
    const vy = e.velocity.y;
    const fluid = this.bodyFluid(p);
    if (this.prevY == null || e.onGround || fluid === WATER || climbing || ((effects.slow_falling ?? 0) > 0 && vy <= 0) || Math.abs(p.y - this.prevY) > 8) this.fall = 0;
    else if (p.y < this.prevY) this.fall += this.prevY - p.y;
    if (fluid === LAVA) this.fall *= 0.5;
    this.prevY = p.y;
    // горение: флаг 0x01 общих метаданных; оставшиеся тики — оценка
    const flags = e.metadata?.[this.metaIndex("player", "shared_flags")];
    const burning = typeof flags === "number" && (flags & 1) !== 0 && !e.isInWater;
    if (!burning) this.fire = 0;
    else if (e.isInLava) this.fire = ADAPTER.lavaFire;
    else this.fire = this.fire > 1 ? this.fire - 1 : this.burning ? 1 : ADAPTER.fireTicks;
    this.burning = burning;
    const absorption = e.metadata?.[this.metaIndex("player", "player_absorption")];
    // своя еда кончилась, когда счёт предмета уменьшился (set_slot); bot.usingHeldItem для этого не годится —
    // Mineflayer 4.x сбрасывает его на любом entity_status любой сущности (смерть моба, тотем), а сервер ест дальше
    if (this.using && this.count(this.using.item) < this.using.count) this.using = null;
    // инвентарь (без второй руки) и броня
    const slots = bot.inventory.slots;
    const inventory = {};
    for (const it of bot.inventory.items()) {
      const k = govItem(it);
      if (k) inventory[k] = (inventory[k] ?? 0) + it.count;
    }
    const { armor, toughness } = armorOf(slots);
    // угрозы
    const ey = p.y + GOV.eyeHeight;
    const threats = [];
    const swell = new Map();
    for (const id in bot.entities) {
      const m = bot.entities[id];
      if (!m || m === e || !m.position || m.isValid === false) continue;
      const kind = this.kindOf(m);
      if (!kind) continue;
      const q = m.position;
      if (Math.hypot(q.x - p.x, q.z - p.z) > ADAPTER.radius) continue;
      const md = m.metadata ?? [];
      const hp = md[this.metaIndex(m.name, "health")];
      const h = m.height ?? THREATS[kind].height ?? 1.8;
      const t = { id: m.id, kind, x: q.x, y: q.y, z: q.z, hp: typeof hp === "number" ? hp : 20, fuse: 0, los: clearLine(this.terrain, q.x, q.y + 0.85 * h, q.z, p.x, ey, p.z) };
      if (kind === "creeper") {
        const dir = md[this.metaIndex("creeper", "swell_dir")] ?? -1;
        const prev = this.swell.get(m.id);
        const s = prev == null ? (dir > 0 ? 1 : 0) : Math.max(0, Math.min(THREATS.creeper.fuse, prev + (dir > 0 ? 1 : -1)));
        swell.set(m.id, s);
        t.fuse = s;
        if (truthy(md[this.metaIndex("creeper", "is_powered")])) t.power = 2 * THREATS.creeper.explosive;
      }
      threats.push(t);
    }
    this.swell = swell;
    const held = govItem(bot.heldItem);
    return {
      tick: this.t,
      difficulty: bot.game?.difficulty ?? "hard",
      player: {
        x: p.x,
        y: p.y,
        z: p.z,
        vx: e.velocity.x,
        vy: climbing ? Math.max(vy, -0.1) : vy,
        vz: e.velocity.z,
        onGround: !!e.onGround,
        fallDistance: this.fall,
        hp: bot.health,
        absorption: typeof absorption === "number" ? absorption : 0,
        food: bot.food,
        saturation: bot.foodSaturation,
        armor,
        toughness,
        fireTicks: this.fire,
        inLava: !!e.isInLava,
        inWater: !!e.isInWater,
        effects,
        offhand: govItem(slots[45]),
        using: this.using?.item ?? (bot.usingHeldItem && EDIBLE.has(held) ? held : null), // чужая еда — по флагу клиента
        width: 0.6,
      },
      inventory,
      threats,
      terrain: this.terrain,
    };
  }

  // ------------------------------------------------------------------ тик

  /** Управление и взгляд бота сейчас. */
  readControls() {
    const bot = this.bot;
    const c = {};
    for (const k of CONTROLS) c[k] = !!bot.controlState?.[k];
    c.yaw = bot.entity.yaw;
    c.pitch = bot.entity.pitch;
    return c;
  }

  /** Охрана: предложение — намерение планировщика (если после адаптера управление не переписывали — прежнее). */
  readIntent() {
    const bot = this.bot;
    const raw = this.readControls();
    const w = this.written;
    if (!w || CONTROLS.some((k) => raw[k] !== w[k]) || raw.yaw !== w.yaw || raw.pitch !== w.pitch) this.intent = raw;
    const it = this.intent;
    const prop = { move: keysToMove(it, it.yaw), sprint: it.sprint, sneak: it.sneak, jump: it.jump };
    const d = bot.targetDigBlock;
    if (d && !this.mining) prop.dig = { x: d.position.x, y: d.position.y, z: d.position.z };
    if (bot.usingHeldItem && !this.using) {
      const k = govItem(bot.heldItem);
      if (EDIBLE.has(k)) prop.eat = k;
    }
    return prop;
  }

  record(ms) {
    const s = this.stats;
    this.samples[s.ticks % this.samples.length] = ms;
    s.ticks++;
    s.reviewMs += ms;
    if (ms > s.maxMs) s.maxMs = ms;
    if (ms > 2) s.over2ms++;
  }

  /**
   * Время за последнее окно: {n, mean, p50, p99, max} (мс). kind: "review" — только Governor.review,
   * "tick" — весь тик адаптера (снимок, review, применение).
   */
  timing(kind = "review") {
    const buf = kind === "tick" ? this.tickSamples : this.samples;
    const n = Math.min(this.stats.ticks, buf.length);
    const a = Array.from(buf.subarray(0, n)).sort((x, y) => x - y);
    const q = (f) => (n ? a[Math.min(n - 1, Math.floor(f * n))] : 0);
    return { n, mean: n ? a.reduce((x, y) => x + y, 0) / n : 0, p50: q(0.5), p99: q(0.99), max: n ? a[n - 1] : 0 };
  }

  /** Тик (physicsTick): снимок → предложение → review (замер) → действие. */
  tick() {
    let out = null;
    try {
      const tick0 = performance.now();
      if (this.placeDelay > 0) this.placeDelay--;
      if (this.attackCd > 0) this.attackCd--;
      const snap = this.snapshot();
      const ts = performance.now();
      const proposal = this.guard ? this.readIntent() : (this.propose(snap, this.bot) ?? {});
      const t0 = performance.now();
      out = this.gov.review(proposal, snap);
      const t1 = performance.now();
      if (!this.guard) this.apply(out.action, null);
      else if (out.override || out.vetoes.length || out.merged.length) {
        this.stats.interventions++;
        this.apply(out.action, proposal);
      } else this.release();
      // весь тик без времени планировщика (propose в ведущем режиме — не часть Governor)
      this.tickSamples[this.stats.ticks % this.tickSamples.length] = ts - tick0 + (performance.now() - t0);
      this.record(t1 - t0);
      this.last = out;
      this.onReview?.(out, snap);
    } catch (err) {
      this.stats.errors++;
      this.lastError = err;
      // сбой: в ведущем режиме — стоять (безопаснее, чем держать прошлые клавиши), в охране — отдать управление
      try {
        if (this.guard) this.release();
        else this.bot.clearControlStates();
      } catch {
        // бот мог уже отключиться
      }
    }
    this.t++;
    return out;
  }

  /**
   * Исполнение действия Governor. base — предложение (охрана): совпадающие с ним части не трогаются.
   */
  apply(a, base) {
    const bot = this.bot;
    const guard = !!base;
    if (guard && this.savedSlot == null) this.savedSlot = bot.quickBarSlot;
    // рука: еда держится тиками; ведро и блок — после пакета позиции; копание — если рука свободна
    if (!guard || a.eat !== base.eat) this.applyEat(a.eat ?? null);
    const busy = !!this.using;
    const aimed = !!a.use && !busy && this.applyUse(a.use);
    const placing = !!a.place && !busy && !a.use && this.applyPlace(a.place);
    if (!guard || aimed || !sameMove(a.move, base.move) || !!a.sprint !== !!base.sprint || !!a.sneak !== !!base.sneak || !!a.jump !== !!base.jump) this.applyMove(a, aimed);
    const dig = a.dig && !busy && !aimed && !placing ? a.dig : null;
    if (!guard || !sameCell(dig, base.dig) || this.mining) this.applyDig(dig);
    if (a.attack != null && !busy) this.applyAttack(a.attack);
    if (a.equip?.offhand) this.applyEquip(a.equip.offhand);
    this.written = this.readControls();
  }

  /** Охрана: вмешательство кончилось — вернуть управление, взгляд и руку намерению планировщика. */
  release() {
    const bot = this.bot;
    if (this.mining) {
      if (bot.targetDigBlock) bot.stopDigging();
      this.mining = null;
    }
    if (this.using) {
      bot.deactivateItem();
      this.using = null;
    }
    if (this.written && this.intent) {
      const it = this.intent;
      for (const k of CONTROLS) bot.setControlState(k, it[k]);
      bot.look(it.yaw, it.pitch, true);
    }
    if (this.savedSlot != null && bot.quickBarSlot !== this.savedSlot) bot.setQuickBarSlot(this.savedSlot);
    this.savedSlot = null;
    this.written = null;
    this.duty = 0;
  }

  /** Повернуть взгляд (yaw, pitch Mineflayer) кратчайшим путём. */
  look(yaw, pitch) {
    const e = this.bot.entity;
    this.bot.look(e.yaw + wrap(yaw - e.yaw), pitch, true);
  }

  applyMove(a, aimed) {
    const bot = this.bot;
    const e = bot.entity;
    const mv = a.move ?? ZERO;
    const len = Math.hypot(mv.x, mv.z);
    let press = false;
    if (len > 1e-6) {
      // клавиши двоичные: длина ввода и замедление при еде — доля тиков с нажатием (дельта-сигма)
      this.duty += Math.min(1, len) * (this.using ? ADAPTER.useSlow : 1);
      if (this.duty >= 0.5) {
        press = true;
        this.duty -= 1;
      }
    } else this.duty = 0;
    let keys = NO_KEYS;
    if (len > 1e-6 && !aimed) {
      this.look(Math.PI - yawAlong(mv.x, mv.z) * DEG, e.pitch);
      if (press) keys = FORWARD;
    } else if (press) keys = moveKeys(mv.x, mv.z, (Math.PI - e.yaw) / DEG);
    for (const k of DIRS) bot.setControlState(k, keys[k]);
    bot.setControlState("sneak", !!a.sneak);
    bot.setControlState("sprint", !!a.sprint && keys.forward && !a.sneak && !this.using && (bot.food ?? 20) > 6);
    bot.setControlState("jump", !!a.jump);
  }

  /** Держать в руке предмет Governor name (хотбар — сразу; иначе equip, готово с одного из следующих тиков). */
  hold(name) {
    const bot = this.bot;
    const match = name === "cobblestone" ? (it) => !!it && isScaffold(it.name) : (it) => !!it && govItem(it) === name;
    if (match(bot.heldItem)) return true;
    let best = -1;
    let rank = Infinity;
    for (let i = 0; i < 9; i++) {
      const it = bot.inventory.slots[36 + i];
      if (!match(it)) continue;
      const r = name === "cobblestone" ? scaffoldRank(it.name) : 0;
      if (r < rank) {
        rank = r;
        best = i;
      }
    }
    if (best >= 0) {
      bot.setQuickBarSlot(best);
      return true;
    }
    const it = bot.inventory.items().find(match);
    return it ? this.equipHand(it) : false;
  }

  /** Держать конкретный предмет (инструмент). */
  holdItem(item) {
    const bot = this.bot;
    if (bot.heldItem === item || (bot.heldItem && bot.heldItem.slot === item.slot)) return true;
    if (item.slot >= 36 && item.slot <= 44) {
      bot.setQuickBarSlot(item.slot - 36);
      return true;
    }
    return this.equipHand(item);
  }

  equipHand(item) {
    if (this.equipping) return false;
    this.equipping = true;
    const done = () => {
      this.equipping = false;
    };
    this.bot.equip(item, "hand").then(done, done);
    return false;
  }

  applyEat(name) {
    const bot = this.bot;
    const u = this.using;
    if (u && (u.item !== name || this.t - u.t0 > ADAPTER.eatTimeout)) {
      bot.deactivateItem();
      this.using = null;
    }
    if (!name) {
      // вето: планировщик ест под ударом
      if (!u && bot.usingHeldItem && EDIBLE.has(govItem(bot.heldItem))) bot.deactivateItem();
      return;
    }
    if (this.using) return; // ест (съеденное снято в snapshot)
    if (!this.hold(name)) return;
    if (this.mining || bot.targetDigBlock) {
      bot.stopDigging();
      this.mining = null;
    }
    bot.activateItem();
    this.using = { item: name, count: this.count(name), t0: this.t };
  }

  /** Ведро: взгляд в точку на грани опоры (или поверхности воды) и activateItem после пакета позиции. */
  applyUse(u) {
    if (this.placeDelay > 0) return false;
    const bot = this.bot;
    const e = bot.entity;
    const p = e.position;
    const eye = p.y + (e.eyeHeight ?? GOV.eyeHeight);
    const aim = bucketAim(this.terrain, p.x, eye, p.z, u.x, u.y, u.z, { fill: u.item === "water_bucket", reach: ADAPTER.reach });
    if (!aim) return false;
    const dx = aim.x - p.x;
    const dy = aim.y - eye;
    const dz = aim.z - p.z;
    const g = Math.hypot(dx, dz);
    this.look(g > 1e-6 ? Math.atan2(-dx, -dz) : e.yaw, Math.atan2(dy, g));
    if (this.mining || bot.targetDigBlock) {
      bot.stopDigging();
      this.mining = null;
    }
    this.defer(() => {
      if (!this.hold(u.item)) return;
      bot.activateItem();
      this.placeDelay = ADAPTER.placeDelay;
    });
    return true;
  }

  /** Блок: клик по грани твёрдого соседа клетки (низ, бока, верх), блок в руку — после пакета позиции. */
  applyPlace(c) {
    if (this.placeDelay > 0) return false;
    const bot = this.bot;
    for (const [dx, dy, dz] of SUPPORT) {
      if ((this.code(c.x + dx, c.y + dy, c.z + dz) & 7) !== SOLID) continue;
      const ref = bot.blockAt(new this.V(c.x + dx, c.y + dy, c.z + dz));
      if (!ref) continue;
      const face = new this.V(-dx, -dy, -dz);
      if (this.mining || bot.targetDigBlock) {
        bot.stopDigging();
        this.mining = null;
      }
      this.defer(() => {
        if (!this.hold("cobblestone")) return;
        bot._placeBlockWithOptions(ref, face, { swingArm: "right", forceLook: "ignore" }).catch(() => {});
        this.placeDelay = ADAPTER.placeDelay;
      });
      return true;
    }
    return false;
  }

  /** Копание: новая цель — лучший инструмент и bot.dig (без поворота головы); снятая — stopDigging. */
  applyDig(d) {
    const bot = this.bot;
    if (this.mining && !bot.targetDigBlock) this.mining = null; // закончено или прервано
    if (!d) {
      if (bot.targetDigBlock) bot.stopDigging();
      this.mining = null;
      return;
    }
    if (sameCell(this.mining, d)) return;
    if ((this.code(d.x, d.y, d.z) & 7) !== SOLID) return;
    const block = bot.blockAt(new this.V(d.x, d.y, d.z));
    if (!block) return;
    const tool = this.bestTool(block);
    if (!Number.isFinite(tool.ms)) return;
    if (tool.item && !this.holdItem(tool.item)) return; // инструмент ещё не в руке
    if (bot.targetDigBlock) bot.stopDigging();
    this.mining = { x: d.x, y: d.y, z: d.z };
    bot.dig(block, "ignore").catch(() => {});
  }

  /** Удар: цель в досягаемости (бокс в 3 блоках от глаз), откат меча. */
  applyAttack(id) {
    if (this.attackCd > 0) return;
    const bot = this.bot;
    const m = bot.entities[id];
    if (!m?.position) return;
    const p = bot.entity.position;
    const eye = p.y + (bot.entity.eyeHeight ?? GOV.eyeHeight);
    const hw = (m.width ?? 0.6) / 2;
    const q = m.position;
    const cx = Math.max(q.x - hw, Math.min(p.x, q.x + hw));
    const cy = Math.max(q.y, Math.min(eye, q.y + (m.height ?? 1.8)));
    const cz = Math.max(q.z - hw, Math.min(p.z, q.z + hw));
    if (Math.hypot(cx - p.x, cy - eye, cz - p.z) > ADAPTER.hitReach) return;
    this.attackCd = ADAPTER.attackTicks;
    this.defer(() => bot.attack(m));
  }

  applyEquip(name) {
    const bot = this.bot;
    if (this.equipping || govItem(bot.inventory.slots[45]) === name) return;
    const it = bot.inventory.items().find((x) => govItem(x) === name);
    if (!it) return;
    this.equipping = true;
    const done = () => {
      this.equipping = false;
    };
    bot.equip(it, "off-hand").then(done, done);
  }
}
