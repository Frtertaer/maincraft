/**
 * World access for stages: the navigator's Grid (block flags, fast palette reads) plus search and dig times.
 * One table of block properties for the whole bot lives in ../nav/blocks.js.
 */
import { Grid, F } from "../nav/blocks.js";
export { F };

export class Cells {
  constructor(bot) {
    this.bot = bot;
    this.mc = bot.registry;
    this.refresh();
    this.toolCache = new Map();
  }
  /** Chunks come and go: a fresh reader before a batch of reads. */
  refresh() { this.grid = new Grid(this.bot); return this; }
  state(x, y, z) { return this.grid.state(x, y, z); }
  at(x, y, z) { return this.grid.f(x, y, z); }
  name(x, y, z) { return this.grid.name(x, y, z) ?? "unloaded"; }
  is(pos, flag) { this.refresh(); return (this.at(pos.x, pos.y, pos.z) & flag) !== 0; }
  nameAt(pos) { this.refresh(); return this.name(pos.x, pos.y, pos.z); }
  blockOf(state) { return this.mc.blocksByStateId[state]; }

  ids(names) {
    const set = new Set();
    for (const n of [].concat(names)) {
      const b = this.mc.blocksByName[n];
      if (!b) continue; // not in this version
      for (let s = b.minStateId; s <= b.maxStateId; s++) set.add(s);
    }
    return set;
  }

  /**
   * All loaded blocks of the given names, nearest first. Reads section palettes, so a miss costs nothing.
   * The bot sees through stone like any mineflayer bot: the server sends whole chunks.
   */
  find(names, { from = this.bot.entity.position, radius = 160, minY = -64, maxY = 320, limit = 64, filter = null } = {}) {
    const want = this.ids(names);
    const out = [];
    const r2 = radius * radius;
    const cx0 = Math.floor(from.x - radius) >> 4, cx1 = Math.floor(from.x + radius) >> 4;
    const cz0 = Math.floor(from.z - radius) >> 4, cz1 = Math.floor(from.z + radius) >> 4;
    for (let cx = cx0; cx <= cx1; cx++) for (let cz = cz0; cz <= cz1; cz++) {
      const col = this.bot.world.getColumn(cx, cz);
      if (!col) continue;
      for (let sy = 0; sy < col.sections.length; sy++) {
        const y0 = (col.minY ?? 0) + sy * 16;
        if (y0 + 15 < minY || y0 > maxY) continue;
        const sec = col.sections[sy];
        if (!sec) continue;
        if (!this.sectionMayHave(sec, want)) continue;
        for (let i = 0; i < 4096; i++) {
          if (!want.has(this.grid.modern ? sec.data.get(i) : col.getBlockStateId({ x: i & 15, y: y0 + (i >> 8), z: (i >> 4) & 15 }))) continue;
          const x = cx * 16 + (i & 15), z = cz * 16 + ((i >> 4) & 15), y = y0 + (i >> 8);
          if (y < minY || y > maxY) continue;
          const d2 = (x - from.x) ** 2 + (y - from.y) ** 2 + (z - from.z) ** 2;
          if (d2 > r2) continue;
          out.push({ x, y, z, d2 });
        }
      }
    }
    out.sort((a, b) => a.d2 - b.d2);
    if (!filter) return out.slice(0, limit);
    const res = [];
    for (const p of out) { if (filter(p)) { res.push(p); if (res.length >= limit) break; } }
    return res;
  }

  sectionMayHave(sec, want) {
    const pal = sec.data?.palette ?? sec.palette;
    if (pal) return pal.some((s) => want.has(s));
    return sec.data?.value === undefined || want.has(sec.data.value);
  }

  /** Ticks to dig a state with an item (null = hand), standing on the ground, head out of water. */
  digTicks(state, item) {
    const b = this.blockOf(state);
    if (!b || b.hardness == null || b.hardness < 0) return Infinity;
    if (b.hardness === 0) return 0;
    const key = state * 2048 + (item?.type ?? 0);
    let t = item?.nbt || item?.components?.length ? undefined : this.toolCache.get(key);
    if (t === undefined) {
      const harvest = !b.harvestTools || (item && b.harvestTools[item.type]);
      let speed = 1;
      for (const mat of (b.material ?? "").split(";")) {
        const s = this.mc.materials[mat]?.[item?.type];
        if (s) speed = Math.max(speed, s);
      }
      const eff = item ? this.enchant(item, "efficiency") : 0;
      if (speed > 1 && eff) speed += eff * eff + 1;
      const dmg = speed / b.hardness / (harvest ? 30 : 100);
      t = dmg >= 1 ? 0 : Math.ceil(1 / dmg);
      this.toolCache.set(key, t);
    }
    return t;
  }
  /** Level of an enchantment on an item, on any version (1.20.5+ keeps raw component data, see dig-fix in PR #8). */
  enchant(item, name) {
    const c = item.componentMap?.get?.("enchantments") ?? item.components?.find?.((x) => x.type === "enchantments");
    if (c) return c.data?.enchantments?.find((e) => this.bot.registry.enchantments[e.id]?.name === name)?.level ?? 0;
    let list;
    try { list = item.enchants; } catch { return 0; }
    return Array.isArray(list) ? list.find((e) => e.name === name)?.lvl ?? 0 : 0;
  }
  /** Does breaking this state with the item drop anything? */
  harvests(state, item) {
    const b = this.blockOf(state);
    return !b.harvestTools || !!(item && b.harvestTools[item.type]);
  }
}
