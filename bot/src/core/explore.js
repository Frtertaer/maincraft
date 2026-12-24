/**
 * Walking through caves by eye. Rays are cast from the eyes in all directions; the far ends of the long ones are places
 * the bot has seen but not been to. The next one is chosen by a price: how far it is plus what the stage wants (deeper,
 * along a heading...). Nothing behind a wall is ever considered.
 *
 *   const x = new Explorer(c);
 *   x.look()                       cast the rays (cheap, about 2 ms); returns the number of open places known
 *   x.best(price)                  the cheapest unvisited place or null; price(p) in blocks, Infinity = not interested
 *   await x.walk({ until, price }) go from place to place; returns "until", "spent" (nothing left) or "budget"
 */
import vec3 from "vec3";
import { Fail } from "./errors.js";
import { goal } from "./nav.js";
import { F } from "./cells.js";
const { Vec3 } = vec3;

const RAYS = 320, FAR = 56, STEP = 0.6, CUBE = 6, LONG = 5;
const DIRS = Array.from({ length: RAYS }, (_, i) => {
  const y = 1 - (2 * i + 1) / RAYS, r = Math.sqrt(1 - y * y), a = i * 2.399963;
  return [Math.cos(a) * r, y, Math.sin(a) * r];
});
const cube = (x, y, z) => `${Math.floor(x / CUBE)},${Math.floor(y / CUBE)},${Math.floor(z / CUBE)}`;

export class Explorer {
  constructor(ctx) {
    this.ctx = ctx;
    this.open = new Map(); // cube -> place
    this.closed = new Set(); // cubes visited or given up
    this.at = -1e9;
  }

  look() {
    const { act, cells, nav, bot } = this.ctx;
    this.at = this.ctx.ticks;
    const C = cells.refresh();
    const eye = act.eye();
    const f = bot.entity.position;
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) for (let dy = -1; dy <= 1; dy++) this.close(f.x + dx * 4, f.y + dy * 4, f.z + dz * 4);
    const spin = Math.random() * 6.283, s = Math.sin(spin), k = Math.cos(spin);
    for (const [ax, uy, az] of DIRS) {
      const ux = ax * k - az * s, uz = ax * s + az * k;
      let last = null, d = 1;
      for (; d < FAR; d += STEP) {
        const x = Math.floor(eye.x + ux * d), y = Math.floor(eye.y + uy * d), z = Math.floor(eye.z + uz * d);
        const w = C.at(x, y, z);
        if (!(w & F.PASS) || w & (F.WATER | F.LAVA | F.VOID)) break;
        last = [x, y, z];
      }
      if (d < LONG || !last) continue;
      let [x, y, z] = last;
      if (nav.isTunnel(x, y, z)) continue;
      // the place to stand is the floor under the end of the ray; a floor that is not in sight does not count
      let drop = 0;
      while (drop < 12 && C.at(x, y - 1, z) & F.PASS && !(C.at(x, y - 1, z) & (F.WATER | F.LAVA))) { y--; drop++; }
      if (!(C.at(x, y - 1, z) & F.STAND)) continue;
      if (drop > 2 && !act.clearLine(eye, new Vec3(x + 0.5, y + 0.5, z + 0.5))) continue;
      const key = cube(x, y, z);
      if (this.closed.has(key)) continue;
      const old = this.open.get(key);
      if (!old || y < old.y) this.open.set(key, { x, y, z, key });
    }
    return this.open.size;
  }
  close(x, y, z) { const k = cube(x, y, z); this.closed.add(k); this.open.delete(k); }

  best(price = () => 0) {
    const p = this.ctx.bot.entity.position;
    let best = null, m = Infinity;
    for (const q of this.open.values()) {
      const v = Math.hypot(q.x - p.x, (q.y - p.y) * 1.5, q.z - p.z) + price(q);
      if (v < m) { m = v; best = q; }
    }
    return best;
  }

  async walk({ until = () => false, price, budget = 6000, plan = {} } = {}) {
    const c = this.ctx;
    const t0 = c.ticks;
    while (c.ticks - t0 < budget) {
      this.look();
      if (until()) return "until";
      const q = this.best(price);
      if (!q) return "spent";
      const seen = () => { if (c.ticks - this.at >= 15) this.look(); return until() || this.closed.has(q.key); };
      try {
        await c.nav.go(goal.near(q, 3), { timeout: 900, stall: 400, until: seen, plan: { maxNodes: 25000, ...plan } });
      } catch (e) { if (!(e instanceof Fail)) throw e; }
      this.close(q.x, q.y, q.z); // reached or out of reach: not a second time
    }
    return "budget";
  }
}
