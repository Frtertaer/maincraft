// Быстрый доступ к блокам по состоянию: проходимо, твёрдо, опасно, копаемо, ставится.
import vec3 from "vec3";
const { Vec3 } = vec3;

const OPEN = 0;
const SOLID = 1;
const PART = 2; // твёрдое, но не полный куб (решётка, факел на стене, сундук)
const LIQUID = 3;
const HARM = 4; // огонь, лава, портал
const THIN = /^(fire|soul_fire|lava|end_portal|nether_portal|sweet_berry_bush|wither_rose|powder_snow)$/;
const VOID = 5; // чанк не загружен

export class World {
  constructor(bot) {
    this.bot = bot;
    this.minY = bot.game.minY ?? 0;
    this.cls = new Map();
    this.cols = new Map();
    this.colsAt = 0;
  }

  _column(cx, cz) {
    const now = Date.now();
    if (now - this.colsAt > 1000) {
      this.cols.clear();
      this.colsAt = now;
    }
    const k = cx * 100003 + cz;
    let c = this.cols.get(k);
    if (c === undefined) {
      c = this.bot.world.getColumn(cx, cz) || null;
      this.cols.set(k, c);
    }
    return c;
  }

  state(x, y, z) {
    const c = this._column(x >> 4, z >> 4);
    if (!c) return -1;
    if (y < this.minY) return 0;
    this._p = this._p || new Vec3(0, 0, 0);
    this._p.x = x & 15;
    this._p.y = y;
    this._p.z = z & 15;
    return c.getBlockStateId(this._p);
  }

  kind(x, y, z) {
    const s = this.state(x, y, z);
    if (s < 0) return VOID;
    let k = this.cls.get(s);
    if (k === undefined) {
      const reg = this.bot.registry;
      const def = reg.blocksByStateId[s];
      const name = def?.name || "air";
      if (/(^|_)air$/.test(name)) k = OPEN;
      else if (/^(water|bubble_column)$/.test(name)) k = LIQUID;
      else if (/^(lava|fire|soul_fire|end_portal|nether_portal|cactus|magma_block|sweet_berry_bush|wither_rose|powder_snow|campfire)$/.test(name)) k = HARM;
      else if (def.boundingBox === "empty") k = OPEN;
      else {
        const b = this.bot.blockAt(new Vec3(x, y, z));
        const sh = b?.shapes || [];
        k = sh.length === 0 ? OPEN : sh.length === 1 && sh[0].join() === "0,0,0,1,1,1" ? SOLID : PART;
      }
      this.cls.set(s, k);
    }
    return k;
  }

  name(x, y, z) {
    const s = this.state(x, y, z);
    return s < 0 ? null : this.bot.registry.blocksByStateId[s]?.name || "air";
  }

  loaded(x, z) {
    return !!this._column(x >> 4, z >> 4);
  }
  open(x, y, z) {
    const k = this.kind(x, y, z);
    return k === OPEN || k === LIQUID;
  }
  solid(x, y, z) {
    const k = this.kind(x, y, z);
    return k === SOLID || k === PART;
  }
  full(x, y, z) {
    return this.kind(x, y, z) === SOLID;
  }
  harm(x, y, z) {
    return this.kind(x, y, z) === HARM;
  }
  breakable(x, y, z) {
    const n = this.name(x, y, z);
    if (!n || !this.solid(x, y, z)) return false;
    return !/^(bedrock|obsidian|crying_obsidian|barrier|end_portal_frame|reinforced_deepslate|.*command_block|chest|ender_chest)$/.test(n);
  }

  // Верхний твёрдый блок столбца не выше top; null, если пустота или не загружено.
  surface(x, z, top = 128) {
    if (!this.loaded(x, z)) return null;
    for (let y = top; y >= this.minY; y -= 1) if (this.solid(x, y, z)) return y;
    return null;
  }
  // Можно ли стоять ногами в клетке.
  stand(x, y, z) {
    return this.solid(x, y - 1, z) && this.open(x, y, z) && this.open(x, y + 1, z) && !this.harm(x, y - 1, z);
  }
  // Глубина падения рядом с клеткой: сколько пусто под ней (до 12).
  drop(x, y, z) {
    for (let i = 1; i <= 12; i += 1) if (!this.open(x, y - i, z)) return i - 1;
    return 12;
  }

  // Первый твёрдый блок на отрезке a->b (шаг мелкий), с учётом формы решёток. null — путь свободен.
  hit(a, b, { ignore = null } = {}) {
    const d = b.minus(a);
    const len = d.norm();
    const n = Math.max(1, Math.ceil(len / 0.12));
    let last = null;
    for (let i = 0; i <= n; i += 1) {
      const p = a.plus(d.scaled(i / n));
      const c = p.floored();
      const kd = this.kind(c.x, c.y, c.z);
      if (kd === VOID || kd === OPEN || kd === LIQUID) continue;
      if (kd === HARM && THIN.test(this.name(c.x, c.y, c.z) || "")) continue; // сквозь огонь видно и взрыв достаёт
      if (ignore && ignore(c)) continue;
      if (kd === PART) {
        const key = `${c.x},${c.y},${c.z}`;
        if (last?.key !== key) last = { key, block: this.bot.blockAt(c) };
        const q = p.minus(c);
        const inside = (last.block?.shapes || []).some((s) => q.x >= s[0] - 0.02 && q.x <= s[3] + 0.02 && q.y >= s[1] - 0.02 && q.y <= s[4] + 0.02 && q.z >= s[2] - 0.02 && q.z <= s[5] + 0.02);
        if (!inside) continue;
      }
      return { cell: c, at: p, dist: (len * i) / n };
    }
    return null;
  }
}
