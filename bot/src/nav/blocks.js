// Быстрые свойства блоков для навигатора: один байтовый флаг на каждое состояние блока.
// Навигатор спрашивает миллионы клеток за один поиск, поэтому объекты Block здесь не создаются.
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

export const F = {
  PASS: 1, // тело проходит насквозь
  STAND: 2, // на верхней грани можно стоять, ноги в клетке выше
  WATER: 4,
  LAVA: 8,
  HURT: 16, // огонь, кактус, магма: ни ходить, ни стоять
  DIG: 32, // можно сломать
  FALL: 64, // песок и гравий: осыпаются
  LOW: 128, // низкая плита, ковёр, слой снега: ноги в этой же клетке
  REPL: 256, // сюда можно поставить блок
  WEB: 512,
  VOID: 1024, // чанк не загружен
  INFEST: 2048, // заражённый камень: чешуйницы
};

const HURT = /^(fire|soul_fire|cactus|sweet_berry_bush|campfire|soul_campfire|wither_rose|magma_block|bubble_column|powder_snow|end_portal|nether_portal|end_gateway)$/;
const NO_DIG = /^(spawner|trial_spawner|vault|end_portal_frame|obsidian|crying_obsidian|ancient_debris|netherite_block|respawn_anchor|reinforced_deepslate|bedrock|barrier)$/;
const FALLING = /^(sand|red_sand|gravel|suspicious_sand|suspicious_gravel|anvil|chipped_anvil|damaged_anvil|.*_concrete_powder|pointed_dripstone)$/;
const REPL = /^(air|cave_air|void_air|water|lava|short_grass|tall_grass|fern|large_fern|dead_bush|seagrass|tall_seagrass|vine|fire|soul_fire|crimson_roots|warped_roots|nether_sprouts|snow|glow_lichen|light|bubble_column|hanging_roots)$/;

const cache = new WeakMap();

export function blockTable(bot) {
  const reg = bot.registry;
  if (cache.has(reg)) return cache.get(reg);
  const Block = require("prismarine-block")(reg);
  let max = 0;
  for (const b of reg.blocksArray) max = Math.max(max, b.maxStateId);
  const flags = new Uint16Array(max + 1);
  const top = new Float32Array(max + 1); // высота верхней грани
  const type = new Uint16Array(max + 1);
  for (const b of reg.blocksArray) {
    for (let s = b.minStateId; s <= b.maxStateId; s += 1) {
      type[s] = b.id;
      const st = Block.fromStateId(s, 0);
      const shapes = st.shapes || [];
      let hi = 0;
      let wide = 0; // площадь верхней опоры
      for (const q of shapes) {
        if (q[4] > hi + 1e-6) {
          hi = q[4];
          wide = 0;
        }
        if (Math.abs(q[4] - hi) < 1e-6) wide += (q[3] - q[0]) * (q[5] - q[2]);
      }
      let f = 0;
      const n = b.name;
      let props = null;
      try {
        props = st.getProperties();
      } catch {
        props = null;
      }
      if (n === "water" || n === "bubble_column" || /^(kelp|kelp_plant|seagrass|tall_seagrass)$/.test(n) || props?.waterlogged === true || props?.waterlogged === "true") f |= F.WATER;
      if (n === "lava") f |= F.LAVA;
      if (HURT.test(n) && !(/campfire/.test(n) && String(props?.lit) === "false")) f |= F.HURT;
      if (n === "cobweb") f |= F.WEB;
      if (/^infested_/.test(n)) f |= F.INFEST;
      if (FALLING.test(n)) f |= F.FALL;
      if (REPL.test(n) && !(n === "snow" && Number(props?.layers) > 1)) f |= F.REPL;
      if (b.diggable && b.hardness != null && b.hardness >= 0 && b.hardness < 50 && !NO_DIG.test(n) && n !== "water" && n !== "lava") f |= F.DIG;
      if (hi <= 0) {
        if (!(f & (F.LAVA | F.HURT | F.WEB))) f |= F.PASS;
      } else if (hi <= 0.5) {
        if (!(f & F.HURT)) f |= F.LOW;
      } else if (hi <= 1.0 && wide >= 0.3 && !(f & F.HURT)) f |= F.STAND;
      flags[s] = f;
      top[s] = hi;
    }
  }
  const t = { flags, top, type, Block, reg };
  cache.set(reg, t);
  return t;
}

/** Чтение мира клиента без создания объектов. Чанк не загружен — F.VOID. */
export class Grid {
  constructor(bot) {
    this.bot = bot;
    this.t = blockTable(bot);
    this.minY = bot.game?.minY ?? -64;
    this.maxY = this.minY + (bot.game?.height ?? 384);
    this.modern = bot.registry.version[">="]("1.18"); // раньше у секций другое устройство
    this.cols = new Map();
    this.k = NaN;
    this.col = null;
  }

  state(x, y, z) {
    const cx = x >> 4;
    const cz = z >> 4;
    const k = cx * 4194304 + cz;
    if (k !== this.k) {
      this.k = k;
      let c = this.cols.get(k);
      if (c === undefined) {
        c = this.bot.world.getColumn(cx, cz) || null;
        this.cols.set(k, c);
      }
      this.col = c;
    }
    if (!this.col) return -1;
    if (y < this.minY || y >= this.maxY) return 0;
    if (!this.modern) return this.col.getBlockStateId({ x: x & 15, y, z: z & 15 });
    const s = this.col.sections[(y - this.minY) >> 4];
    return s ? s.data.get((((y - this.minY) & 15) << 8) | ((z & 15) << 4) | (x & 15)) : 0;
  }

  f(x, y, z) {
    const s = this.state(x, y, z);
    return s < 0 ? F.VOID : this.t.flags[s];
  }

  top(x, y, z) {
    const s = this.state(x, y, z);
    return s < 0 ? 0 : this.t.top[s];
  }

  name(x, y, z) {
    const s = this.state(x, y, z);
    return s < 0 ? null : this.t.reg.blocksByStateId[s]?.name ?? null;
  }

  loaded(x, z) {
    return this.state(x, 64, z) >= 0;
  }

  /** Можно ли стоять ногами в клетке: опора есть, тело свободно. */
  standable(x, y, z) {
    const a = this.f(x, y, z);
    if (a & (F.VOID | F.LAVA | F.HURT)) return false;
    if (!(this.f(x, y + 1, z) & F.PASS)) return false;
    if (a & F.LOW) return true;
    const g = this.f(x, y - 1, z);
    // песок и гравий над пустотой держатся, пока рядом ничего не тронули, а бот как раз копает рядом
    return !!(a & F.PASS) && !!(g & F.STAND) && !(g & F.FALL && hangs(this, x, y - 1, z));
  }

  /** Высота ног, если стоять в этой клетке. */
  feetY(x, y, z) {
    const a = this.state(x, y, z);
    if (a >= 0 && this.t.flags[a] & F.LOW) return y + this.t.top[a];
    return y - 1 + (this.top(x, y - 1, z) || 1);
  }

  /** Есть ли лава в самой клетке или вплотную (сбоку, снизу, сверху). */
  lavaNear(x, y, z) {
    return !!((this.f(x + 1, y, z) | this.f(x - 1, y, z) | this.f(x, y, z + 1) | this.f(x, y, z - 1) | this.f(x, y - 1, z) | this.f(x, y + 1, z) | this.f(x, y, z)) & F.LAVA);
  }
}

/** Самый быстрый инструмент из карманов для каждого типа блока; время в тиках. */
export class Tools {
  constructor(bot) {
    this.bot = bot;
    this.t = blockTable(bot);
    this.sig = "";
    this.memo = new Map();
  }

  refresh() {
    const items = this.bot.inventory.items().filter((i) => /_(pickaxe|axe|shovel|sword|hoe)$|^shears$/.test(i.name));
    const sig = items.map((i) => i.type).sort().join(",");
    if (sig === this.sig) return;
    this.sig = sig;
    this.memo.clear();
    this.items = items;
  }

  /** @returns {{ticks:number, item:object|null}} */
  best(stateId) {
    const id = this.t.type[stateId];
    let r = this.memo.get(id);
    if (r) return r;
    const block = this.t.Block.fromStateId(stateId, 0);
    r = { ticks: Math.ceil(block.digTime(null, false, false, false, [], {}) / 50), type: null };
    for (const it of this.items || []) {
      if (/_sword$/.test(it.name) && !/cobweb|bamboo/.test(block.name)) continue;
      const ms = block.digTime(it.type, false, false, false, it.enchants || [], {});
      const ticks = Math.ceil(ms / 50);
      if (ticks < r.ticks) r = { ticks, type: it.type };
    }
    this.memo.set(id, r);
    return r;
  }
}

/** Чем строим: дешёвые твёрдые блоки, которые не осыпаются. */
export const BUILD = /^(cobblestone|cobbled_deepslate|netherrack|dirt|stone|deepslate|andesite|diorite|granite|tuff|blackstone|basalt|smooth_basalt|end_stone|stone_bricks|nether_bricks|soul_soil|calcite|oak_planks|spruce_planks|birch_planks|jungle_planks|acacia_planks|dark_oak_planks|cherry_planks|mangrove_planks|crimson_planks|warped_planks)$/;

/** bot.reserve: столько камня для кирок в стройку не идёт. */
export function buildCount(bot) {
  let n = 0, stone = 0;
  for (const i of bot.inventory.items()) if (BUILD.test(i.name) && !(bot.reserve && /_planks$/.test(i.name))) { n += i.count; if (/^(cobblestone|cobbled_deepslate|blackstone)$/.test(i.name)) stone += i.count; }
  return n - Math.min(bot.reserve ?? 0, stone);
}

/** Sand or gravel at this cell, and the whole heap of it, lies on nothing. */
export function hangs(g, x, y, z) {
  for (let n = 0; n < 24; n += 1) { const f = g.f(x, y - 1 - n, z); if (f & F.PASS) return true; if (!(f & F.FALL)) return false; }
  return false;
}
