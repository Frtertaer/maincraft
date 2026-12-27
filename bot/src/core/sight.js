/**
 * What the bot has honestly SEEN. The server sends whole chunks, so any mineflayer bot could read ores through stone.
 * With `fair` on (default) stages may only pick targets from here: a block counts as seen when one of its faces is open
 * and there is a clear line from the eyes to it. The memory keeps what was seen earlier.
 * Path safety (nav) still reads chunk data directly: it never picks a target there, it only refuses to dig into lava.
 *
 * Cost: notable blocks are indexed once per chunk section (again after a change in it), a scan only casts rays to
 * open faces, a few dozen per call.
 */
import vec3 from "vec3";
import { F } from "./cells.js";
const { Vec3 } = vec3;

const FACES = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
/** Everything a stage may want to remember. Names missing in the running version are ignored. */
export const NOTABLE = [
  "coal_ore", "deepslate_coal_ore", "iron_ore", "deepslate_iron_ore", "gold_ore", "deepslate_gold_ore", "nether_gold_ore", "diamond_ore", "deepslate_diamond_ore",
  "obsidian", "crying_obsidian", "lava", "gravel", "spawner", "chest", "hay_block", "bell", "nether_bricks", "nether_brick_fence", "end_portal_frame",
  "polished_blackstone_bricks", "gilded_blackstone", "warped_nylium", "warped_stem", "crimson_nylium", "stone_bricks", "nether_portal", "end_portal", "ancient_debris",
  "cobweb", // string for the bow
];
const key = (x, y, z) => `${x},${y},${z}`;

export class Sight {
  constructor(ctx, { fair = true, range = 64 } = {}) {
    this.ctx = ctx;
    this.fair = fair;
    this.range = range;
    this.seen = new Map(); // "x,y,z" -> name
    this.index = new Map(); // "cx,sy,cz" -> [{x,y,z}] notable blocks with an open face
    this.lastScan = -1e9;
    this.turn = 0;
    this.want = ctx.cells.ids(NOTABLE);
    const { bot } = ctx;
    bot.on("chunkColumnLoad", (p) => this.dropColumn(p.x >> 4, p.z >> 4));
    bot.on("chunkColumnUnload", (p) => this.dropColumn(p.x >> 4, p.z >> 4));
    bot.on("blockUpdate", (a, b) => { const p = (b ?? a)?.position; if (p) this.touch(p); });
  }
  dropColumn(cx, cz) {
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) for (let sy = 0; sy < 24; sy++) this.index.delete(`${cx + dx},${sy},${cz + dz}`);
  }
  touch(p) {
    const minY = this.ctx.cells.grid.minY;
    for (const [dx, dy, dz] of [[0, 0, 0], ...FACES]) this.index.delete(`${(p.x + dx) >> 4},${(p.y + dy - minY) >> 4},${(p.z + dz) >> 4}`);
  }

  section(cx, sy, cz, C) {
    const k = `${cx},${sy},${cz}`;
    let list = this.index.get(k);
    if (list) return list;
    list = [];
    const col = this.ctx.bot.world.getColumn(cx, cz);
    const sec = col?.sections[sy];
    if (sec && C.sectionMayHave(sec, this.want)) {
      const y0 = C.grid.minY + sy * 16;
      for (let i = 0; i < 4096; i++) {
        const x = cx * 16 + (i & 15), z = cz * 16 + ((i >> 4) & 15), y = y0 + (i >> 8);
        if (!this.want.has(C.state(x, y, z))) continue;
        const f = C.at(x, y, z);
        if (f & F.LAVA) { if (C.at(x, y + 1, z) & F.LAVA) continue; } // the surface of a pool is enough
        if (FACES.some(([dx, dy, dz]) => C.at(x + dx, y + dy, z + dz) & F.PASS)) list.push({ x, y, z });
      }
    }
    this.index.set(k, list);
    return list;
  }

  /** Index what lies within `range` ahead of a far look, a few milliseconds at a time. True while there is more to do. */
  prepare(range) {
    const C = this.ctx.cells.refresh(), eye = this.ctx.act.eye(), t0 = performance.now();
    const r = Math.ceil(range / 16), ex = Math.floor(eye.x) >> 4, ez = Math.floor(eye.z) >> 4, ey = (Math.floor(eye.y) - C.grid.minY) >> 4;
    for (let cx = ex - r; cx <= ex + r; cx++) for (let cz = ez - r; cz <= ez + r; cz++) for (let sy = Math.max(0, ey - r); sy <= ey + r; sy++) {
      if (this.index.has(`${cx},${sy},${cz}`)) continue;
      if (performance.now() - t0 > 8) return true;
      this.section(cx, sy, cz, C);
    }
    return false;
  }

  /** Look around. Called by the agent every 20 ticks; call it yourself after opening a wall. `only`: a Set of names to look for, so that a sea of lava does not take all the rays. */
  scan({ range = this.range, rays = 60, only = null } = {}) {
    const C = this.ctx.cells.refresh();
    const eye = this.ctx.act.eye();
    this.lastScan = this.ctx.ticks;
    const minY = C.grid.minY;
    const near = [];
    const r = Math.ceil(range / 16);
    const ex = Math.floor(eye.x) >> 4, ez = Math.floor(eye.z) >> 4, ey = (Math.floor(eye.y) - minY) >> 4;
    let built = 0;
    for (let cx = ex - r; cx <= ex + r; cx++) for (let cz = ez - r; cz <= ez + r; cz++) for (let sy = Math.max(0, ey - r); sy <= ey + r; sy++) {
      const k = `${cx},${sy},${cz}`;
      if (!this.index.has(k) && ++built > 24 && !(Math.abs(cx - ex) <= 1 && Math.abs(cz - ez) <= 1 && Math.abs(sy - ey) <= 1)) continue; // the rest next time
      for (const p of this.section(cx, sy, cz, C)) {
        const d2 = (p.x + 0.5 - eye.x) ** 2 + (p.y + 0.5 - eye.y) ** 2 + (p.z + 0.5 - eye.z) ** 2;
        if (d2 <= range * range && !this.seen.has(key(p.x, p.y, p.z)) && (!only || only.has(C.name(p.x, p.y, p.z)))) near.push({ p, d2 });
      }
    }
    near.sort((a, b) => a.d2 - b.d2);
    let found = 0;
    // the nearest are checked every time, the far ones in turns
    const always = Math.min(near.length, rays >> 1);
    const rest = near.length - always;
    for (let i = 0; i < Math.min(near.length, rays); i++) {
      const { p } = near[i < always ? i : always + ((this.turn + i) % rest)];
      if (this.visible(p, eye)) { this.seen.set(key(p.x, p.y, p.z), C.name(p.x, p.y, p.z)); found++; }
    }
    this.turn += rays - always;
    return found;
  }

  /** Look for blocks of any names right now, nearest first; the same rules of sight, nothing is remembered. */
  look(names, { radius = this.range, limit = 1, minY, maxY, filter = null, tries = 600 } = {}) {
    const eye = this.ctx.act.eye();
    const C = this.ctx.cells.refresh();
    let n = 0;
    const open = (p) => FACES.some(([dx, dy, dz]) => C.at(p.x + dx, p.y + dy, p.z + dz) & F.PASS);
    return C.find(names, { radius, minY, maxY, limit, filter: (p) => (!filter || filter(p)) && n < tries && (!this.fair || (open(p) && n++ < tries && this.visible(p, eye))) });
  }

  visible(p, eye = this.ctx.act.eye()) {
    const C = this.ctx.cells;
    for (const [dx, dy, dz] of FACES) {
      const f = new Vec3(p.x + 0.5 + dx * 0.5, p.y + 0.5 + dy * 0.5, p.z + 0.5 + dz * 0.5);
      if ((eye.x - f.x) * dx + (eye.y - f.y) * dy + (eye.z - f.z) * dz <= 0) continue;
      if (!(C.at(p.x + dx, p.y + dy, p.z + dz) & F.PASS)) continue;
      if (this.ctx.act.clearLine(eye, f, p, C)) return true;
    }
    return false;
  }

  /** Known blocks of these names, nearest first. Forgets the ones that are gone. */
  known(names, { from = this.ctx.bot.entity.position, radius = 1e9, limit = 64, filter = null } = {}) {
    if (!this.fair) return this.ctx.cells.find(names, { from, radius: Math.min(radius, 160), limit, filter });
    const want = new Set([].concat(names));
    const C = this.ctx.cells.refresh();
    const out = [];
    for (const [k, name] of this.seen) {
      if (!want.has(name)) continue;
      const [x, y, z] = k.split(",").map(Number);
      const now = C.name(x, y, z);
      if (now !== "unloaded" && now !== name) { this.seen.delete(k); continue; }
      const d2 = (x - from.x) ** 2 + (y - from.y) ** 2 + (z - from.z) ** 2;
      if (d2 > radius * radius) continue;
      const p = { x, y, z, d2, name };
      if (!filter || filter(p)) out.push(p);
    }
    return out.sort((a, b) => a.d2 - b.d2).slice(0, limit);
  }
  forgetWorld() { this.seen.clear(); this.index.clear(); }
}
