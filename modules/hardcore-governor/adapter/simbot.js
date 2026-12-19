/**
 * HazardSimBot — бот с интерфейсом Mineflayer поверх песочницы опасностей (sim/hazard.js): ровно те поля, методы и
 * события, которыми пользуется GovernorAdapter. Проверяет адаптер целиком без сервера: снимок из «бота» (классы
 * блоков по именам и формам, метаданные, предметы 1.21.1), перевод действий Governor в управление Mineflayer и
 * обратно в действие песочницы.
 *
 * Поведение — как у Mineflayer 4.x и сервера 1.21.1:
 *   тик: physicsTick (адаптер ставит клавиши и взгляд) → микрозадачи (ведро, блок, удар уходят после пакета
 *     позиции) → шаг песочницы → состояние бота, инвентарь, сущности, события blockUpdate;
 *   ввод: forward − back и right − left в базисе взгляда θ = π − yaw (prismarine-physics applyHeading), длина ≤ 1;
 *     замедления при использовании предмета в физике Mineflayer нет — у игрока песочницы оно выключено (slowUse);
 *   bot.look(yaw, pitch, true): поворот кратен 0.15° (шаг чувствительности мыши);
 *   activateItem: ведро — луч из глаз по взгляду длиной 4.5 (BucketItem.use: вылить — первый твёрдый блок, жидкости
 *     насквозь, вода в клетку перед гранью; набрать — первый источник воды ниже его поверхности 8/9 или твёрдый
 *     блок), еда и зелья — есть, пока не съедено (32 тика сервера) или deactivateItem;
 *   _placeBlockWithOptions(ref, face): строительный блок из руки в клетку ref + face; промис — по итогу шага;
 *   dig(block): ломание идёт digTime тиков (рассчитано при старте с предметом в руке, как у Mineflayer), потом
 *     targetDigBlock = null; промис выполняется, когда клетка стала воздухом; stopDigging — отмена (отклоняется);
 *   equip(item, "off-hand" | "hand"): за EQUIP_TICKS тиков;
 *   метаданные 1.21.1: общие флаги (0, бит 0x01 — горит), здоровье 9, поглощение игрока 15, swell_dir крипера 16;
 *   эффекты — объекты {id, amplifier, duration} по id реестра 1.21.1; новый объект — при наложении (как пакет);
 *   usingHeldItem — флаг клиента: true с activateItem, false с deactivateItem, концом еды и любым entity_status
 *     (здесь — смертью моба), как в Mineflayer 4.x, хотя сервер ест дальше.
 * Песочница целиком в координатах мира; за её границами по горизонтали и сверху — барьер (там песочница считает
 * клетки твёрдыми), снизу — пустота (minY = 0) или бедрок, как у HazardWorld.blockAt.
 */
import { EventEmitter } from "node:events";
import { FLUID, HMOBS } from "../sim/hazard.js";
import { buildScenario } from "../sim/scenarios.js";
import { AIR, DEEPSLATE, BRICKS, WOOL, COBBLED, BEDROCK, SCULK, SHRIEKER, BLOCKS } from "../../warden-killer/src/voxel.js";
import { breakTicks, PICKAXE_SPEED } from "../../warden-killer/src/mechanics.js";
import { Vec3 } from "../../warden-killer/adapter/simbot.js";
import { GovernorAdapter } from "./mineflayer.js";

const DEG = Math.PI / 180;
const fl = Math.floor;
/** Шаг поворота bot.look: 0.15° — 100% чувствительности ванильного клиента. */
const LOOK_STEP = 0.15 * DEG;
/** Тиков до готовности equip (клики окна и подтверждение сервера). */
export const EQUIP_TICKS = 2;
export const BOT_ID = 9999;
const REACH = 4.5;
const SOURCE_TOP = 8 / 9;

const LIVING = ["shared_flags", "air_supply", "custom_name", "custom_name_visible", "silent", "no_gravity", "pose", "ticks_frozen", "living_entity_flags", "health", "effect_particles", "effect_ambience", "arrow_count", "stinger_count", "sleeping_pos"];
/** Часть реестра 1.21.1 (minecraft-data), которую читает адаптер: эффекты и ключи метаданных. */
export const REGISTRY = Object.freeze({
  effects: Object.freeze({
    9: { id: 9, name: "Regeneration" },
    10: { id: 10, name: "Resistance" },
    11: { id: 11, name: "FireResistance" },
    19: { id: 19, name: "Wither" },
    21: { id: 21, name: "Absorption" },
    27: { id: 27, name: "SlowFalling" },
  }),
  entitiesByName: Object.freeze({
    player: { metadataKeys: [...LIVING, "player_absorption", "score", "player_mode_customisation", "player_main_hand", "shoulder_left", "shoulder_right"] },
    zombie: { metadataKeys: [...LIVING, "mob_flags", "baby", "special_type", "drowned_conversion"] },
    skeleton: { metadataKeys: [...LIVING, "mob_flags", "stray_conversion"] },
    creeper: { metadataKeys: [...LIVING, "mob_flags", "swell_dir", "is_powered", "is_ignited"] },
    enderman: { metadataKeys: [...LIVING, "mob_flags", "carry_state", "creepy", "stared_at"] },
  }),
});
/** Эффекты песочницы → id реестра. */
const EFFECT_IDS = Object.freeze({ regeneration: 9, resistance: 10, fire_resistance: 11, wither: 19, absorption: 21, slow_falling: 27 });

const FULL = Object.freeze([[0, 0, 0, 1, 1, 1]]);
/** Состояния блоков: индекс — stateId. */
const STATES = [
  { name: "air", shapes: [], hardness: 0 },
  { name: "water", shapes: [], hardness: 100 },
  { name: "lava", shapes: [], hardness: 100 },
  { name: "barrier", shapes: FULL, hardness: -1 },
];
const KIND_STATE = new Map();
for (const [kind, name] of [
  [DEEPSLATE, "deepslate"],
  [BRICKS, "deepslate_bricks"],
  [WOOL, "white_wool"],
  [COBBLED, "cobbled_deepslate"],
  [BEDROCK, "bedrock"],
  [SCULK, "sculk"],
  [SHRIEKER, "sculk_shrieker"],
]) {
  KIND_STATE.set(kind, STATES.length);
  STATES.push({ name, shapes: FULL, hardness: BLOCKS[kind].hardness, kind });
}
const S_AIR = 0;
const S_WATER = 1;
const S_LAVA = 2;
const S_BARRIER = 3;

/** id предметов (уникальные числа; адаптер сравнивает только имена и тип инструмента). */
const ITEM_TYPES = Object.freeze({
  iron_sword: 900,
  iron_pickaxe: 901,
  cobblestone: 35,
  water_bucket: 1000,
  bucket: 1001,
  cooked_beef: 1100,
  bread: 1101,
  golden_apple: 1102,
  potion: 1200,
  totem_of_undying: 1300,
  iron_helmet: 1400,
  iron_chestplate: 1401,
  iron_leggings: 1402,
  iron_boots: 1403,
});
/** Хотбар 36–44: предмет Minecraft и счёт по инвентарю песочницы; тотемы — в основном инвентаре (слот 9). */
const HOTBAR = [
  ["iron_sword", () => 1],
  ["iron_pickaxe", () => 1],
  ["cobblestone", (inv) => inv.cobblestone],
  ["water_bucket", (inv) => inv.water_bucket],
  ["bucket", (inv) => inv.bucket],
  ["cooked_beef", (inv) => inv.steak],
  ["bread", (inv) => inv.bread],
  ["golden_apple", (inv) => inv.golden_apple],
  ["potion", (inv) => inv.potion_fire_resistance],
];
/** Предмет Minecraft в руке → что ест песочница. */
const SANDBOX_FOOD = Object.freeze({ cooked_beef: "steak", bread: "bread", golden_apple: "golden_apple", potion: "potion_fire_resistance" });
const SANDBOX_NAME = Object.freeze({ ...SANDBOX_FOOD, totem_of_undying: "totem_of_undying", water_bucket: "water_bucket", bucket: "bucket", cobblestone: "cobblestone" });

function makeItem(name, count, slot) {
  const it = { type: ITEM_TYPES[name], name, count, slot, enchants: [] };
  if (name === "potion") it.componentMap = new Map([["potion_contents", { type: "potion_contents", data: { potionId: 11 } }]]);
  return it;
}

export class HazardSimBot extends EventEmitter {
  /** @param {import("../sim/hazard.js").HazardWorld} world песочница с игроком */
  constructor(world) {
    super();
    this.setMaxListeners(64);
    this.w = world;
    this.t = 0;
    this.registry = REGISTRY;
    this.game = { minY: world.voidBelow ? 0 : -64, height: 384, difficulty: "hard", gameMode: "survival" };
    const p = world.player;
    p.slowUse = false;
    this.entity = {
      id: BOT_ID,
      type: "player",
      name: "player",
      position: new Vec3(p.body.x, p.body.y, p.body.z),
      velocity: new Vec3(0, 0, 0),
      yaw: 0,
      pitch: 0,
      onGround: false,
      isInWater: false,
      isInLava: false,
      effects: {},
      metadata: [],
      eyeHeight: 1.62,
      height: 1.8,
      width: 0.6,
    };
    this.entities = { [BOT_ID]: this.entity };
    this.controlState = { forward: false, back: false, left: false, right: false, jump: false, sprint: false, sneak: false };
    this.quickBarSlot = 0;
    this.usingHeldItem = false;
    this.targetDigBlock = null;
    const slots = new Array(46).fill(null);
    this.inventory = { slots, items: () => slots.slice(9, 45).filter(Boolean) };
    this.pending = { use: null, place: null, attack: null };
    this.digging = null;
    this.eating = null;
    this.equips = [];
    this.effectTrack = new Map();
    this.changes = [];
    this.log = { uses: [], places: [], digs: 0, attacks: 0, equips: 0, eats: 0 };
    const column = { loaded: true };
    this.world = {
      getColumnAt: () => column,
      getBlockStateId: (pos) => this.stateAt(fl(pos.x), fl(pos.y), fl(pos.z)),
    };
    // смены блоков и жидкостей песочницы → blockUpdate
    const setBlock = world.setBlock.bind(world);
    const setFluid = world.setFluid.bind(world);
    world.setBlock = (x, y, z, b) => {
      const old = this.stateAt(x, y, z);
      setBlock(x, y, z, b);
      this.changes.push([x, y, z, old]);
    };
    world.setFluid = (x, y, z, f) => {
      const old = this.stateAt(x, y, z);
      setFluid(x, y, z, f);
      this.changes.push([x, y, z, old]);
    };
    this.sync();
  }

  get health() {
    return this.w.player.ps.health;
  }

  get food() {
    return this.w.player.ps.food;
  }

  get foodSaturation() {
    return this.w.player.ps.saturation;
  }

  get heldItem() {
    return this.inventory.slots[36 + this.quickBarSlot];
  }

  // ------------------------------------------------------------------ мир

  stateAt(x, y, z) {
    const w = this.w;
    if (y < 0) return w.voidBelow ? S_AIR : KIND_STATE.get(BEDROCK);
    if (!w.vox.inBounds(x, y, z)) return S_BARRIER;
    const f = w.fluidAt(x, y, z);
    if (f === FLUID.LAVA) return S_LAVA;
    if (f === FLUID.WATER) return S_WATER;
    const k = w.vox.get(x, y, z);
    return k === AIR ? S_AIR : KIND_STATE.get(k);
  }

  makeBlock(sid, x, y, z) {
    const s = STATES[sid];
    return {
      name: s.name,
      stateId: sid,
      type: sid,
      position: new Vec3(x, y, z),
      shapes: s.shapes,
      boundingBox: s.shapes.length ? "block" : "empty",
      hardness: s.hardness,
      getProperties: () => ({}),
      // время копания, мс (prismarine-block digTime): железная кирка — скорость 6, рука — 1 (и неподходящий инструмент)
      digTime: (heldType, creative, inWater, notOnGround) => {
        if (creative) return 0;
        if (s.kind === undefined) return s.hardness < 0 ? Infinity : 0;
        const pick = heldType === ITEM_TYPES.iron_pickaxe;
        const needsPick = BLOCKS[s.kind].pickaxe;
        const ticks = breakTicks(s.hardness, pick ? PICKAXE_SPEED.iron : 1, 0, { correctTool: pick || !needsPick, onGround: !notOnGround && !inWater });
        return ticks * 50;
      },
    };
  }

  blockAt(pos) {
    const x = fl(pos.x);
    const y = fl(pos.y);
    const z = fl(pos.z);
    return this.makeBlock(this.stateAt(x, y, z), x, y, z);
  }

  digTime(block) {
    return block.digTime(this.heldItem?.type ?? null, false, false, !this.entity.onGround);
  }

  // ------------------------------------------------------------------ управление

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
    return Promise.resolve();
  }

  setQuickBarSlot(i) {
    this.quickBarSlot = i;
  }

  equip(item, dest) {
    return new Promise((resolve, reject) => {
      if (!item) reject(new Error("equip: нет предмета"));
      else this.equips.push({ name: item.name, dest, ticks: EQUIP_TICKS, resolve });
    });
  }

  attack(entity) {
    this.pending.attack = entity.id;
    this.log.attacks++;
  }

  activateItem() {
    const it = this.heldItem;
    this.usingHeldItem = true;
    if (!it) return;
    if (it.name === "water_bucket" || it.name === "bucket") {
      const fill = it.name === "water_bucket";
      const hit = this.raycast(fill);
      if (hit) this.pending.use = { item: it.name, x: hit[0], y: hit[1], z: hit[2] };
      this.log.uses.push({ t: this.t, item: it.name, target: hit });
      this.usingHeldItem = false;
      return;
    }
    const food = SANDBOX_FOOD[it.name];
    if (food) {
      this.eating = { item: food, count: this.w.player.inv[food] ?? 0 };
      this.log.eats++;
    }
  }

  deactivateItem() {
    this.eating = null;
    this.usingHeldItem = false;
  }

  dig(block) {
    if (this.digging) this.stopDigging();
    const pos = block.position;
    return new Promise((resolve, reject) => {
      this.digging = { x: pos.x, y: pos.y, z: pos.z, left: Math.max(1, Math.ceil(this.digTime(block) / 50)), resolve, reject };
      this.targetDigBlock = block;
      this.log.digs++;
    });
  }

  stopDigging() {
    if (!this.digging) return;
    const d = this.digging;
    this.digging = null;
    this.targetDigBlock = null;
    d.reject(new Error("Digging aborted"));
  }

  _placeBlockWithOptions(ref, face) {
    const held = this.heldItem;
    if (!held || held.name !== "cobblestone") return Promise.reject(new Error("must be holding a block to place"));
    const x = ref.position.x + face.x;
    const y = ref.position.y + face.y;
    const z = ref.position.z + face.z;
    return new Promise((resolve, reject) => {
      this.pending.place = { x, y, z, resolve, reject };
      this.log.places.push({ t: this.t, x, y, z, ref: [ref.position.x, ref.position.y, ref.position.z] });
    });
  }

  /**
   * Луч ведра из глаз по взгляду (длина 4.5). fill: первый твёрдый блок (жидкости насквозь) → клетка перед его
   * гранью; иначе первый источник воды ниже поверхности 8/9 → эта клетка (твёрдый блок раньше — промах).
   */
  raycast(fill) {
    const e = this.entity;
    const ex = e.position.x;
    const ey = e.position.y + e.eyeHeight;
    const ez = e.position.z;
    const cp = Math.cos(e.pitch);
    const d = [-Math.sin(e.yaw) * cp, Math.sin(e.pitch), -Math.cos(e.yaw) * cp];
    const o = [ex, ey, ez];
    const c = [fl(ex), fl(ey), fl(ez)];
    const step = d.map(Math.sign);
    const delta = d.map((v) => (v !== 0 ? Math.abs(1 / v) : Infinity));
    const tMax = d.map((v, i) => (v > 0 ? (c[i] + 1 - o[i]) / v : v < 0 ? (o[i] - c[i]) / -v : Infinity));
    let face = null;
    let t = 0;
    for (let n = 0; n < 64 && t <= REACH; n++) {
      const cls = this.w.blockAt(c[0], c[1], c[2]);
      if (cls === "solid" || cls === "void") {
        if (!fill || !face || cls === "void") return null;
        return [c[0] + face[0], c[1] + face[1], c[2] + face[2]];
      }
      const axis = tMax[0] < tMax[1] ? (tMax[0] < tMax[2] ? 0 : 2) : tMax[1] < tMax[2] ? 1 : 2;
      const tExit = tMax[axis];
      if (!fill && cls === "water") {
        // точка луча в клетке ниже поверхности источника и в пределах досягаемости
        const top = c[1] + SOURCE_TOP;
        const y0 = ey + d[1] * t;
        const y1 = ey + d[1] * Math.min(tExit, REACH);
        if (Math.min(y0, y1) <= top) {
          const tHit = y0 <= top ? t : t + (y0 - top) / -d[1];
          if (tHit <= REACH) return [c[0], c[1], c[2]];
        }
      }
      t = tExit;
      c[axis] += step[axis];
      tMax[axis] += delta[axis];
      face = [0, 0, 0];
      face[axis] = -step[axis];
    }
    return null;
  }

  // ------------------------------------------------------------------ тик

  /** Действие песочницы из управления и отложенных вызовов этого тика. */
  buildAction() {
    const cs = this.controlState;
    const f = (cs.forward ? 1 : 0) - (cs.back ? 1 : 0);
    const s = (cs.right ? 1 : 0) - (cs.left ? 1 : 0);
    const sp = Math.hypot(f, s);
    const k = sp > 1 ? 1 / sp : 1;
    const th = Math.PI - this.entity.yaw;
    const a = {
      move: { x: -(s * k * Math.cos(th) + f * k * Math.sin(th)), z: f * k * Math.cos(th) - s * k * Math.sin(th) },
      sprint: cs.sprint,
      sneak: cs.sneak,
      jump: cs.jump,
    };
    if (this.eating) a.eat = this.eating.item;
    if (this.pending.use) a.use = this.pending.use;
    if (this.pending.place) a.place = { x: this.pending.place.x, y: this.pending.place.y, z: this.pending.place.z };
    if (this.digging) a.dig = { x: this.digging.x, y: this.digging.y, z: this.digging.z };
    if (this.pending.attack != null) a.attack = this.pending.attack;
    for (const q of this.equips) {
      if (q.ticks === 1 && q.dest === "off-hand" && SANDBOX_NAME[q.name]) a.equip = { offhand: SANDBOX_NAME[q.name] };
    }
    return a;
  }

  /** Один тик: physicsTick → микрозадачи и промисы → шаг песочницы → состояние и события. */
  async tick() {
    this.emit("physicsTick");
    await new Promise((r) => setImmediate(r));
    const a = this.buildAction();
    this.changes.length = 0;
    this.w.step(a);
    this.t++;
    this.after(a);
    await new Promise((r) => setImmediate(r));
    return a;
  }

  after(a) {
    const w = this.w;
    // отложенные вызовы этого тика
    const pl = this.pending.place;
    if (pl) {
      if (w.vox.solid(pl.x, pl.y, pl.z)) pl.resolve();
      else pl.reject(new Error("No block has been placed"));
    }
    this.pending = { use: null, place: null, attack: null };
    for (const q of this.equips) q.ticks--;
    for (const q of this.equips.filter((x) => x.ticks <= 0)) {
      this.log.equips++;
      q.resolve();
    }
    this.equips = this.equips.filter((x) => x.ticks > 0);
    // копание: по таймеру Mineflayer (digTime при старте); клетка стала воздухом — промис выполнен
    const d = this.digging;
    if (d) {
      if (this.stateAt(d.x, d.y, d.z) === S_AIR) {
        this.digging = null;
        this.targetDigBlock = null;
        d.resolve();
      } else if (--d.left <= 0) {
        this.digging = null;
        this.targetDigBlock = null;
      }
    }
    // еда: счёт уменьшился — съедено (сервер: entity_status 9)
    const e = this.eating;
    if (e && (w.player.inv[e.item] ?? 0) < e.count) {
      this.eating = null;
      this.usingHeldItem = false;
    }
    this.sync();
    for (const [x, y, z, old] of this.changes) {
      const sid = this.stateAt(x, y, z);
      if (sid !== old) this.emit("blockUpdate", this.makeBlock(old, x, y, z), this.makeBlock(sid, x, y, z));
    }
    return a;
  }

  /** Состояние бота, инвентарь, эффекты и сущности из песочницы. */
  sync() {
    const w = this.w;
    const p = w.player;
    const b = p.body;
    const e = this.entity;
    e.position.x = b.x;
    e.position.y = b.y;
    e.position.z = b.z;
    e.velocity.x = b.vx;
    e.velocity.y = b.vy;
    e.velocity.z = b.vz;
    e.onGround = b.onGround;
    e.isInWater = p.inFluid === FLUID.WATER;
    e.isInLava = p.inFluid === FLUID.LAVA;
    e.metadata[0] = p.fireTicks > 0 ? 1 : 0;
    e.metadata[9] = p.ps.health;
    e.metadata[15] = p.ps.absorption;
    // эффекты: новый объект — при наложении или продлении (пакет entity_effect), снятые — удаляются
    const seen = new Set();
    for (const [id, eff] of p.ps.effects) {
      const rid = EFFECT_IDS[id];
      if (rid == null) continue;
      seen.add(rid);
      const prev = this.effectTrack.get(rid);
      if (!prev || eff.amp !== prev.amp || eff.ticks > prev.ticks - (this.t - prev.t)) {
        e.effects[rid] = { id: rid, amplifier: eff.amp, duration: eff.ticks };
        this.effectTrack.set(rid, { amp: eff.amp, ticks: eff.ticks, t: this.t });
      }
    }
    for (const rid of Object.keys(e.effects)) {
      if (!seen.has(+rid)) {
        delete e.effects[rid];
        this.effectTrack.delete(+rid);
      }
    }
    // инвентарь: броня, хотбар, тотемы в основном инвентаре, вторая рука
    const slots = this.inventory.slots;
    slots.fill(null);
    ["iron_helmet", "iron_chestplate", "iron_leggings", "iron_boots"].forEach((n, i) => {
      slots[5 + i] = makeItem(n, 1, 5 + i);
    });
    HOTBAR.forEach(([name, count], i) => {
      const n = count(p.inv) ?? 0;
      if (n > 0) slots[36 + i] = makeItem(name, n, 36 + i);
    });
    if ((p.inv.totem_of_undying ?? 0) > 0) slots[9] = makeItem("totem_of_undying", p.inv.totem_of_undying, 9);
    if (p.offhand) slots[45] = makeItem(p.offhand === "steak" ? "cooked_beef" : p.offhand, 1, 45);
    // мобы
    const alive = new Set();
    for (const m of w.mobs) {
      if (!m.alive) continue;
      alive.add(m.id);
      let o = this.entities[m.id];
      if (!o) {
        const spec = HMOBS[m.kind];
        o = { id: m.id, name: m.kind, type: "hostile", position: new Vec3(0, 0, 0), velocity: new Vec3(0, 0, 0), height: spec.height, width: spec.width, metadata: [], isValid: true };
        this.entities[m.id] = o;
      }
      o.position.x = m.body.x;
      o.position.y = m.body.y;
      o.position.z = m.body.z;
      o.velocity.x = m.body.vx;
      o.velocity.y = m.body.vy;
      o.velocity.z = m.body.vz;
      o.metadata[9] = m.hp;
      if (m.kind === "creeper") o.metadata[16] = m.swellDir;
    }
    for (const id of Object.keys(this.entities)) {
      if (+id === BOT_ID || alive.has(+id)) continue;
      this.entities[id].isValid = false;
      delete this.entities[id];
      // смерть моба приходит пакетом entity_status 3, а Mineflayer 4.x на любом entity_status сбрасывает
      // usingHeldItem (сервер при этом продолжает есть)
      this.usingHeldItem = false;
    }
  }
}

/**
 * Прогон сценария через адаптер: песочница ↔ HazardSimBot ↔ GovernorAdapter (ведущий режим; политика сценария —
 * планировщик, ей идёт снимок адаптера и итог прошлого тика).
 * @param {string} family
 * @param {string} seed
 * @param {object} [o]
 * @param {string[]} [o.disabled] отключённые правила Governor
 * @param {Function} [o.onTick] (bot, adapter) → void после каждого тика
 * @param {boolean} [o.keepTimes] вернуть замеры каждого тика (times — review, tickTimes — весь тик адаптера, мс)
 */
export async function runViaAdapter(family, seed, { disabled = [], onTick = null, keepTimes = false } = {}) {
  const sc = buildScenario(family, seed);
  const w = sc.world;
  const bot = new HazardSimBot(w);
  const adapter = new GovernorAdapter(bot, { disabled, propose: (snap) => sc.policy.act(snap, adapter.last) });
  adapter.start();
  const waves = [...sc.waves];
  let minHp = w.player.ps.health;
  for (let i = 0; i < sc.ticks; i++) {
    let added = false;
    while (waves.length && waves[0].tick <= w.tick) {
      const m = waves.shift();
      w.addMob(m.kind, m.x, m.y, m.z);
      added = true;
    }
    if (added) bot.sync();
    await bot.tick();
    onTick?.(bot, adapter);
    minHp = Math.min(minHp, w.player.ps.health);
    if (w.player.ps.dead || sc.policy.done) break;
  }
  adapter.stop();
  const p = w.player;
  return {
    family,
    seed,
    died: p.ps.dead,
    cause: p.deathCause,
    done: sc.policy.done,
    ticks: w.tick,
    hp: +p.ps.health.toFixed(2),
    minHp: +minHp.toFixed(2),
    totems: p.stats.totemsUsed,
    stats: { ...p.stats, damage: undefined },
    damage: p.stats.damage,
    gov: { rescues: adapter.gov.stats.rescues, vetoes: adapter.gov.stats.vetoes, overrides: adapter.gov.stats.overrides },
    adapter: { errors: adapter.stats.errors, lastError: adapter.lastError ? String(adapter.lastError.stack ?? adapter.lastError) : null, timing: adapter.timing(), tickTiming: adapter.timing("tick") },
    log: bot.log,
    times: keepTimes ? adapter.samples.slice(0, Math.min(adapter.stats.ticks, adapter.samples.length)) : undefined,
    tickTimes: keepTimes ? adapter.tickSamples.slice(0, Math.min(adapter.stats.ticks, adapter.tickSamples.length)) : undefined,
  };
}
