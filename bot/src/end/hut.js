/**
 * Enderman hut: a 3x3 roof two blocks above the floor, the bot stands under the middle.
 * An enderman is almost three blocks tall: it cannot walk or teleport under the roof, its arms reach 0.83 block and it
 * stays 1.2 away, while the sword reaches three blocks. A fight costs no health.
 */
import vec3 from "vec3";
import { goal } from "../core/nav.js";
import { F } from "../core/cells.js";
const { Vec3 } = vec3;

const HEAD = 2.55; // eye height of an enderman
const eq = (a, b) => a.x === b.x && a.y === b.y && a.z === b.z;

export class Hut {
  constructor(c) { this.c = c; this.mid = null; this.kills = 0; this.skip = new Map(); }

  /** Flat 3x3 floor with three blocks of air, near the feet. */
  site(r = 9) {
    const { c } = this;
    const C = c.cells.refresh();
    const f = c.nav.feet();
    const ok = (x, y, z) => {
      for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) {
        if (!(C.at(x + a, y - 1, z + b) & F.STAND) || C.at(x + a, y - 1, z + b) & F.FALL) return false;
        for (let h = 0; h < 3; h++) if (!(C.at(x + a, y + h, z + b) & F.PASS) || C.at(x + a, y + h, z + b) & F.WATER) return false;
      }
      // the eyes must see out: open sides at head height count, lava nearby does not
      let open = 0;
      for (const [a, b] of [[4, 0], [-4, 0], [0, 4], [0, -4], [3, 3], [-3, 3], [3, -3], [-3, -3]]) {
        if (C.at(x + a, y + 1, z + b) & F.PASS) open++;
        for (let h = -2; h <= 1; h++) if (C.at(x + a, y + h, z + b) & F.LAVA) return false;
      }
      return open >= 4;
    };
    let best = null;
    for (let dx = -r; dx <= r; dx++) for (let dz = -r; dz <= r; dz++) for (let dy = -3; dy <= 3; dy++) {
      const d = Math.hypot(dx, dz) + Math.abs(dy) * 2;
      if ((!best || d < best.d) && ok(f.x + dx, f.y + dy, f.z + dz)) best = { x: f.x + dx, y: f.y + dy, z: f.z + dz, d };
    }
    return best && new Vec3(best.x, best.y, best.z);
  }

  roof(mid = this.mid) {
    const out = [];
    for (const [a, b] of [[1, 1], [0, 1], [1, 0], [0, 0], [-1, 1], [-1, 0], [1, -1], [0, -1], [-1, -1]]) out.push(mid.offset(a, 2, b));
    return out;
  }
  whole() { const C = this.c.cells.refresh(); return !!this.mid && this.roof().every((p) => !(C.at(p.x, p.y, p.z) & (F.PASS | F.VOID))); }

  /** Walk to a site and put the roof up: a corner post of two blocks, then nine blocks. */
  async build(mid) {
    const { c } = this;
    if (c.inv.countBlocks() < 12) return false;
    if (!(await c.nav.go(goal.at(mid), { timeout: 900, stall: 300, soft: true }))) return false;
    this.mid = mid;
    if (this.whole()) return true;
    await this.centre();
    for (const p of [mid.offset(1, 0, 1), mid.offset(1, 1, 1), ...this.roof()]) {
      if (!(await c.act.place(p))) { this.mid = null; return false; }
    }
    return this.whole();
  }
  async centre() {
    const { c, mid } = this;
    if (!eq(c.nav.feet(), mid)) await c.nav.go(goal.at(mid), { timeout: 200, soft: true });
    return c.nav.trip.walker.center(mid.x, mid.z, 0.12, 40);
  }

  /** Endermen in sight, nearest first. */
  targets(r = 56) {
    const { c } = this;
    const me = c.bot.entity.position;
    const eye = c.act.eye();
    return Object.values(c.bot.entities)
      .filter((e) => e.name === "enderman" && e.isValid && e.position.distanceTo(me) < r && (this.skip.get(e.id) ?? -1) < c.ticks)
      .filter((e) => c.act.clearLine(eye, e.position.offset(0, HEAD, 0), null))
      .sort((a, b) => a.position.distanceTo(me) - b.position.distanceTo(me));
  }
  near(r = 6) { const { c } = this; return Object.values(c.bot.entities).filter((e) => e.name === "enderman" && e.isValid && c.survive.gap(e) < r).sort((a, b) => c.survive.gap(a) - c.survive.gap(b)); }

  /** Look one in the eyes until it screams, then look down: it freezes while it is stared at. */
  async provoke(e) {
    const { c } = this;
    const at0 = e.position.clone();
    for (let t = 0; t < 50; t++) {
      if (!e.isValid) return false;
      await c.bot.lookAt(e.position.offset(0, HEAD, 0), true);
      await c.tick();
      if (screams(c, e) || this.near(4).length) break;
      if (t > 30 && e.position.distanceTo(at0) > 8) break;
    }
    const ok = screams(c, e) || this.near(4).length > 0;
    if (!ok) this.skip.set(e.id, c.ticks + 200);
    await this.lookDown();
    return ok;
  }
  async lookDown() { await this.c.bot.look(this.c.bot.entity.yaw, -1.2, true); }

  /** Hit the legs of whoever stands at the roof. Ends when nobody has come for a while. */
  async fight({ patience = 160 } = {}) {
    const { c } = this;
    const { bot } = c;
    const w = c.inv.weapon();
    if (w) await c.act.hold(w);
    const speed = /sword/.test(w?.name ?? "") ? 13 : /axe/.test(w?.name ?? "") ? 22 : 10;
    let last = -100, quiet = c.ticks, hits = 0, drop = null;
    const mine = new Map();
    while (c.ticks - quiet < patience) {
      const e = this.near(2.9)[0];
      const p = bot.entity.position;
      if (Math.hypot(p.x - this.mid.x - 0.5, p.z - this.mid.z - 0.5) > 0.3) await this.centre();
      if (e) {
        quiet = c.ticks;
        await bot.lookAt(e.position.offset(0, 0.9, 0), true);
        if (c.ticks - last >= speed) { bot.attack(e); last = c.ticks; hits++; mine.set(e.id, e.position.clone()); }
      }
      for (const [id, pos] of mine) {
        const q = bot.entities[id];
        if (q?.isValid) mine.set(id, q.position.clone());
        else { mine.delete(id); if (pos.distanceTo(bot.entity.position) < 6) { this.kills++; drop = pos; } }
      }
      if (drop && !this.near(8).length) break;
      await c.tick();
    }
    return { hits, drop };
  }
}

/** Metadata "creepy" flag: the angry face. Found by name, the index differs between versions. */
export function screams(c, e) {
  const keys = c.bot.registry.entitiesByName.enderman?.metadataKeys;
  const i = keys ? keys.findIndex((k) => /creepy/.test(k)) : -1;
  const v = e.metadata?.[i < 0 ? 17 : i];
  return v === true || v === 1;
}
