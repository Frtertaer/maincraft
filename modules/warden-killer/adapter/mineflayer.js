/**
 * Адаптер Mineflayer для контроллера Вардена (Система B — чистая математика: без LLM, без сети, без часов).
 *
 * Мир: снимок области вокруг бота и Вардена → World (voxel.js). Класс блока определяется один раз на stateId
 * (имя и форма — через bot.blockAt) и кешируется; дальше снимок держится по событиям blockUpdate.
 * Наблюдение — в формате симулятора (sim.js observe()) в локальных координатах снимка; действия контроллера
 * переводятся в управление Mineflayer. Тик — событие physicsTick (20 TPS): наблюдение → controller.tick →
 * действия; время тика контроллера копится в stats и гистограмме (timing(); бюджет Системы B < 2 мс).
 * Адаптер не тянет симулятор: прогрев JIT передаётся функцией (o.warmup), высокоуровневый вход для агента —
 * ../tactic/index.js (WardenTactic).
 *
 * Соглашения (проверяются тестом на SimBot — моке Mineflayer поверх симулятора):
 *   взгляд: yaw Mineflayer = π − yaw°·π/180, pitch = −pitch°·π/180 (контроллер — в градусах Minecraft);
 *   ходьба: направление в мире раскладывается на «вперёд» F = (−sin θ, cos θ) и «влево» L = (cos θ, sin θ);
 *     без прицеливания бот смотрит по ходу (направление точное), при прицеливании — WASD относительно взгляда
 *     с шагом 45° (как у игрока с клавиатурой); клавиши двоичные, поэтому длина ввода < 1 (точное подруливание
 *     steer) — это доля тиков с нажатием (дельта-сигма); замедление при использовании предмета (×0.2), которого нет
 *     в физике Mineflayer, — тоже долей тиков, как у ванильного клиента;
 *   выстрел, бросок, установка блока: пакет уходит после пакета позиции и взгляда этого тика (queueMicrotask:
 *     Mineflayer отправляет его сразу после обработчиков physicsTick) — сервер видит уже новый взгляд и позицию;
 *     нужный предмет берётся в руку в той же микрозадаче, перед пакетом (несколько действий за тик не путают руку);
 *   предметы 1.21.1 — компоненты: зачарования {enchantments: [{id, level}]} (имя по bot.registry), зелья
 *     potion_contents.potionId;
 *   метаданные 1.21.1: поза — индекс 6, здоровье — 9, гнев Вардена — 16; события сущности: 61 — щелчок
 *     щупалец (Варден принял вибрацию), 62 — заряд звукового удара.
 */
import { World, AIR, DEEPSLATE, BRICKS, WOOL, COBBLED, BEDROCK, SCULK, SHRIEKER, pointBlockDist, blockTargetable } from "../src/voxel.js";
import { WardenController } from "../src/controller.js";
import { ARMOR_TIERS, PLAYER } from "../src/mechanics.js";
import { enchantList, fixDigTime, itemComponent as component } from "./dig-fix.js";

const DEG = Math.PI / 180;
/** Индексы метаданных сущностей 1.21.1. */
export const META = Object.freeze({ pose: 6, health: 9, wardenAnger: 16 });
/** Порядок Pose 1.21.1 → позы симулятора (остальные — "standing"). */
const POSES = { 11: "roaring", 12: "sniffing", 13: "emerging", 14: "digging" };
const POSE_NAMES = new Set(["roaring", "sniffing", "emerging", "digging"]);

/** Поза Вардена по значению метаданных (порядковый номер Pose или имя): roaring, sniffing, emerging, digging, standing. */
export function poseOf(v) {
  if (typeof v === "string") {
    const n = v.toLowerCase();
    return POSE_NAMES.has(n) ? n : "standing";
  }
  return POSES[v] ?? "standing";
}
/** События сущности Вардена. */
export const ENTITY_EVENT = Object.freeze({ tendrils: 61, sonicCharge: 62 });
/** Порог проекции на «вперёд»/«влево» для WASD: sin 22.5° — восемь направлений. */
const KEY_THRESHOLD = Math.sin(22.5 * DEG);
/** Гистограмма времени тика контроллера: корзины по 10 мкс до 20 мс, последняя — всё дольше. */
const HIST_BINS = 2000;
const HIST_PER_MS = 100;

const BRICK_NAMES = new Set([
  "deepslate_bricks",
  "cracked_deepslate_bricks",
  "deepslate_tiles",
  "cracked_deepslate_tiles",
  "polished_deepslate",
  "chiseled_deepslate",
]);

/**
 * Класс блока симулятора по имени, форме столкновений (shapes: [[x0,y0,z0,x1,y1,z1], ...]) и твёрдости.
 * Воздух и всё без столкновений — AIR; шерсть любого цвета — WOOL; неразрушимое — BEDROCK; глубинный сланец
 * и кирпич/плитка из него — свои классы; прочие блоки с высотой формы ≥ 0.75 — DEEPSLATE (твёрдый, кирка),
 * ниже — AIR (ковры, свечи, датчики: по ним ходят как по полу клетки ниже). null (чанк не загружен) — BEDROCK.
 */
export function blockType(info) {
  if (!info) return BEDROCK;
  const n = info.name;
  if (n === "air" || n === "cave_air" || n === "void_air") return AIR;
  if (n === "sculk_shrieker") return SHRIEKER;
  if (n.endsWith("_wool")) return WOOL;
  if (n === "bedrock" || n === "reinforced_deepslate" || n === "barrier" || (info.hardness != null && (info.hardness < 0 || info.hardness > 20))) return BEDROCK;
  if (n === "sculk") return SCULK;
  if (n === "cobbled_deepslate") return COBBLED;
  if (n === "deepslate") return DEEPSLATE;
  if (BRICK_NAMES.has(n)) return BRICKS;
  let h = 0;
  for (const s of info.shapes ?? []) h = Math.max(h, s[4]);
  return h >= 0.75 ? DEEPSLATE : AIR;
}

const SIM_ITEMS = new Set(["arrow", "snowball", "cobbled_deepslate", "deepslate_bricks", "bread", "golden_carrot", "golden_apple", "enchanted_golden_apple", "totem_of_undying"]);
/** Зелья симулятора по id реестра зелий 1.21.1 (potion_contents.potionId): 25 strong_healing, 33 strong_regeneration, 40/41 slow_falling. */
export const POTION_IDS = Object.freeze({ 25: "potion_healing_2", 33: "potion_regeneration_2", 40: "potion_slow_falling", 41: "potion_slow_falling" });

/** Имя предмета в инвентаре симулятора (null — бою не нужен). */
export function simItem(item) {
  if (!item) return null;
  const n = item.name;
  if (n.endsWith("_wool")) return "wool";
  if (n === "cooked_beef") return "steak";
  if (n === "potion") return POTION_IDS[component(item, "potion_contents")?.data?.potionId] ?? null;
  return SIM_ITEMS.has(n) ? n : null;
}

/**
 * Уровень зачарования name. 1.20.5+: компонент enchantments {enchantments: [{id, level}]}, имя — по реестру бота
 * (у ванильного сервера id по алфавиту, как в minecraft-data); иначе item.enchants [{name, lvl}] (dig-fix.js).
 */
export function enchantLevel(item, name, registry) {
  for (const e of enchantList(item, registry)) if (e.name === name || e.name === `minecraft:${name}`) return e.lvl ?? 0;
  return 0;
}

const PICK_TIERS = ["wooden", "golden", "stone", "iron", "diamond", "netherite"];
const ARMOR_NAMES = ["iron", "diamond", "netherite"];

/** Счёт предметов инвентаря по именам симулятора (основной инвентарь, хотбар и вторая рука). */
export function countInventory(bot) {
  const inv = {};
  const add = (it) => {
    const k = simItem(it);
    if (k) inv[k] = (inv[k] ?? 0) + it.count;
  };
  for (const it of bot.inventory.items()) add(it);
  add(bot.inventory.slots[45]);
  return inv;
}

/** Экипировка в формате loadout.js: лук, кирка (null — нет), броня (слоты 5–8), тотемы, предметы. */
export function readLoadout(bot) {
  const reg = bot.registry;
  const items = bot.inventory.items();
  const bow = items.find((it) => it.name === "bow");
  let pick = null;
  for (const it of items) {
    if (!it.name.endsWith("_pickaxe")) continue;
    const tier = it.name.slice(0, -"_pickaxe".length);
    if (!pick || PICK_TIERS.indexOf(tier) > PICK_TIERS.indexOf(pick.tier)) pick = { tier, efficiency: enchantLevel(it, "efficiency", reg) };
  }
  const armorSlots = [5, 6, 7, 8].map((i) => bot.inventory.slots[i]);
  const chest = armorSlots[1]?.name ?? "";
  const armorName = ARMOR_NAMES.find((m) => chest.startsWith(m)) ?? "iron";
  const inv = countInventory(bot);
  const totems = inv.totem_of_undying ?? 0;
  delete inv.totem_of_undying;
  return {
    tier: armorName === "netherite" ? "T2" : armorName === "diamond" ? "T1" : "T0",
    armorName,
    armor: ARMOR_TIERS[armorName],
    protection: armorSlots.reduce((s, it) => s + enchantLevel(it, "protection", reg), 0),
    featherFalling: enchantLevel(armorSlots[3], "feather_falling", reg),
    bow: { power: enchantLevel(bow, "power", reg), infinity: enchantLevel(bow, "infinity", reg) > 0 },
    pickaxe: pick, // null — кирки нет: планировщик считает камень рукой, адаптер не копает киркой
    totems,
    items: inv,
  };
}

/** Направление «по ходу»: yaw° Minecraft, при котором «вперёд» = (mx, mz). */
export function yawAlong(mx, mz) {
  return Math.atan2(-mx, mz) / DEG;
}

/**
 * Клавиши для движения в мире (mx, mz) при взгляде yaw°: {forward, back, left, right}.
 * Проекции на F = (−sin θ, cos θ) и L = (cos θ, sin θ), нормированные, против порога sin 22.5°.
 */
export function moveKeys(mx, mz, yawDeg) {
  const t = yawDeg * DEG;
  const f = -Math.sin(t) * mx + Math.cos(t) * mz;
  const l = Math.cos(t) * mx + Math.sin(t) * mz;
  const n = Math.hypot(f, l);
  if (n < 1e-9) return { forward: false, back: false, left: false, right: false };
  return { forward: f / n > KEY_THRESHOLD, back: f / n < -KEY_THRESHOLD, left: l / n > KEY_THRESHOLD, right: l / n < -KEY_THRESHOLD };
}

/** Опора для установки блока в клетку (x, y, z) мира w: смещение к твёрдому соседу (как sim.tryPlace). */
const SUPPORT = [
  [0, -1, 0],
  [0, 1, 0],
  [1, 0, 0],
  [-1, 0, 0],
  [0, 0, 1],
  [0, 0, -1],
];

export class WardenAdapter {
  /**
   * @param {object} bot бот Mineflayer (или совместимый мок)
   * @param {object} [o]
   * @param {object} [o.params] параметры тактики (веса — weights.js)
   * @param {number[]} [o.size] размер снимка [sx, sy, sz]: должен вмещать скалу, в которую копается тоннель, и
   *   высоту столба — обрезанный снимок (за краем — бедрок) отсекает лучшие позиции (96×48×96 терял 0.2–0.4% боёв)
   * @param {number} [o.below] сколько блоков снимка ниже ног бота/Вардена
   * @param {(params: object) => void} [o.warmup] прогрев JIT перед боем, синхронно в start() (например,
   *   эпизоды симулятора: src/warmup.js); лучше прогреть заранее — WardenTactic.prepare()
   * @param {object} [o.warden] сущность Вардена (по умолчанию — ближайшая)
   * @param {new (first: object, params: object) => {tick: Function}} [o.Controller] кто принимает решения: модуль на
   *   JS или он же на Rust (WasmWardenController из ../wasm/controller.js)
   */
  constructor(bot, { params = {}, size = [128, 64, 128], below = 12, warmup = null, warden = null, Controller = WardenController } = {}) {
    this.bot = bot;
    this.params = params;
    this.Controller = Controller;
    this.size = size;
    this.below = below;
    this.warmup = warmup;
    this.wardenEntity = warden;
    this.t = 0;
    this.ctl = null;
    this.world = null;
    this.origin = [0, 0, 0];
    this.types = new Map(); // stateId → класс блока
    this.using = null;
    this.usingCount = 0;
    this.mining = null;
    this.placeDelay = 0;
    this.throwDelay = 0;
    this.digDelay = 0; // destroyDelay ванильного клиента: 5 тиков между сломанными блоками (как sim.stepDig)
    this.duty = 0; // накопитель дельта-сигмы: доля тиков с нажатыми клавишами
    this.yawDeg = 0;
    this.pitchDeg = 0;
    this.heardTick = -1;
    this.chargeTick = -1;
    this.wPrev = null;
    this.wVel = [0, 0, 0];
    this.stats = { ticks: 0, totalMs: 0, maxMs: 0, over2ms: 0, errors: 0, digFails: 0 };
    this.hist = new Uint32Array(HIST_BINS + 1);
    this.lastError = null;
    this.lastDigError = null; // последний отказ bot.dig() (кроме отмены "Digging aborted")
    this.restoreDig = null; // откат fixDigTime
    this.onTick = () => this.tick();
    this.onStatus = (p) => this.entityStatus(p);
    this.onBlock = (oldB, newB) => this.blockUpdate(oldB, newB);
  }

  findWarden() {
    const me = this.bot.entity.position;
    let best = null;
    for (const e of Object.values(this.bot.entities)) {
      if (e.name !== "warden") continue;
      if (!best || e.position.distanceTo(me) < best.position.distanceTo(me)) best = e;
    }
    return best;
  }

  /** Класс блока по stateId (кеш; форма и имя — через bot.blockAt в точке pos). */
  typeAt(pos) {
    const bot = this.bot;
    const sid = bot.world.getBlockStateId(pos);
    if (sid === undefined || sid === null) return BEDROCK;
    let t = this.types.get(sid);
    if (t === undefined) {
      const b = bot.blockAt(pos);
      t = blockType(b && { name: b.name, shapes: b.shapes, hardness: b.hardness });
      this.types.set(sid, t);
    }
    return t;
  }

  /** Снимок области: начало — по минимуму ног бота и Вардена; незагруженные столбцы чанков — BEDROCK. */
  snapshot(wardenPos) {
    const bot = this.bot;
    const p = bot.entity.position;
    const [sx, sy, sz] = this.size;
    const ox = Math.floor((p.x + wardenPos.x) / 2) - (sx >> 1);
    const oz = Math.floor((p.z + wardenPos.z) / 2) - (sz >> 1);
    const oy = Math.floor(Math.min(p.y, wardenPos.y)) - this.below;
    this.origin = [ox, oy, oz];
    const w = new World(sx, sy, sz);
    const V = p.constructor;
    const pos = new V(0, 0, 0);
    const loaded = new Map();
    let unloaded = 0;
    for (let z = 0; z < sz; z++) {
      for (let x = 0; x < sx; x++) {
        const wx = ox + x;
        const wz = oz + z;
        const ck = `${wx >> 4},${wz >> 4}`;
        let ok = loaded.get(ck);
        if (ok === undefined) {
          ok = !bot.world.getColumnAt || !!bot.world.getColumnAt(new V(wx, 0, wz));
          loaded.set(ck, ok);
          if (!ok) unloaded++;
        }
        for (let y = 0; y < sy; y++) {
          if (!ok) {
            w.cells[w.idx(x, y, z)] = BEDROCK;
            continue;
          }
          pos.x = wx;
          pos.y = oy + y;
          pos.z = wz;
          w.cells[w.idx(x, y, z)] = this.typeAt(pos);
        }
      }
    }
    this.world = w;
    this.snapshotInfo = { origin: [ox, oy, oz], size: [sx, sy, sz], chunks: loaded.size, unloadedChunks: unloaded };
    // визжащий датчик ближе всего к Вардену (у симулятора — место появления)
    let best = null;
    let bd = Infinity;
    for (let i = 0; i < w.cells.length; i++) {
      if (w.cells[i] !== SHRIEKER) continue;
      const x = i % sx;
      const z = Math.floor(i / sx) % sz;
      const y = Math.floor(i / (sx * sz));
      const d = (ox + x - wardenPos.x) ** 2 + (oy + y - wardenPos.y) ** 2 + (oz + z - wardenPos.z) ** 2;
      if (d < bd) {
        bd = d;
        best = [x, y, z];
      }
    }
    this.shrieker = best;
    return w;
  }

  /** Подготовка к бою (вне тиков): Варден, снимок, прогрев JIT, сборка мусора, контроллер, подписки. */
  start() {
    const bot = this.bot;
    const W = this.wardenEntity ?? this.findWarden();
    if (!W) throw new Error("WardenAdapter.start: Варден не найден");
    this.wardenEntity = W;
    this.snapshot(W.position);
    this.loadout = readLoadout(bot);
    if (typeof this.warmup === "function") this.warmup(this.params);
    if (typeof globalThis.gc === "function") globalThis.gc();
    this.ctl = new this.Controller(this.observe(), this.params);
    this.restoreDig = fixDigTime(bot); // зачарованная кирка на 1.20.5+ (dig-fix.js); снимается в stop()
    bot.on("physicsTick", this.onTick);
    bot.on("blockUpdate", this.onBlock);
    bot._client.on("entity_status", this.onStatus);
    return this;
  }

  stop() {
    const bot = this.bot;
    bot.removeListener("physicsTick", this.onTick);
    bot.removeListener("blockUpdate", this.onBlock);
    bot._client.removeListener("entity_status", this.onStatus);
    bot.clearControlStates();
    if (this.using) bot.deactivateItem();
    if (this.mining) bot.stopDigging();
    this.restoreDig?.();
    this.restoreDig = null;
    this.using = null;
    this.mining = null;
  }

  /**
   * Та же сущность снова видна клиенту (вышла за дальность отслеживания сервера и вернулась — у Mineflayer это
   * новый объект с тем же id): дальше наблюдение берётся с неё, скорость — заново.
   */
  rebindWarden(entity) {
    this.wardenEntity = entity;
    this.wPrev = null;
    this.wVel = [0, 0, 0];
  }

  /**
   * Время тика контроллера: квантили по гистограмме (верхняя граница корзины 10 мкс), максимум и среднее точно.
   * @returns {{n:number, p50:number|null, p99:number|null, p999:number|null, max:number, mean:number|null, over2ms:number}}
   */
  timing() {
    const s = this.stats;
    const n = s.ticks;
    const q = (p) => {
      if (!n) return null;
      const need = Math.ceil(p * n);
      let acc = 0;
      for (let i = 0; i <= HIST_BINS; i++) {
        acc += this.hist[i];
        if (acc >= need) return i === HIST_BINS ? s.maxMs : Math.min(s.maxMs, (i + 1) / HIST_PER_MS);
      }
      return s.maxMs;
    };
    return { n, p50: q(0.5), p99: q(0.99), p999: q(0.999), max: s.maxMs, mean: n ? s.totalMs / n : null, over2ms: s.over2ms };
  }

  entityStatus(p) {
    if (!this.wardenEntity || p.entityId !== this.wardenEntity.id) return;
    if (p.entityStatus === ENTITY_EVENT.tendrils) this.heardTick = this.t;
    else if (p.entityStatus === ENTITY_EVENT.sonicCharge) this.chargeTick = this.t;
  }

  blockUpdate(oldB, newB) {
    const b = newB ?? oldB;
    if (!b || !this.world) return;
    const [ox, oy, oz] = this.origin;
    const x = b.position.x - ox;
    const y = b.position.y - oy;
    const z = b.position.z - oz;
    if (!this.world.inBounds(x, y, z)) return;
    const t = newB ? blockType({ name: newB.name, shapes: newB.shapes, hardness: newB.hardness }) : AIR;
    if (newB?.stateId !== undefined) this.types.set(newB.stateId, t);
    this.world.set(x, y, z, t);
  }

  observe() {
    const bot = this.bot;
    const e = bot.entity;
    const p = e.position;
    const [ox, oy, oz] = this.origin;
    const sneaking = !!bot.controlState?.sneak;
    const inv = countInventory(bot);
    const W = this.wardenEntity;
    const alive = W.isValid !== false && !!bot.entities[W.id] && (W.metadata?.[META.health] ?? 1) > 0;
    const wp = W.position;
    const md = W.metadata ?? [];
    const pose = md[META.pose];
    return {
      tick: this.t,
      me: {
        x: p.x - ox,
        y: p.y - oy,
        z: p.z - oz,
        vx: e.velocity.x,
        vy: e.velocity.y,
        vz: e.velocity.z,
        onGround: !!e.onGround,
        eyeY: p.y - oy + (sneaking ? PLAYER.crouchEyeHeight : PLAYER.eyeHeight),
        sneaking,
        health: bot.health,
        absorption: 0,
        food: bot.food,
        saturation: bot.foodSaturation,
        effects: {},
        totems: inv.totem_of_undying ?? 0,
        inv,
        using: this.using,
        mining: this.mining,
        placeDelay: this.placeDelay,
        destroyDelay: 0,
        throwDelay: this.throwDelay,
      },
      warden: {
        x: wp.x - ox,
        y: wp.y - oy,
        z: wp.z - oz,
        vx: this.wVel[0],
        vy: this.wVel[1],
        vz: this.wVel[2],
        pose: poseOf(pose),
        anger: md[META.wardenAnger] ?? 0,
        health: md[META.health] ?? 500,
        chargeTick: this.chargeTick,
        heardTick: this.heardTick,
        alive,
      },
      world: this.world,
      difficulty: bot.game?.difficulty ?? "normal",
      loadout: this.loadout,
      shrieker: this.shrieker,
    };
  }

  /** Тик боя (physicsTick): скорость Вардена по смещению, наблюдение, контроллер (замер), действия. */
  tick() {
    const W = this.wardenEntity;
    if (W) {
      const wp = W.position;
      if (this.wPrev) this.wVel = [wp.x - this.wPrev[0], wp.y - this.wPrev[1], wp.z - this.wPrev[2]];
      this.wPrev = [wp.x, wp.y, wp.z];
    }
    if (this.placeDelay > 0) this.placeDelay--;
    if (this.throwDelay > 0) this.throwDelay--;
    let a;
    try {
      const obs = this.observe();
      const t0 = performance.now();
      a = this.ctl.tick(obs) ?? {};
      const ms = performance.now() - t0;
      const s = this.stats;
      s.ticks++;
      s.totalMs += ms;
      if (ms > s.maxMs) s.maxMs = ms;
      if (ms > 2) s.over2ms++;
      this.hist[Math.min(HIST_BINS, Math.floor(ms * HIST_PER_MS))]++;
      this.apply(a);
    } catch (err) {
      this.stats.errors++;
      this.lastError = err;
    }
    this.t++;
    return a;
  }

  /** Держать в руке предмет симулятора name (хотбар — сразу; иначе equip, готово со следующего тика). */
  hold(name) {
    const bot = this.bot;
    const match = (it) => it && (simItem(it) === name || it.name === name);
    if (match(bot.heldItem)) return true;
    for (let i = 0; i < 9; i++) {
      if (match(bot.inventory.slots[36 + i])) {
        bot.setQuickBarSlot(i);
        return true;
      }
    }
    const it = bot.inventory.items().find(match);
    if (it) bot.equip(it, "hand").catch(() => {});
    return false;
  }

  apply(a) {
    const bot = this.bot;
    const sneakPrev = !!bot.controlState?.sneak; // копание проверяет досягаемость до шага движения, как sim.step
    if (a.yaw !== undefined) this.yawDeg = a.yaw;
    if (a.pitch !== undefined) this.pitchDeg = a.pitch;
    const mv = a.move;
    const moving = !!mv && Math.hypot(mv[0], mv[1]) > 1e-6;
    const aiming = a.use === "bow" || !!a.release || !!a.throwSnowball;
    const lookYaw = moving && !aiming && a.yaw === undefined ? yawAlong(mv[0], mv[1]) : this.yawDeg;
    bot.look(Math.PI - lookYaw * DEG, -this.pitchDeg * DEG, true);
    this.applyUse(a);
    // клавиши двоичные: длина ввода (и ×0.2 при использовании предмета) — доля тиков с нажатием
    let press = false;
    if (moving) {
      this.duty += Math.min(1, Math.hypot(mv[0], mv[1])) * (this.using ? PLAYER.usingItemMultiplier : 1);
      if (this.duty >= 0.5) {
        press = true;
        this.duty -= 1;
      }
    } else this.duty = 0;
    const keys = press ? moveKeys(mv[0], mv[1], lookYaw) : { forward: false, back: false, left: false, right: false };
    for (const k of ["forward", "back", "left", "right"]) bot.setControlState(k, keys[k]);
    bot.setControlState("sneak", !!a.sneak);
    bot.setControlState("sprint", !!a.sprint && keys.forward && !a.sneak && !this.using);
    bot.setControlState("jump", !!a.jump);
    if (a.throwSnowball && this.throwDelay === 0 && !this.using && (countInventory(bot).snowball ?? 0) > 0) {
      queueMicrotask(() => {
        if (!this.hold("snowball")) return;
        bot.activateItem();
        this.throwDelay = PLAYER.placeCooldown;
      });
    }
    if (a.place && this.placeDelay === 0 && !this.using) this.place(a.place);
    this.applyDig(a.dig, sneakPrev);
  }

  /** Использование: лук (натяжка, отпускание), еда и зелья (держать до конца, как sim.stepUse). */
  applyUse(a) {
    const bot = this.bot;
    const want = a.use ?? null;
    const u = this.using;
    if (u && want !== u.key && !(u.kind === "bow" && a.release)) {
      bot.deactivateItem();
      this.using = null;
    }
    if (this.using) {
      const cur = this.using;
      if (cur.kind === "bow") {
        if (a.release) {
          queueMicrotask(() => bot.deactivateItem());
          this.using = null;
          return;
        }
        cur.ticks++;
        return;
      }
      cur.ticks++;
      const left = countInventory(bot)[cur.item] ?? 0;
      if (left < this.usingCount) this.using = null; // съедено/выпито (сервер подтвердил)
      return;
    }
    if (!want) return;
    if (want === "bow") {
      if (!((countInventory(bot).arrow ?? 0) > 0) || !this.hold("bow")) return;
      bot.activateItem();
      this.using = { key: want, kind: "bow", ticks: 0 };
      return;
    }
    const [kind, item] = want.split(":");
    if (!this.hold(item)) return;
    bot.activateItem();
    this.usingCount = countInventory(bot)[item] ?? 0;
    this.using = { key: want, kind, item, ticks: 0 };
  }

  /** Установка блока item в локальную клетку: опора — твёрдый сосед; предмет в руку и пакет — после позиции этого тика. */
  place({ x, y, z, item }) {
    const bot = this.bot;
    const w = this.world;
    if (!w.inBounds(x, y, z) || w.get(x, y, z) !== AIR) return;
    const [ox, oy, oz] = this.origin;
    const V = bot.entity.position.constructor;
    for (const [dx, dy, dz] of SUPPORT) {
      if (!w.solid(x + dx, y + dy, z + dz)) continue;
      const ref = bot.blockAt(new V(ox + x + dx, oy + y + dy, oz + z + dz));
      if (!ref) continue;
      const face = new V(-dx, -dy, -dz);
      queueMicrotask(() => {
        if (!this.hold(item)) return;
        bot._placeBlockWithOptions(ref, face, { swingArm: "right", forceLook: "ignore" }).catch(() => {});
        this.placeDelay = PLAYER.placeCooldown;
      });
      return;
    }
  }

  /**
   * Клетка (локальные координаты снимка) в досягаемости и видна из глаз бота — как sim.canReach + canTargetBlock
   * (глаза: присед на земле — 1.27, иначе 1.62, как Episode.eyeY).
   */
  canDig(x, y, z, sneaking = !!this.bot.controlState?.sneak) {
    const e = this.bot.entity;
    const p = e.position;
    const [ox, oy, oz] = this.origin;
    const ex = p.x - ox;
    const ez = p.z - oz;
    const ey = p.y - oy + (sneaking && e.onGround ? PLAYER.crouchEyeHeight : PLAYER.eyeHeight);
    return pointBlockDist(ex, ey, ez, x, y, z) <= PLAYER.blockReach && blockTargetable(this.world, ex, ey, ez, x, y, z);
  }

  /**
   * Копание — по правилам sim.stepDig: 5 тиков после сломанного блока (destroyDelay ванильного клиента; у Mineflayer
   * его нет), цель в досягаемости (4.5 от глаз до блока) и видна из глаз; иначе копание не идёт. Без этого быстрая
   * кирка (незерит, эффективность V: 3 тика на сланец) уходила вперёд бота: сервер отклонял далёкие блоки («too far»)
   * и возвращал их, а тоннель контроллера считался готовым. Новая цель — начать (кирка в руке, без поворота головы),
   * снятая цель или использование — остановить.
   */
  applyDig(d, sneaking = !!this.bot.controlState?.sneak) {
    const bot = this.bot;
    if (this.digDelay > 0) {
      this.digDelay--;
      return;
    }
    if (!d || this.using) {
      // как sim.stepDig: использование предмета прерывает копание
      if (this.mining) {
        bot.stopDigging();
        this.mining = null;
      }
      return;
    }
    if (!this.canDig(d.x, d.y, d.z, sneaking)) {
      // как sim.stepDig: вне досягаемости или не видно — прогресс сброшен
      if (this.mining) {
        bot.stopDigging();
        this.mining = null;
      }
      return;
    }
    const pick = this.loadout.pickaxe?.tier;
    // кирка в руке каждый тик: бросок снежка в том же тике мог сменить предмет (сервер считает ломание по руке)
    if (pick && !this.hold(`${pick}_pickaxe`)) return;
    const m = this.mining;
    if (m && m.x === d.x && m.y === d.y && m.z === d.z) return;
    if (m) bot.stopDigging();
    const [ox, oy, oz] = this.origin;
    const V = bot.entity.position.constructor;
    const block = bot.blockAt(new V(ox + d.x, oy + d.y, oz + d.z));
    if (!block) return;
    this.mining = { x: d.x, y: d.y, z: d.z };
    bot.dig(block, "ignore").then(
      () => {
        if (this.mining && this.mining.x === d.x && this.mining.y === d.y && this.mining.z === d.z) this.mining = null;
        this.digDelay = PLAYER.breakDelay;
      },
      (err) => {
        if (this.mining && this.mining.x === d.x && this.mining.y === d.y && this.mining.z === d.z) this.mining = null;
        // отмена (stopDigging) — штатно; остальное (TypeError в digTime, Infinity) — копание не идёт: в статистику
        if (!/aborted/i.test(String(err?.message ?? err))) {
          this.stats.digFails++;
          this.lastDigError = err;
        }
      },
    );
  }
}
