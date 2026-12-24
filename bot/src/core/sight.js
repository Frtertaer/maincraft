/**
 * What the bot has honestly SEEN. The server sends whole chunks, so any mineflayer bot could read ores through stone.
 * With `fair` on (default) stages may only pick targets from here: a block counts as seen when one of its faces is open
 * and there is a clear line from the eyes to it. The memory keeps what was seen earlier.
 * Path safety (nav) still reads chunk data directly: it never picks a target there, it only refuses to dig into lava.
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
];

export class Sight {
  constructor(ctx, { fair = true, range = 64 } = {}) {
    this.ctx = ctx;
    this.fair = fair;
    this.range = range;
    this.seen = new Map(); // "x,y,z" -> name
    this.checked = new Map(); // cell -> tick of the last failed look
    this.lastScan = -1e9;
  }

  /** Look around: cheap, sections without notable blocks are skipped by their palette. */
  scan(names = NOTABLE, { range = this.range, budget = 1500 } = {}) {
    const { ctx } = this;
    const C = ctx.cells;
    const eye = ctx.act.eye();
    this.lastScan = ctx.ticks;
    let n = 0, found = 0;
    for (const p of C.find(names, { radius: range, limit: 6000 })) {
      const k = `${p.x},${p.y},${p.z}`;
      if (this.seen.has(k)) continue;
      const last = this.checked.get(k);
      if (last !== undefined && ctx.ticks - last < 40 && p.d2 > 64) continue;
      if (++n > budget) break;
      if (this.visible(p, eye)) { this.seen.set(k, C.name(p.x, p.y, p.z)); this.checked.delete(k); found++; } else this.checked.set(k, ctx.ticks);
    }
    if (this.checked.size > 50000) this.checked.clear();
    return found;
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
    const C = this.ctx.cells;
    C.refresh();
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
  forgetWorld() { this.seen.clear(); this.checked.clear(); }
}
