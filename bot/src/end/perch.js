/**
 * Endermen from a post. The bot stands on a column of four blocks: an enderman is 2.9 tall and its arms do not reach up,
 * so nobody around the foot can touch it, while the sword reaches three blocks down to their heads. Four blocks and
 * four seconds per post, so the post goes where an enderman was seen, not the other way round.
 */
import vec3 from "vec3";
import { goal } from "../core/nav.js";
import { F } from "../core/cells.js";
import { screams } from "../core/survive.js";
import { burrow, repel } from "../nether/roam.js";
const { Vec3 } = vec3;

const HEAD = 2.55; // eye height of an enderman
const TALL = 4; // three is enough for one that stands still, but a blow throws it a block up and its arms with it

export class Perch {
  constructor(c) { this.c = c; this.top = null; this.foot = null; this.kills = 0; this.been = []; this.skip = new Map(); this.bad = new Set(); }

  /** Endermen in sight, nearest first. */
  targets(r = 60, eye = this.c.act.eye()) {
    const { c } = this;
    return Object.values(c.bot.entities)
      .filter((e) => e.name === "enderman" && e.isValid && (this.skip.get(e.id) ?? -1) < c.ticks && dist(e.position, eye) < r && c.act.clearLine(eye, e.position.offset(0, HEAD, 0)))
      .sort((a, b) => dist(a.position, eye) - dist(b.position, eye));
  }
  near(r) { const { c } = this; return Object.values(c.bot.entities).filter((e) => e.name === "enderman" && e.isValid && c.survive.gap(e) < r).sort((a, b) => c.survive.gap(a) - c.survive.gap(b)); }

  /**
   * Floor cell for the column. All floors within two blocks are at most one block above it, most of them level; the
   * top is four blocks above the highest of them. With `need` an enderman must be visible from the top.
   */
  site(r = 9, need = true) {
    const { c } = this;
    const C = c.cells.refresh();
    const f = c.nav.feet();
    const seen = Object.values(c.bot.entities).filter((e) => e.name === "enderman" && e.isValid && dist(e.position, c.bot.entity.position) < 60);
    // every ledge from which arms could reach the top counts, up to five blocks above the foot
    const floor = (x, y, z) => { for (let h = 6; h >= -3; h--) if (C.at(x, y + h - 1, z) & F.STAND && C.at(x, y + h, z) & F.PASS && C.at(x, y + h + 1, z) & F.PASS) return h; return null; };
    const list = [];
    for (let dx = -r; dx <= r; dx++) for (let dz = -r; dz <= r; dz++) for (let dy = -3; dy <= 3; dy++) {
      const x = f.x + dx, y = f.y + dy, z = f.z + dz;
      if (!(C.at(x, y - 1, z) & F.STAND) || C.at(x, y - 1, z) & F.FALL || this.bad.has(`${x},${y},${z}`)) continue;
      let up = 0, level = 0, ok = true;
      for (let a = -2; ok && a <= 2; a++) for (let b = -2; ok && b <= 2; b++) {
        if (C.at(x + a, y - 1, z + b) & F.LAVA || C.at(x + a, y, z + b) & (F.LAVA | F.WATER)) ok = false;
        const h = floor(x + a, y, z + b);
        if (h === null) continue;
        if (h > 1) ok = false;
        else { up = Math.max(up, h); if (Math.abs(a) <= 1 && Math.abs(b) <= 1 && h > -1) level++; }
      }
      if (!ok || level < 6) continue;
      const top = y + TALL + up;
      for (let h = y; ok && h <= top + 2; h++) if (!(C.at(x, h, z) & F.PASS) || C.at(x, h, z) & F.WATER) ok = false;
      if (!ok) continue;
      const eye = new Vec3(x + 0.5, top + 1.62, z + 0.5);
      const n = seen.filter((e) => c.act.clearLine(eye, e.position.offset(0, HEAD, 0), null, C)).length;
      if (n || !need) list.push({ x, y, z, top, n, s: Math.hypot(dx, dz) + Math.abs(dy) * 2 + up - Math.min(n, 3) });
    }
    list.sort((a, b) => a.s - b.s);
    if (!need) return list[0] ?? null;
    for (let i = 0, n = 0; i < list.length && n < 8; i++) {
      const p = list[i];
      if (list.slice(0, i).some((q) => q.no && Math.hypot(q.x - p.x, q.z - p.z) < 3 && q.y === p.y)) continue; // the same ground as one that was no good
      n++;
      const area = this.ground(p);
      if (seen.some((e) => dist(e.position, new Vec3(p.x, p.y, p.z)) < 34 && this.comes(e, area))) return p;
      p.no = true;
    }
    return null;
  }

  /**
   * Ground from which something three blocks tall can walk up to this cell: one step up, three down. Only those who stand
   * on it come when they are called; the others stay angry somewhere near, and there is no peace any more.
   */
  ground(p, far = 32) {
    const C = this.c.cells.refresh();
    const fits = (x, y, z) => [0, 1, 2].every((h) => C.at(x, y + h, z) & F.PASS && !(C.at(x, y + h, z) & (F.LAVA | F.WATER))) && !!(C.at(x, y - 1, z) & F.STAND);
    const seen = new Set(), queue = [];
    const add = (x, y, z) => { const k = `${x},${y},${z}`; if (!seen.has(k) && fits(x, y, z)) { seen.add(k); queue.push([x, y, z]); } };
    // the column will stand on the cell itself: its neighbours count
    for (const [dx, dz] of SIDES) for (const dy of [0, 1, -1]) add(p.x + dx, p.y + dy, p.z + dz);
    for (let i = 0; i < queue.length && i < 6000; i++) {
      const [x, y, z] = queue[i];
      if (Math.abs(x - p.x) > far || Math.abs(z - p.z) > far) continue;
      for (const [dx, dz] of SIDES) for (let dy = -1; dy <= 3; dy++) add(x + dx, y + dy, z + dz);
    }
    return seen;
  }
  /** Does it stand on that ground? */
  comes(e, ground = this.area) {
    if (!ground) return true;
    const x = Math.floor(e.position.x), y = Math.floor(e.position.y + 0.1), z = Math.floor(e.position.z);
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) for (const dy of [0, 1, -1]) if (ground.has(`${x + dx},${y + dy},${z + dz}`)) return true;
    return false;
  }

  /** Walk to the site and raise the column. */
  async climb(s, calm = async () => {}) {
    const { c } = this;
    const floor = new Vec3(s.x, s.y, s.z);
    this.top = new Vec3(s.x, s.top, s.z);
    this.foot = floor;
    if (!(await c.nav.go(goal.at(floor), { timeout: 500, stall: 200, soft: true }))) return this.fail(s);
    for (let y = s.y; y < s.top; y++) {
      await calm();
      const r = await c.nav.trip.walker._pillar({ x: s.x, y, z: s.z }, { x: s.x, y: y + 1, z: s.z }, () => c.nav.guard());
      if (!r.ok) return this.fail(s);
    }
    c.nav.halt();
    this.area = this.ground(floor);
    return true;
  }
  fail(s) { this.bad.add(`${s.x},${s.y},${s.z}`); this.top = null; return false; }
  /** The best side for a gallery of two cells from here; holes in its walls are filled up from inside, at most `max`. */
  side(C, f, max) {
    const rock = (x, y, z) => !!(C.at(x, y, z) & F.STAND) && !(C.at(x, y, z) & F.FALL);
    const plan = ([dx, dz]) => {
      const holes = [];
      for (const k of [1, 2]) {
        const x = f.x + dx * k, z = f.z + dz * k;
        if (!rock(x, f.y - 1, z) || !rock(x, f.y + 2, z)) return null;
        for (const y of [f.y, f.y + 1]) {
          if (C.at(x, y, z) & (F.LAVA | F.WATER) || (rock(x, y, z) && !(C.at(x, y, z) & F.DIG))) return null;
          for (const [a, b] of [[dz, dx], [-dz, -dx], ...(k === 2 ? [[dx, dz]] : [])]) {
            if (C.at(x + a, y, z + b) & (F.LAVA | F.WATER)) return null;
            if (!rock(x + a, y, z + b)) holes.push({ k, p: new Vec3(x + a, y, z + b) });
          }
        }
      }
      return { dir: [dx, dz], holes };
    };
    const best = SIDES.map(plan).filter(Boolean).sort((a, b) => a.holes.length - b.holes.length)[0];
    return best && best.holes.length <= max ? best : null;
  }
  /** At the bottom of a hole one block wide that is open above: whoever drops in lands on the bot. */
  shaft() {
    const C = this.c.cells.refresh(), f = this.c.nav.feet();
    return !!(C.at(f.x, f.y + 2, f.z) & F.PASS) && [[1, 0], [-1, 0], [0, 1], [0, -1]].every(([dx, dz]) => [0, 1].every((h) => !(C.at(f.x + dx, f.y + h, f.z + dz) & F.PASS)));
  }
  /** On top of a finished post. */
  raised() { const p = this.c.bot.entity.position; return !!this.top && Math.hypot(p.x - this.top.x - 0.5, p.z - this.top.z - 0.5) < 0.8 && p.y > this.top.y - 0.3; }
  up() {
    const p = this.c.bot.entity.position;
    if (this.den) return Math.hypot(p.x - this.den.x - 0.5, p.z - this.den.z - 0.5) < 0.6 && Math.abs(p.y - this.den.y) < 0.6;
    return !!this.top && p.y > this.top.y - 0.3;
  }

  /**
   * For the angry ones where no post can stand: a pit three deep with a lid, two cells to the side of its bottom under solid
   * rock, and the lid off. Three blocks tall, they get into the pit and no farther: from there the arms do not reach the
   * second cell, but the sword reaches them.
   */
  async dig() {
    const { c } = this;
    const no = (why) => { this.why = why; return false; };
    this.why = null;
    // a wall at hand: two cells into it, and they stand outside
    const C0 = c.cells.refresh(), f0 = c.nav.feet();
    const beside = !c.nav.sealed() && !!this.side(C0, f0, 0);
    const shaft = beside || this.shaft();
    if (!shaft && !c.nav.sealed() && !(await burrow(c, () => repel(c)))) return no("burrow");
    if (!shaft) await c.survive.rest({ min: 1, max: 1500, to: 19 });
    const C = c.cells.refresh(), f = c.nav.feet();
    // the pit itself: open sky above the lid, else nobody can get in
    let lid = f.y + 2;
    while (lid < f.y + 5 && C.at(f.x, lid, f.z) & F.PASS) lid++;
    if (!shaft && (!(C.at(f.x, lid + 1, f.z) & F.PASS) || !(C.at(f.x, lid, f.z) & F.DIG))) return no(`lid ${lid - f.y}`);
    const best = this.side(C, f, 3);
    if (!best) return no("sides");
    const { dir, holes } = best;
    const at = (k, h) => new Vec3(f.x + dir[0] * k, f.y + h, f.z + dir[1] * k);
    for (const k of [1, 2]) {
      for (const h of [1, 0]) if (!(C.at(...at(k, h).toArray()) & F.PASS) && !(await c.act.dig(at(k, h)))) return no("dig");
      for (const q of holes.filter((q) => q.k === k).sort((a, b) => a.p.y - b.p.y)) if (!(await c.act.place(q.p))) return no("wall");
    }
    if (!(await c.nav.go(goal.at(at(1, 0)), { timeout: 60, stall: 40, soft: true, plan: { canDig: false } }))) return no("step");
    if (!shaft && !(await c.act.dig(new Vec3(f.x, lid, f.z)))) return no("open");
    await c.nav.go(goal.at(at(2, 0)), { timeout: 60, stall: 40, soft: true, plan: { canDig: false } });
    await c.nav.center();
    this.den = at(2, 0);
    this.pit = { x: f.x, y: f.y, z: f.z };
    return this.up();
  }

  /** Up here nobody bites: eat and wait for the hearts before going down. */
  async heal(to = 18) {
    const { c } = this;
    for (let t = 0; t < 1200 && this.up() && c.bot.health < to; t += 10) {
      if (c.bot.food < 18 && c.inv.food()) await c.act.eat();
      if (c.bot.food < 17 && !c.inv.food()) break;
      await c.tick(10);
    }
  }

  /** Dig the column from under the feet: the blocks come along. */
  async down() {
    const { c } = this;
    if (!this.top) return;
    const { x, z } = this.top;
    for (let y = this.top.y - 1; y >= this.foot.y; y--) {
      if (y < this.top.y - 2) await repel(c);
      await c.act.dig(new Vec3(x, y, z));
      for (let t = 0; t < 12 && !(c.bot.entity.onGround && c.bot.entity.position.y < y + 0.1); t++) await c.tick();
    }
    this.top = null;
  }

  /** Look one in the eyes until it screams, then look away: it freezes while it is stared at. */
  async provoke(e) {
    const { c } = this;
    let yes = false, d = dist(e.position, c.bot.entity.position), n = 0;
    for (let t = 0; t < 60 && e.isValid && !yes; t++) {
      await c.bot.lookAt(e.position.offset(0, HEAD, 0), true);
      await c.tick();
      yes = screams(c, e);
      n = t + 1;
      if (t === 30 && !c.act.clearLine(c.act.eye(), e.position.offset(0, HEAD, 0))) break;
    }
    c.journal.log("perch", { what: "stare", id: e.id, d: Math.round(d), ticks: n, yes, valid: e.isValid, line: e.isValid && c.act.clearLine(c.act.eye(), e.position.offset(0, HEAD, 0)) });
    if (!yes) this.skip.set(e.id, c.ticks + 200);
    await this.away();
    return yes;
  }
  /** From a post the sky is the only direction with no eyes in it, from a den the floor: one that is looked at from nearby jumps away. */
  async away() { await this.c.bot.look(this.c.bot.entity.yaw, this.den ? -1.45 : 1.45, true); }

  /** Hit whoever stands at the foot. Ends with a kill or when nobody has come for a while. */
  async fight({ patience = 200 } = {}) {
    const { c } = this;
    const { bot } = c;
    const w = c.inv.weapon();
    if (w) await c.act.hold(w);
    const speed = /sword/.test(w?.name ?? "") ? 13 : /axe/.test(w?.name ?? "") ? 22 : 10;
    let last = -100, quiet = c.ticks, hits = 0;
    const mine = new Map(), drops = [];
    bot.setControlState("sneak", !this.den); // the top is one block wide
    try {
      while (c.ticks - quiet < patience && this.up()) {
        const e = this.near(2.95)[0];
        if (e && c.ticks - last >= speed) {
          await bot.lookAt(this.spot(e), true);
          bot.attack(e);
          last = quiet = c.ticks;
          hits++;
          mine.set(e.id, e.position.clone());
        } else if (!e || c.ticks - last === 1) await this.away();
        for (const [id, pos] of mine) {
          const q = bot.entities[id];
          if (q?.isValid) mine.set(id, q.position.clone());
          else { mine.delete(id); if (pos.distanceTo(bot.entity.position) < 8) { this.kills++; drops.push(pos); } }
        }
        if (drops.length && !this.wild().length) break;
        await c.tick();
      }
    } finally { bot.setControlState("sneak", false); }
    return { hits, drops };
  }
  /** Angry ones that are still around. */
  wild(r = 32) { const { c } = this; const p = c.bot.entity.position; return Object.values(c.bot.entities).filter((e) => e.name === "enderman" && e.isValid && dist(e.position, p) < r && screams(c, e)); }
  /**
   * Where to strike: any point of the body in reach, as far from its eyes as possible. One that is looked in the eyes from
   * less than four blocks jumps away with all the wounds it has.
   */
  spot(e) {
    const eye = this.c.act.eye(), p = e.position;
    const look = p.offset(0, HEAD, 0).minus(eye).normalize();
    let best = null;
    for (const a of [-0.26, 0, 0.26]) for (const b of [-0.26, 0, 0.26]) for (const h of [0.3, 1.2, 2, 2.4, 2.85]) {
      const q = p.offset(a, h, b), d = q.distanceTo(eye);
      const s = (d > 2.95 ? -d : 0) - q.minus(eye).normalize().dot(look);
      if (!best || s > best.s) best = { q, s };
    }
    return best.q;
  }
}
const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
