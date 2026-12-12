/**
 * SimBot — бот с интерфейсом Mineflayer поверх детерминированного эпизода симулятора (sim.js): ровно те поля,
 * методы и события, которыми пользуется WardenAdapter. Проверяет адаптер целиком без сервера: перевод действий
 * контроллера в управление Mineflayer и обратно, снимок мира, инвентарь и предметы 1.21.1, события.
 *
 * Поведение — как у Mineflayer 4.x и prismarine-physics:
 *   ввод: forward−back и left−right в базисе взгляда F = (−sin θ, cos θ), L = (cos θ, sin θ), θ = π − yaw;
 *     замедления при использовании предмета в физике Mineflayer нет — у тела симулятора оно отключено;
 *   bot.look(yaw, pitch, true): поворот кратен 0.15° (шаг чувствительности мыши), взгляд уходит в том же тике;
 *   activateItem: лук — натяжка, снежок — бросок, еда и зелья — есть/пить до конца; deactivateItem — выпуск/отмена;
 *   _placeBlockWithOptions(ref, face): блок из руки в клетку ref + face; без предмета в руке — ошибка;
 *   dig(block): ломание до разрушения (промис выполняется, когда клетка стала воздухом), stopDigging — отмена;
 *   equip(item, "hand"): предмет переносится в выбранную ячейку хотбара за EQUIP_TICKS тиков;
 *   события: blockUpdate(old, new) по изменённым клеткам, _client entity_status 61/62 (щупальца, заряд удара);
 *     как у Mineflayer: entityDead (Варден убит — entity_status 3), entityGone (Варден закопался — удалён),
 *     death (бот погиб). Эпизод окончен — последнее состояние Вардена показывается сразу, без задержки lag.
 * Мировые координаты = координаты симулятора + offset (отрицательные — проверка округлений и чанков); Варден
 * (позиция, метаданные, события) виден с задержкой lag тиков, как при пинге. Тик: physicsTick → микрозадачи
 * адаптера (выпуск, бросок, установка) → шаг эпизода → состояние бота, инвентарь, события.
 */
import { EventEmitter } from "node:events";
import { Episode, summarize } from "../src/sim.js";
import { AIR, DEEPSLATE, BRICKS, WOOL, COBBLED, BEDROCK, SCULK, SHRIEKER } from "../src/voxel.js";
import { WardenAdapter } from "./mineflayer.js";

const DEG = Math.PI / 180;
/** Шаг поворота bot.look: 0.15° — 100% чувствительности ванильного клиента. */
const LOOK_STEP = 0.15 * DEG;
/** Тиков до готовности equip (клик окна и подтверждение сервера). */
export const EQUIP_TICKS = 2;
export const WARDEN_ENTITY_ID = 77;
/** Реестр зачарований 1.21.1 (id по алфавиту, как у ванильного сервера и minecraft-data) — нужные адаптеру. */
const ENCHANT_IDS = { efficiency: 8, feather_falling: 9, infinity: 16, power: 25, protection: 27 };
/** id зелий 1.21.1 (potion_contents.potionId). */
const POTION_IDS = { potion_healing_2: 25, potion_regeneration_2: 33, potion_slow_falling: 40 };
/** Поза симулятора → порядковый номер Pose 1.21.1 (метаданные, индекс 6). */
const POSE_IDS = { standing: 0, roaring: 11, sniffing: 12, emerging: 13, digging: 14 };
const FOOD = new Set(["steak", "bread", "golden_carrot", "golden_apple", "enchanted_golden_apple"]);
const ITEM_NAMES = { wool: "white_wool", steak: "cooked_beef", potion_healing_2: "potion", potion_regeneration_2: "potion", potion_slow_falling: "potion" };
const STACK = { snowball: 16, potion_healing_2: 1, potion_regeneration_2: 1, potion_slow_falling: 1, totem_of_undying: 1, bow: 1, pickaxe: 1 };
/** Хотбар по умолчанию; золотые яблоки, стрелы, зелья регенерации — в основном инвентаре (в руку — через equip). */
const HOTBAR = ["bow", "pickaxe", "cobbled_deepslate", "wool", "snowball", "steak", "golden_carrot", "potion_healing_2", null];
const ARMOR = ["helmet", "chestplate", "leggings", "boots"];

/** Вектор с методами Vec3 (vec3), которые нужны адаптеру и SimBot. */
export class Vec3 {
  constructor(x, y, z) {
    this.x = x;
    this.y = y;
    this.z = z;
  }
  distanceTo(o) {
    return Math.hypot(this.x - o.x, this.y - o.y, this.z - o.z);
  }
  plus(o) {
    return new Vec3(this.x + o.x, this.y + o.y, this.z + o.z);
  }
  offset(dx, dy, dz) {
    return new Vec3(this.x + dx, this.y + dy, this.z + dz);
  }
  floored() {
    return new Vec3(Math.floor(this.x), Math.floor(this.y), Math.floor(this.z));
  }
  equals(o) {
    return this.x === o.x && this.y === o.y && this.z === o.z;
  }
  toString() {
    return `(${this.x}, ${this.y}, ${this.z})`;
  }
}

// Состояния блоков: у глубинного сланца три (ось), часть его клеток — туф (другое имя, класс — по форме);
// воздух — air и cave_air. Разные stateId одного класса проверяют кеш адаптера, туф — правило формы blockType.
const FULL = [[0, 0, 0, 1, 1, 1]];
const STATE = {
  air: { stateId: 0, type: 0, name: "air", hardness: 0, shapes: [] },
  caveAir: { stateId: 1, type: 1, name: "cave_air", hardness: 0, shapes: [] },
  deepslate: [0, 1, 2].map((axis) => ({ stateId: 10 + axis, type: 10, name: "deepslate", hardness: 3, shapes: FULL })),
  tuff: { stateId: 13, type: 11, name: "tuff", hardness: 1.5, shapes: FULL },
  [BRICKS]: { stateId: 20, type: 20, name: "deepslate_bricks", hardness: 3.5, shapes: FULL },
  [WOOL]: { stateId: 21, type: 21, name: "white_wool", hardness: 0.8, shapes: FULL },
  [COBBLED]: { stateId: 22, type: 22, name: "cobbled_deepslate", hardness: 3.5, shapes: FULL },
  [BEDROCK]: { stateId: 23, type: 23, name: "bedrock", hardness: -1, shapes: FULL },
  [SCULK]: { stateId: 24, type: 24, name: "sculk", hardness: 0.2, shapes: FULL },
  [SHRIEKER]: { stateId: 25, type: 25, name: "sculk_shrieker", hardness: 3, shapes: [[0, 0, 0, 1, 0.5, 1]] },
};

function stateOf(cls, x, y, z) {
  if (cls === AIR) return (x * 7 + y * 5 + z * 3) % 5 === 0 ? STATE.air : STATE.caveAir;
  if (cls === DEEPSLATE) return (x * 31 + y * 17 + z * 13) % 11 === 0 ? STATE.tuff : STATE.deepslate[(x + z) % 3];
  return STATE[cls];
}

function item(name, count, slot, components = []) {
  return { type: name.length, name, count, slot, components, componentMap: new Map(components.map((c) => [c.type, c])) };
}

const enchants = (list) => [{ type: "enchantments", data: { enchantments: list.filter(([, l]) => l > 0).map(([n, l]) => ({ id: ENCHANT_IDS[n], level: l })), showTooltip: true } }];

export class SimBot extends EventEmitter {
  /**
   * @param {object} o
   * @param {string|number} o.seed сид эпизода
   * @param {string} [o.tier] @param {string} [o.difficulty] @param {number} [o.maxTicks]
   * @param {number} [o.lag] задержка Вардена (позиция, метаданные, события), тиков
   * @param {number[]} [o.offset] сдвиг мира симулятора в мировых координатах
   * @param {(ep: Episode) => void} [o.setup] правка эпизода до первого тика (сценарии тестов)
   * @param {boolean} [o.wardenTriggered] false — Варден сразу стоит (как после /summon)
   */
  constructor({ seed, tier, difficulty, maxTicks = 12000, lag = 0, offset = [-1234, -40, 2345], setup = null, wardenTriggered = true } = {}) {
    super();
    const ep = new Episode({ seed, tier, difficulty, maxTicks, wardenTriggered });
    this.ep = ep;
    setup?.(ep);
    this.lag = lag;
    this.off = offset;
    // физика Mineflayer не замедляет игрока при использовании предмета: у тела симулятора — так же
    const body = ep.body;
    const tickPlayer = body.tickPlayer.bind(body);
    body.tickPlayer = (input) => tickPlayer({ ...input, usingItem: false });
    // изменения блоков за шаг → события blockUpdate
    this.changes = [];
    const w = ep.world;
    const set = w.set.bind(w);
    w.set = (x, y, z, b) => {
      const old = w.get(x, y, z);
      const r = set(x, y, z, b);
      if (r) this.changes.push([x, y, z, old]);
      return r;
    };
    this._client = new EventEmitter();
    this.registry = { enchantments: Object.fromEntries(Object.entries(ENCHANT_IDS).map(([name, id]) => [id, { id, name }])) };
    this.game = { difficulty: ep.difficulty };
    this.controlState = { forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false };
    this.quickBarSlot = 0;
    this.hotbar = HOTBAR.slice();
    this.inventory = { slots: new Array(46).fill(null), items: () => this.inventory.slots.slice(9, 45).filter(Boolean) };
    this.entity = { id: 1, type: "player", position: new Vec3(0, 0, 0), velocity: new Vec3(0, 0, 0), onGround: true, yaw: 0, pitch: 0 };
    this.warden = { id: WARDEN_ENTITY_ID, name: "warden", type: "hostile", position: new Vec3(0, 0, 0), velocity: new Vec3(0, 0, 0), metadata: [], isValid: true };
    this.entities = { [this.entity.id]: this.entity, [WARDEN_ENTITY_ID]: this.warden };
    this.world = { getBlockStateId: (p) => this.stateAt(p)?.stateId, getColumnAt: (p) => (this.columnLoaded(p.x, p.z) ? {} : null) };
    this.useKey = null;
    this.release = false;
    this.throwPending = false;
    this.places = [];
    this.digging = null;
    this.equips = [];
    this.wHist = [];
    this.shown = null;
    this.calls = { activate: [], place: [], dig: 0, stopDigging: 0, equip: 0, extraPlaces: 0, lookTicks: 0 };
    this.tickNo = 0;
    this.isAlive = true;
    this.syncPlayer();
    this.syncInventory();
    this.pushWarden();
    this.showWarden(false);
  }

  get heldItem() {
    return this.inventory.slots[36 + this.quickBarSlot];
  }

  // ---------- мир ----------
  columnLoaded(x, z) {
    const [ox, , oz] = this.off;
    const w = this.ep.world;
    const cx = Math.floor(x) >> 4;
    const cz = Math.floor(z) >> 4;
    return cx >= (ox - 16) >> 4 && cx <= (ox + w.sx + 16) >> 4 && cz >= (oz - 16) >> 4 && cz <= (oz + w.sz + 16) >> 4;
  }

  stateAt(p) {
    if (!this.columnLoaded(p.x, p.z)) return undefined;
    const [ox, oy, oz] = this.off;
    const x = Math.floor(p.x) - ox;
    const y = Math.floor(p.y) - oy;
    const z = Math.floor(p.z) - oz;
    const w = this.ep.world;
    return w.inBounds(x, y, z) ? stateOf(w.get(x, y, z), x, y, z) : STATE[BEDROCK];
  }

  blockAt(p) {
    const s = this.stateAt(p);
    if (!s) return null;
    return { ...s, position: new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)) };
  }

  // ---------- управление ----------
  setControlState(k, v) {
    this.controlState[k] = !!v;
  }

  clearControlStates() {
    for (const k of Object.keys(this.controlState)) this.controlState[k] = false;
  }

  look(yaw, pitch) {
    const e = this.entity;
    e.yaw += Math.round((yaw - e.yaw) / LOOK_STEP) * LOOK_STEP;
    e.pitch += Math.round((pitch - e.pitch) / LOOK_STEP) * LOOK_STEP;
    this.calls.lookTicks++;
    return Promise.resolve();
  }

  setQuickBarSlot(i) {
    this.quickBarSlot = i;
  }

  equip(it, destination) {
    if (destination !== "hand") return Promise.reject(new Error(`SimBot.equip: ${destination} не поддерживается`));
    this.calls.equip++;
    return new Promise((resolve) => this.equips.push({ kind: it.kind, ticks: EQUIP_TICKS, resolve }));
  }

  activateItem() {
    const it = this.heldItem;
    this.calls.activate.push({ tick: this.tickNo, item: it?.kind ?? null });
    if (!it) return;
    const k = it.kind;
    if (k === "bow") this.useKey = "bow";
    else if (k === "snowball") this.throwPending = true;
    else if (FOOD.has(k)) this.useKey = `eat:${k}`;
    else if (k.startsWith("potion_")) this.useKey = `drink:${k}`;
  }

  deactivateItem() {
    if (this.useKey === "bow") this.release = true;
    else this.useKey = null;
  }

  _placeBlockWithOptions(ref, face) {
    const it = this.heldItem;
    if (!it) return Promise.reject(new Error("must be holding an item to place"));
    const d = ref.position.plus(face);
    const [ox, oy, oz] = this.off;
    this.calls.place.push({ tick: this.tickNo, item: it.kind });
    return new Promise((resolve, reject) => this.places.push({ x: d.x - ox, y: d.y - oy, z: d.z - oz, item: it.kind, resolve, reject }));
  }

  dig(block) {
    if (!block) return Promise.reject(new Error("dig was called with an undefined or null block"));
    if (block.hardness < 0) return Promise.reject(new Error(`dig time for ${block.name} is Infinity`));
    if (this.digging) this.stopDigging();
    this.calls.dig++;
    const [ox, oy, oz] = this.off;
    return new Promise((resolve, reject) => {
      this.digging = { x: block.position.x - ox, y: block.position.y - oy, z: block.position.z - oz, resolve, reject };
    });
  }

  stopDigging() {
    const d = this.digging;
    if (!d) return;
    this.digging = null;
    this.calls.stopDigging++;
    d.reject(new Error("Digging aborted"));
  }

  // ---------- тик ----------
  /** Один тик: physicsTick → микрозадачи адаптера → шаг эпизода. Возвращает false, когда эпизод окончен. */
  async tick() {
    if (this.ep.outcome) return false;
    this.tickEquips();
    this.emit("physicsTick");
    await new Promise((r) => setImmediate(r));
    const a = this.action();
    this.changes.length = 0;
    this.ep.step(a);
    this.afterStep(a);
    if (this.ep.outcome && this.wHist.length > 1) {
      // эпизод окончен: подписчики (WardenTactic) видят исход в этом же тике — дальше тиков не будет
      this.wHist = [this.wHist[this.wHist.length - 1]];
      this.showWarden(true);
    }
    this.tickNo++;
    return !this.ep.outcome;
  }

  /** Готовые equip: как Mineflayer — предмет из хотбара просто выбирается, иначе идёт в пустую ячейку хотбара
   * (нет пустой — в выбранную), и она становится выбранной. */
  tickEquips() {
    for (const q of this.equips) {
      if (--q.ticks > 0) continue;
      let j = this.hotbar.indexOf(q.kind);
      if (j < 0 || !this.inventory.slots[36 + j]) {
        if (j >= 0) this.hotbar[j] = null;
        j = this.inventory.slots.slice(36, 45).findIndex((it) => !it);
        if (j < 0) j = this.quickBarSlot;
        this.hotbar[j] = q.kind;
      }
      this.quickBarSlot = j;
      this.syncInventory();
      q.resolve();
    }
    this.equips = this.equips.filter((q) => q.ticks > 0);
  }

  /** Действие симулятора из управления Mineflayer этого тика. */
  action() {
    const c = this.controlState;
    const e = this.entity;
    const f = (c.forward ? 1 : 0) - (c.back ? 1 : 0);
    const l = (c.left ? 1 : 0) - (c.right ? 1 : 0);
    const th = Math.PI - e.yaw;
    const a = {
      yaw: th / DEG,
      pitch: -e.pitch / DEG,
      move: f || l ? [-f * Math.sin(th) + l * Math.cos(th), f * Math.cos(th) + l * Math.sin(th)] : null,
      sneak: c.sneak,
      sprint: c.sprint,
      jump: c.jump,
    };
    if (this.useKey) a.use = this.useKey;
    if (this.release) a.release = true;
    if (this.throwPending) a.throwSnowball = true;
    if (this.places.length) {
      const p = this.places[0];
      a.place = { x: p.x, y: p.y, z: p.z, item: p.item };
    }
    if (this.digging) a.dig = { x: this.digging.x, y: this.digging.y, z: this.digging.z };
    return a;
  }

  afterStep(a) {
    const ep = this.ep;
    const w = ep.world;
    if (a.release) {
      this.release = false;
      this.useKey = null;
    }
    this.throwPending = false;
    if (this.useKey && !ep.using) this.useKey = null; // съедено, выпито или не началось (сыт, нет стрел)
    for (let i = 0; i < this.places.length; i++) {
      const p = this.places[i];
      if (i > 0) {
        this.calls.extraPlaces++;
        p.reject(new Error("SimBot: вторая установка за тик"));
      } else if (w.get(p.x, p.y, p.z) !== AIR) p.resolve();
      else p.reject(new Error("No block has been placed"));
    }
    this.places = [];
    const d = this.digging;
    if (d && w.get(d.x, d.y, d.z) === AIR) {
      this.digging = null;
      d.resolve();
    }
    this.syncPlayer();
    this.syncInventory();
    if (ep.state.dead && this.isAlive) {
      this.isAlive = false;
      this.emit("death");
    }
    const [ox, oy, oz] = this.off;
    for (const [x, y, z, old] of this.changes) {
      const pos = new Vec3(x + ox, y + oy, z + oz);
      this.emit("blockUpdate", { ...stateOf(old, x, y, z), position: pos }, this.blockAt(pos));
    }
    this.pushWarden();
    this.showWarden(true);
  }

  syncPlayer() {
    const ep = this.ep;
    const b = ep.body;
    const [ox, oy, oz] = this.off;
    const e = this.entity;
    e.position.x = b.x + ox;
    e.position.y = b.y + oy;
    e.position.z = b.z + oz;
    e.velocity.x = b.vx;
    e.velocity.y = b.vy;
    e.velocity.z = b.vz;
    e.onGround = b.onGround;
    this.health = ep.state.health;
    this.food = ep.state.food;
    this.foodSaturation = ep.state.saturation;
  }

  /** Инвентарь Mineflayer из инвентаря эпизода: броня 5–8, основной 9–35, хотбар 36–44, вторая рука 45 (тотем). */
  syncInventory() {
    const ep = this.ep;
    const lo = ep.loadout;
    const slots = this.inventory.slots;
    slots.fill(null);
    const per = Math.floor(lo.protection / 4);
    ARMOR.forEach((part, i) => {
      const prot = per + (part === "chestplate" ? lo.protection - per * 4 : 0);
      const ench = [["protection", prot]];
      if (part === "boots") ench.push(["feather_falling", lo.featherFalling]);
      slots[5 + i] = this.make(`${lo.armorName}_${part}`, `armor_${part}`, 1, 5 + i, enchants(ench));
    });
    const counts = { bow: 1, pickaxe: 1 };
    for (const [k, n] of Object.entries(ep.inv)) if (n > 0) counts[k] = n;
    let totems = ep.state.totems;
    if (totems > 0) {
      slots[45] = this.make("totem_of_undying", "totem_of_undying", 1, 45);
      totems--;
    }
    for (let i = 0; i < 9; i++) {
      const k = this.hotbar[i];
      if (!k || !(counts[k] > 0)) continue;
      const n = Math.min(counts[k], STACK[k] ?? 64);
      slots[36 + i] = this.makeKind(k, n, 36 + i);
      counts[k] -= n;
    }
    let s = 9;
    for (const [k, n0] of Object.entries(counts)) {
      for (let n = n0; n > 0 && s < 36; s++) {
        const c = Math.min(n, STACK[k] ?? 64);
        slots[s] = this.makeKind(k, c, s);
        n -= c;
      }
    }
    for (; totems > 0 && s < 36; totems--, s++) slots[s] = this.make("totem_of_undying", "totem_of_undying", 1, s);
  }

  makeKind(k, count, slot) {
    const lo = this.ep.loadout;
    if (k === "bow") return this.make("bow", k, 1, slot, enchants([["power", lo.bow.power], ["infinity", lo.bow.infinity ? 1 : 0]]));
    if (k === "pickaxe") return this.make(`${lo.pickaxe.tier}_pickaxe`, k, 1, slot, enchants([["efficiency", lo.pickaxe.efficiency]]));
    const comps = POTION_IDS[k] !== undefined ? [{ type: "potion_contents", data: { potionId: POTION_IDS[k], customEffects: [] } }] : [];
    return this.make(ITEM_NAMES[k] ?? k, k, count, slot, comps);
  }

  make(name, kind, count, slot, comps = []) {
    const it = item(name, count, slot, comps);
    it.kind = kind;
    return it;
  }

  // ---------- Варден ----------
  pushWarden() {
    const w = this.ep.warden;
    this.wHist.push({
      x: w.x,
      y: w.y,
      z: w.z,
      vx: w.body.vx,
      vy: w.body.vy,
      vz: w.body.vz,
      pose: w.pose,
      anger: w.clientAnger,
      health: w.dead ? 0 : w.health,
      removed: w.removed,
      heard: w.lastHeardTick,
      charge: w.lastChargeTick,
    });
    if (this.wHist.length > this.lag + 1) this.wHist.shift();
  }

  /** Показать состояние Вардена lag тиков назад: позиция, метаданные; события щупалец и заряда — при смене. */
  showWarden(events) {
    const s = this.wHist[0];
    const prev = this.shown;
    this.shown = s;
    const [ox, oy, oz] = this.off;
    const W = this.warden;
    W.position.x = s.x + ox;
    W.position.y = s.y + oy;
    W.position.z = s.z + oz;
    W.velocity.x = s.vx;
    W.velocity.y = s.vy;
    W.velocity.z = s.vz;
    W.metadata[6] = POSE_IDS[s.pose] ?? 0;
    W.metadata[9] = s.health;
    W.metadata[16] = s.anger;
    if (!events || !prev) {
      if (s.removed && W.isValid) {
        W.isValid = false;
        delete this.entities[WARDEN_ENTITY_ID];
      }
      return;
    }
    if (s.health <= 0 && prev.health > 0) this.emit("entityDead", W);
    if (s.removed && W.isValid) {
      W.isValid = false;
      delete this.entities[WARDEN_ENTITY_ID];
      this.emit("entityGone", W);
    }
    if (s.heard !== prev.heard) this._client.emit("entity_status", { entityId: WARDEN_ENTITY_ID, entityStatus: 61 });
    if (s.charge !== prev.charge) this._client.emit("entity_status", { entityId: WARDEN_ENTITY_ID, entityStatus: 62 });
  }
}

/**
 * Эпизод «адаптер в контуре»: SimBot + WardenAdapter (снимок мира, контроллер, перевод действий) до исхода.
 * @returns {Promise<object>} сводка эпизода (summarize) + статистика адаптера и вызовов Mineflayer
 */
export async function runAdapterEpisode({ seed, tier, difficulty, maxTicks = 12000, lag = 0, params = {}, adapter = {}, setup = null }) {
  const bot = new SimBot({ seed, tier, difficulty, maxTicks, lag, setup });
  const ad = new WardenAdapter(bot, { ...adapter, params });
  ad.start();
  while (await bot.tick());
  ad.stop();
  const r = summarize(bot.ep, ad.ctl);
  r.adapter = { ...ad.stats, lastError: ad.lastError ? String(ad.lastError.stack ?? ad.lastError) : null };
  r.calls = { activate: bot.calls.activate.length, place: bot.calls.place.length, dig: bot.calls.dig, stopDigging: bot.calls.stopDigging, equip: bot.calls.equip, extraPlaces: bot.calls.extraPlaces };
  return r;
}
