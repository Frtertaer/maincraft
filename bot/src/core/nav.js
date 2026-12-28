/**
 * Movement for stages. The navigator itself (A* with digging, bridges, water; tick-by-tick walker) is ../nav, written in
 * the End portal task (claude/bot-end-portal, 739db73). This wrapper adds the tunnel mode, the survival guard and errors:
 *
 *   await c.nav.go(goal, { mode, timeout, until })   returns true or throws Fail("nav_...") / Alarm / Dead
 *
 *   mode "walk"  surface: sprints, digs only when it is cheaper
 *   mode "mole"  tunnel: stays in solid rock, never opens water, avoids caves, remembers its own tunnels
 */
import vec3 from "vec3";
import { Traveller } from "../nav/travel.js";
import { startCell, stopMoving } from "../nav/walk.js";
import { MNAME, goalXZ, goalNear, goalBlock, goalAway } from "../nav/astar.js";
import { Alarm, Dead, Fail } from "./errors.js";
import { F } from "./cells.js";

const { Vec3 } = vec3;
/** Passable for a body or a ball: air, a slab, lava, and a flame (water is a wall of its own kind). */
const gap = (f) => (f & (F.PASS | F.LOW | F.LAVA)) !== 0 || ((f & F.HURT) !== 0 && (f & F.REPL) !== 0);
const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const SIX = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
const RUN = 3.6;
/** Work needs a floor: swimming on the spot sinks, and a dig there takes 25 times longer. */
const onFloor = (C, g) => (g.list ? goal.any(g.list.map((x) => onFloor(C, x))) : !g.floor ? g : {
  h: g.h,
  done: (x, y, z) => !(C.at(x, y + 1, z) & F.WATER) && (!(C.at(x, y, z) & F.WATER) || !!(C.at(x, y - 1, z) & F.STAND)) && g.done(x, y, z),
});
const flat = (dx, dz) => (Math.abs(dx) + Math.abs(dz)) * RUN;

export const MODES = {
  walk: { dive: 150 },
  mole: { cave: 16, openAir: 12, wet: 5000, waterCell: 120, dive: 150, maxDrop: 2, weight: 5, maxNodes: 80000 },
};

/** Without iron on, a cave is where the run ends: rather twenty blocks of solid rock than one step through it. */
const BARE = { cave: 45, openAir: 70, weight: 3, wet: Infinity };
/** The first try: not a single step through air that is not our own tunnel. Out of a cave this means straight into its wall. */
const SOLID = { ...BARE, cave: 60, openAir: Infinity };

export const goal = {
  xz: (p, r = 1) => goalXZ(p.x, p.z, r),
  near: (p, r = 1) => goalNear(p.x, p.y, p.z, r),
  at: (p) => goalBlock(p.x, p.y, p.z),
  away: goalAway,
  y: (level) => ({ done: (x, y) => y === level, h: (x, y) => Math.abs(y - level) * 5 }),
  /** Beside the block with the arm in reach, or under it. On top of it only when the ground below is solid (needs c). */
  reach: (p, c = null) => ({
    floor: true,
    done: (x, y, z) => {
      if (x === p.x && z === p.z && y === p.y + 1 && !(c && c.cells.at(p.x, p.y - 1, p.z) & F.STAND)) return false;
      const d = Math.abs(x - p.x) + Math.abs(z - p.z), dy = p.y - y;
      return (d === 1 && dy >= -1 && dy <= 2) || (d === 0 && dy >= 2 && dy <= 3) || (d === 0 && dy === -1);
    },
    h: (x, y, z) => flat(Math.max(0, Math.abs(x - p.x) + Math.abs(z - p.z) - 1), 0) + Math.max(0, Math.abs(y - p.y) - 2) * 3,
  }),
  /** In arm's reach with a clear line from the eyes to an open face: enough for a log, a chest, a furnace. */
  sight: (c, p) => {
    const C = c.cells.refresh();
    return {
      floor: true,
      done: (x, y, z) => {
        const eye = new Vec3(x + 0.5, y + 1.62, z + 0.5);
        if (eye.distanceTo(new Vec3(p.x + 0.5, p.y + 0.5, p.z + 0.5)) > 4.2) return false;
        return SIX.some(([dx, dy, dz]) => {
          if (!(C.at(p.x + dx, p.y + dy, p.z + dz) & F.PASS)) return false;
          const f = new Vec3(p.x + 0.5 + dx * 0.5, p.y + 0.5 + dy * 0.5, p.z + 0.5 + dz * 0.5);
          return (eye.x - f.x) * dx + (eye.y - f.y) * dy + (eye.z - f.z) * dz > 0 && c.act.clearLine(eye, f, p, C);
        });
      },
      h: (x, y, z) => Math.max(0, Math.abs(x - p.x) + Math.abs(z - p.z) - 4) * RUN + Math.max(0, Math.abs(y - p.y) - 5) * 3,
    };
  },
  /** The head is in the air, or will be: a cell that is dug out and has no water beside or above it stays dry. */
  air: (c) => {
    const C = c.cells.refresh();
    const wet = (x, y, z) => (C.at(x + 1, y, z) | C.at(x - 1, y, z) | C.at(x, y, z + 1) | C.at(x, y, z - 1) | C.at(x, y + 1, z)) & (F.WATER | F.LAVA | F.FALL);
    return { h: () => 0, done: (x, y, z) => { const f = C.at(x, y + 1, z); if (f & F.DIG && !(f & (F.PASS | F.LOW))) return !wet(x, y + 1, z); return !!(f & F.PASS) && !(f & F.WATER) && !!((C.at(x, y - 1, z) | C.at(x, y, z)) & (F.STAND | F.WATER)); } };
  },
  /** Dry ground with a neighbour cell where a table or a furnace can stand (free, or solid rock for a niche). */
  workplace: (c) => {
    const C = c.cells.refresh();
    const dry = (x, y, z) => !SIX.some(([dx, dy, dz]) => C.at(x + dx, y + dy, z + dz) & (F.WATER | F.LAVA));
    return {
      h: () => 0,
      done: (x, y, z) => !((C.at(x, y, z) | C.at(x, y + 1, z)) & (F.WATER | F.LAVA)) && !!(C.at(x, y - 1, z) & F.STAND) && DIRS.some(([dx, dz]) => {
        const f = C.at(x + dx, y, z + dz);
        return (f & F.REPL && !(f & (F.WATER | F.LAVA)) && C.at(x + dx, y - 1, z + dz) & F.STAND) || (f & F.DIG && !(f & F.PASS) && dry(x + dx, y, z + dz));
      }),
    };
  },
  any: (list) => ({ list, done: (x, y, z) => list.some((g) => g.done(x, y, z)), h: (x, y, z) => Math.min(...list.map((g) => g.h(x, y, z))) }),
};

export class Nav {
  constructor(ctx) {
    this.ctx = ctx;
    this.tunnel = new Set();
    this.threat = null;
    this.trip = new Traveller(ctx.bot, { guard: () => this.guard(), avoid: () => ctx.survive.zones(), log: (t) => ctx.journal.log("nav", { text: t }) });
    this.trip.walker.onStep = (a, b) => ctx.track(`${MNAME[b.t]} ${a.x},${a.y},${a.z}>${b.x},${b.y},${b.z}`);
    // the walker digs and places through the same hands as the stages: one implementation, one set of checks
    const h = this.trip.walker.hands;
    h.equip = (item) => ctx.act.hold(item);
    h.dig = (x, y, z) => ctx.act.dig(new Vec3(x, y, z));
    h.place = (x, y, z, item) => ctx.act.place(new Vec3(x, y, z), { item: item?.name ?? null });
  }
  get bot() { return this.ctx.bot; }

  guard() {
    const c = this.ctx;
    if (c.dead) return "dead";
    if (c.gone) return "gone";
    this.threat = c.survive.check();
    if (this.threat) return "alarm";
    // inside a handler the alarms are off, but nobody walks on under water without air
    if (!c.survive.enabled && c.survive.step !== "surface" && (c.bot.oxygenLevel ?? 20) < 8 && c.survive.headWet()) return "air";
    if (c.ticks > c.deadline && c.survive.enabled) return "budget";
    return null;
  }

  /** The cell the feet are in. */
  feet() { const s = startCell(this.bot); return new Vec3(s.x, s.y, s.z); }

  go(target, opt) { return this.ctx.spend(`go.${opt?.mode ?? "walk"}`, () => this._go(target, opt)); }
  async _go(target, { mode = "walk", timeout = 6000, until = null, plan = {}, sprint = true, stall = 1800, soft = false, strict = false, tries = undefined } = {}) {
    const c = this.ctx;
    const run = (extra, maxFails) => this.trip.go(onFloor(c.cells.refresh(), target), {
      timeoutMs: timeout * 50, stall: stall * 50, until, maxFails, sprint: sprint && mode === "walk",
      plan: { maxMs: 3000 * c.speed(), ...MODES[mode], ...extra, own: (x, y, z) => this.isTunnel(x, y, z), ...plan },
    });
    const bare = mode === "mole" && c.survive.bare();
    this.mode = mode;
    const lost = () => !r.ok && /^no-(path|progress)$/.test(r.reason);
    // two throws of a trident kill whoever has no iron on: a river is walked round as long as the way round is not much longer
    const f0 = this.feet(), shy = mode === "walk" && c.survive.bare() && !this.bot.entity.isInWater && !(c.cells.refresh().at(f0.x, f0.y, f0.z) & F.WATER);
    let r = await run(bare ? SOLID : shy ? { swim: 18 } : {}, bare ? 1 : tries);
    if (bare && !strict && lost()) r = await run(BARE);
    if (bare && !strict && !soft && lost()) r = await run({});
    this.mode = null;
    this.halt();
    if (r.ok) return true;
    if (r.reason === "alarm" && this.threat) throw new Alarm(this.threat);
    if (r.reason === "dead" || c.dead) throw new Dead();
    if (r.reason === "gone") throw new Error(c.gone);
    if (r.reason === "budget") throw new Fail("budget");
    if (soft) return false;
    throw new Fail(`nav_${r.reason}`, `at ${this.feet()}`);
  }

  isTunnel(x, y, z) { return this.tunnel.has(key(x, y, z)); }
  markTunnel(x, y, z) {
    this.tunnel.add(key(x, y, z));
    if (this.tunnel.size > 60000) this.tunnel.delete(this.tunnel.values().next().value);
  }

  halt() { stopMoving(this.bot); }
  async settle() {
    this.halt();
    for (let i = 0; i < 20 && !this.bot.entity.onGround && !this.bot.entity.isInWater; i++) await this.ctx.tick();
  }
  async center() { const f = this.feet(); return this.trip.walker.center(f.x, f.z, 0.15, 30); }

  /** Close one neighbour column (feet and head) so that nothing walks in. */
  async plug(cell) {
    const { cells: C, act } = this.ctx;
    let ok = true;
    // over a drop there is nothing to lean the wall on: lay its foot against our own floor first
    if (C.refresh().at(cell.x, cell.y, cell.z) & (F.PASS | F.LOW) && C.at(cell.x, cell.y - 1, cell.z) & F.PASS) await act.place(new Vec3(cell.x, cell.y - 1, cell.z));
    for (const y of [cell.y, cell.y + 1]) if (gap(C.refresh().at(cell.x, y, cell.z))) ok = (await act.place(new Vec3(cell.x, y, cell.z))) && ok;
    return ok;
  }
  /** Wall in the current cell: sides, floor, roof. */
  async bunker(from = null) {
    const { cells: C, act } = this.ctx;
    await this.settle();
    const f = this.feet();
    const p = this.bot.entity.position;
    if (Math.max(Math.abs(p.x - f.x - 0.5), Math.abs(p.z - f.z - 0.5)) > 0.19) await this.center();
    let ok = true;
    // the side the danger comes from goes up first
    const side = from ? [...DIRS].sort((a, b) => b[0] * (from.x - p.x) + b[1] * (from.z - p.z) - a[0] * (from.x - p.x) - a[1] * (from.z - p.z)) : DIRS;
    for (const [dx, dz] of side) ok = (await this.plug(new Vec3(f.x + dx, f.y, f.z + dz))) && ok;
    const open = (y) => gap(C.refresh().at(f.x, y, f.z));
    if (open(f.y - 1)) ok = (await act.place(new Vec3(f.x, f.y - 1, f.z))) && ok;
    if (open(f.y + 2) && !(await act.place(new Vec3(f.x, f.y + 2, f.z), { tries: 1 }))) {
      // open sky: a block on top of one wall, put there in a jump, then the roof leans on it
      let up = false;
      for (const [dx, dz] of DIRS) if ((up = await act.placeInJump(new Vec3(f.x + dx, f.y + 2, f.z + dz)))) break;
      ok = up && (await act.place(new Vec3(f.x, f.y + 2, f.z))) && ok;
    }
    return ok;
  }
  /** Holes from our tunnel into a cave: what was not dug by us and lies open next to the body gets a block. */
  async tight(extra = []) {
    const { cells: C, act, inv } = this.ctx;
    await this.settle();
    const f = this.feet();
    let n = 0;
    for (const p of [...extra, ...DIRS.flatMap(([dx, dz]) => [new Vec3(f.x + dx, f.y, f.z + dz), new Vec3(f.x + dx, f.y + 1, f.z + dz)]), new Vec3(f.x, f.y + 2, f.z)]) {
      if (inv.countBlocks() < 6) break;
      const own = extra.includes(p) ? !SIX.some(([x, y, z]) => C.at(p.x + x, p.y + y, p.z + z) & F.PASS && !this.isTunnel(p.x + x, p.y + y, p.z + z)) : this.isTunnel(p.x, p.y, p.z);
      if (own || !(C.refresh().at(p.x, p.y, p.z) & F.PASS)) continue;
      if (await act.place(p, { tries: 1 })) n++;
    }
    return n;
  }
  sealed() {
    const C = this.ctx.cells.refresh();
    const f = this.feet();
    const open = (x, y, z) => gap(C.at(x, y, z));
    return !DIRS.some(([dx, dz]) => open(f.x + dx, f.y, f.z + dz) || open(f.x + dx, f.y + 1, f.z + dz)) && !open(f.x, f.y + 2, f.z) && !open(f.x, f.y - 1, f.z);
  }
}
const key = (x, y, z) => ((x + 4194304) * 8388608 + (z + 4194304)) * 512 + (y + 64);
