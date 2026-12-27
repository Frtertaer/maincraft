/**
 * Mining without X-ray: take ore that was seen, else drive a straight 1x2 tunnel at the best height and watch the walls.
 */
import vec3 from "vec3";
import { Alarm, Fail } from "./errors.js";
import { goal } from "./nav.js";
import { F } from "./cells.js";
import { oreLevels, oreBlocks, oreDrop } from "./versions.js";
const { Vec3 } = vec3;
const SIX = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
const HEAD = [[1, 0], [0, 1], [-1, 0], [0, -1]];

export class Mine {
  constructor(ctx) {
    this.ctx = ctx;
    this.dir = Math.floor(Math.random() * 4);
    this.bad = new Map(); // ore that could not be reached -> tick when it may be tried again
    this.far = 0;
  }

  /** Mine until the inventory holds n of what this ore drops (or `until` says enough). */
  async ore(kind, n, { until = null, y = null } = {}) {
    const c = this.ctx;
    const drop = oreDrop(c.bot.registry, kind);
    const level = y ?? oreLevels(c.bot.registry)[kind].best;
    while (c.inv.count(drop) < n && !until?.()) {
      if (c.inv.freeSlots() < 4) await c.inv.tidy();
      await this.needPick(kind);
      const o = this.next([kind]);
      if (o) { await this.take(o); continue; }
      await this.strip(level, [kind]);
    }
    return true;
  }

  /** A new stone pickaxe when the last one is worn out; stop and say so when no pickaxe that can be had harvests this ore. */
  async needPick(kind) {
    const c = this.ctx;
    const b = c.bot.registry.blocksByName[oreBlocks(kind)[0]];
    const can = () => c.inv.toolFor(b.minStateId, { mustHarvest: true }) !== undefined;
    if (can()) return;
    if (c.inv.has(["cobblestone", "cobbled_deepslate", "blackstone"], 3)) await c.act.make("stone_pickaxe", c.inv.count("stone_pickaxe") + 1);
    if (!can()) throw new Fail("no_pickaxe", kind);
  }

  next(kinds, radius = 40) {
    const c = this.ctx;
    const names = kinds.flatMap(oreBlocks);
    const bare = c.survive.bare();
    return c.sight.known(names, { radius, limit: 1, filter: (p) => (this.bad.get(k(p)) ?? -1) < c.ticks && !c.survive.unsafe(p) && !(bare && this.inCave(p)) })[0] ?? null;
  }
  /** Ore in the wall of a cave: seen by everything that lives there. Without iron on it is left alone. */
  inCave(p) {
    const { cells: C, nav } = this.ctx;
    return SIX.some(([x, y, z]) => C.at(p.x + x, p.y + y, p.z + z) & F.PASS && !nav.isTunnel(p.x + x, p.y + y, p.z + z));
  }

  async take(o) {
    const c = this.ctx;
    const p = new Vec3(o.x, o.y, o.z);
    try {
      await c.nav.go(goal.reach(p, c), { mode: "mole", timeout: 1500, stall: 500 });
      if (!(await c.act.dig(p, { mustHarvest: true }))) throw new Fail("ore_dig");
    } catch (e) {
      // ore that drowns or burns the miner is not worth a second trip
      if (e instanceof Alarm && /drown|lava/.test(e.threat.kind)) this.bad.set(k(o), c.ticks + 24000);
      if (!(e instanceof Fail) || e.reason === "budget" || e.reason === "no_tool") throw e;
      this.bad.set(k(o), c.ticks + 24000);
      return false;
    }
    c.sight.scan();
    await c.act.collect(p.offset(0.5, 0.5, 0.5), { radius: 3, mode: "mole", timeout: 100 });
    if (c.survive.bare()) await c.nav.tight([p]);
    return true;
  }

  /** One leg of a strip mine: down (or up) to the level, then 8 blocks ahead; turns when the way is not solid rock. */
  async strip(level, kinds) {
    const c = this.ctx;
    const f = c.nav.feet();
    const found = () => !!this.next(kinds, 12);
    if (Math.abs(f.y - level) > 2) {
      await c.nav.go(goal.y(level), { mode: "mole", timeout: 6000, until: found });
      return;
    }
    const legs = 8;
    for (let turn = 0; turn < 4; turn++) {
      const [dx, dz] = HEAD[this.dir];
      const to = { x: f.x + dx * legs, z: f.z + dz * legs };
      const ok = await c.nav.go({ done: (x, y, z) => x === to.x && z === to.z, h: (x, y, z) => (Math.abs(x - to.x) + Math.abs(z - to.z)) * 3.6 }, { mode: "mole", timeout: 900, stall: 500, soft: true, strict: true, until: found, plan: { minY: level - 2, maxY: level + 2, maxNodes: 6000 } });
      if (ok) {
        this.far += legs;
        await this.closeBehind(dx, dz);
        if (this.far > 160) { this.far = 0; this.dir = (this.dir + 1) % 4; }
        return;
      }
      this.dir = (this.dir + 1) % 4;
      this.far = 0;
    }
    // boxed in by caves or water: move to another place first
    const [dx, dz] = HEAD[this.dir];
    await c.nav.go(goal.xz({ x: f.x + dx * 32, z: f.z + dz * 32 }, 3), { mode: "mole", timeout: 3000, until: found });
  }

  /** Two blocks behind: nothing that spawns in the old tunnel can follow. */
  async closeBehind(dx, dz) {
    const c = this.ctx;
    const f = c.nav.feet();
    const cell = new Vec3(f.x - dx, f.y, f.z - dz);
    if (c.inv.countBlocks() > 8 && c.cells.refresh().at(cell.x, cell.y, cell.z) & F.PASS) await c.nav.plug(cell);
  }
}
const k = (p) => `${p.x},${p.y},${p.z}`;
