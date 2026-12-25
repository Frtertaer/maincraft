/**
 * Moving about the Nether.
 *
 * In the open the bot walks fast and looks around; as soon as something hunts it, it goes into the rock and travels as a
 * mole until the danger is behind. Ghasts are answered with their own fireball: a blow sends it back along the look.
 */
import vec3 from "vec3";
import { F } from "../core/cells.js";
import { goal } from "../core/nav.js";
import { MOBS } from "../core/survive.js";
import { hitPoint } from "./rays.js";
import { escape, flow, magma } from "./lava.js";
const { Vec3 } = vec3;

const HOT = 700; // ticks underground after a threat

/** Threats of the Nether on top of the common table; called once per connection. */
export function install(c) {
  if (c.netherReady) return;
  c.netherReady = true;
  c.heat = -1e9;
  Object.assign(MOBS, { piglin: { near: 9 }, hoglin: { near: 9, flee: true }, wither_skeleton: { near: 8 }, piglin_brute: { near: 14, flee: true }, ghast: { near: 56, shoots: true } });
  c.journal.on((ev) => { if (ev.type === "alarm" && ev.kind === "mob") c.heat = c.ticks; });
  const s = c.survive;
  const mob = s.mob.bind(s);
  const tried = new Map(); // mob id -> tick of the last fight that did not settle it
  s.mob = async (threat) => {
    const e = c.bot.entities[threat.id];
    if (!e) return;
    if (threat.name !== "ghast" && c.nav.sealed() && s.gap(e) < 1.6) return mob(threat); // it is in here with us
    const crowd = s.hostiles(16).filter((x) => x.e.name !== "ghast" && s.canSee(x.e)).length;
    const close = s.gap(e) <= (threat.name === "magma_cube" ? 5 : 3.6);
    if (close && crowd === 1 && c.bot.health >= 12 && c.ticks - (tried.get(e.id) ?? -1e9) > 150 && /^(magma_cube|skeleton|piglin|wither_skeleton)$/.test(threat.name)) {
      await mob(threat);
      if (c.bot.entities[e.id]) tried.set(e.id, c.ticks);
      return;
    }
    const at = e.position.clone();
    const ok = await cover(c);
    c.journal.log("survive", { what: "cover", mob: threat.name, d: threat.d, crowd, ok, hp: +c.bot.health.toFixed(1), at: c.where() });
    // a duel with a ghast at 40 blocks costs more health than it is worth: tennis only where there is no rock
    if (!ok) return threat.name === "ghast" ? ghast(c, threat.id) : mob(threat);
    await s.rest({ min: 10, max: 900, to: 16 });
    s.mute("mob", 30);
    if (threat.name !== "ghast") await retreat(c, c.bot.entities[threat.id]?.position ?? at);
  };
  s.outOfLava = () => escape(c);
  const check = s.check.bind(s);
  s.check = () => check() ?? (s.enabled && c.dimension === "nether" && c.bot.entity && (s.cool.get("lava") ?? -1) <= c.ticks && (flow(c).length || magma(c)) ? { kind: "lava", what: "flow" } : null);
  const hostiles = s.hostiles.bind(s);
  // gold on the feet or the head makes piglins friendly
  s.hostiles = (range) => hostiles(range === undefined && c.dimension === "nether" ? 60 : range).filter((x) => x.e.name !== "piglin" || !gilded(c));
}
const gilded = (c) => c.bot.inventory.slots.slice(5, 9).some((i) => i?.name.startsWith("golden_"));
export const hot = (c) => c.ticks - c.heat < HOT;

/** Out of reach the cheapest way: in a tunnel plug its ends, in the open go down into the ground. */
export async function cover(c) {
  const { cells: C, nav } = c;
  if (nav.sealed()) return true;
  const f = nav.feet();
  C.refresh();
  const open = (x, y, z) => +!!(C.at(x, y, z) & (F.PASS | F.LOW));
  const holes = SIDES.reduce((n, [dx, dz]) => n + open(f.x + dx, f.y, f.z + dz) + open(f.x + dx, f.y + 1, f.z + dz), 0) + open(f.x, f.y + 2, f.z);
  if (holes <= 4 && c.inv.countBlocks() > holes && (await nav.bunker())) return true;
  return (await burrow(c)) || nav.bunker();
}

/** From behind the plugs through solid rock, away from what waits outside. Best effort. */
async function retreat(c, from) {
  const me = c.bot.entity.position;
  if (me.distanceTo(from) > 14) return;
  const near = (id) => Object.values(c.bot.entities).some((e) => MOBS[e.name] && e.name !== "ghast" && c.survive.gap(e) < 3 && c.survive.canSee(e));
  await c.nav.go(goal.away([{ x: from.x, z: from.z }], 14), { mode: "mole", timeout: 500, stall: 300, soft: true, until: near, plan: { minY: Math.min(33, c.nav.feet().y), maxY: 118, cave: 30, openAir: 60, maxDrop: 2, weight: 1.5, maxNodes: 30000 } });
}

/** Three blocks down and a lid overhead: nothing in the Nether digs. False when the ground does not allow it. */
export async function burrow(c) {
  const { cells: C, act, nav, bot } = c;
  await nav.settle();
  const f = nav.feet();
  C.refresh();
  for (let d = 1; d <= 4; d++) {
    if (!(C.at(f.x, f.y - d, f.z) & F.STAND)) return false;
    if (d < 4) for (const [dx, dz] of SIDES) if (C.at(f.x + dx, f.y - d, f.z + dz) & F.LAVA) return false;
  }
  await nav.center();
  for (let d = 1; d <= 3; d++) {
    if (!(await act.dig(new Vec3(f.x, f.y - d, f.z)))) return false;
    for (let w = 0; w < 14 && !(bot.entity.onGround && bot.entity.position.y < f.y - d + 0.1); w++) await c.tick();
  }
  C.refresh();
  // the lid leans on the walls of the shaft
  if (!(await act.place(new Vec3(f.x, f.y - 1, f.z)))) return false;
  return nav.sealed() || nav.bunker();
}
const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]];

/** From inside the rock: open a hole at the height of the eyes towards the nearest open space, look, close it. */
export async function peek(c, look, w = window(c)) {
  if (!w) return false;
  const { act, nav } = c;
  const f = nav.feet();
  const at = (k) => new Vec3(f.x + w.dx * k, f.y + 1, f.z + w.dz * k);
  for (let k = 1; k <= w.thick; k++) if (!(await act.dig(at(k)))) return false;
  await c.tick(2);
  const saw = look();
  if (w.thick) await act.place(at(1));
  return saw;
}

/** Stand still, face the ghast and return its fireballs. Ends when it is dead, gone or out of sight for a while. */
async function ghast(c, id) {
  const { bot } = c;
  c.nav.halt();
  const t0 = c.ticks;
  let unseen = 0, back = 0;
  const last = new Map();
  while (c.ticks - t0 < 500 && unseen < 50) {
    const g = bot.entities[id];
    if (!g?.isValid) break;
    unseen = c.survive.canSee(g) ? 0 : unseen + 1;
    const eye = c.act.eye();
    const aim = g.position.offset(0, (g.height ?? 4) / 2, 0);
    let busy = false;
    for (const e of Object.values(bot.entities)) {
      if (e.name !== "fireball") continue;
      const p = e.position.offset(0, 0.5, 0);
      const d = p.distanceTo(eye);
      const was = last.get(e.id) ?? d;
      last.set(e.id, d);
      if (d > was + 0.05) continue;
      busy = true;
      const step = was - d;
      if (d - 0.5 - step <= 3.4) {
        await bot.lookAt(aim, true);
        bot.attack(e);
        back++;
      }
    }
    if (!busy || c.ticks % 5 === 0) await bot.lookAt(aim, true);
    await c.tick();
  }
  c.journal.log("survive", { what: "ghast", returned: back, killed: !bot.entities[id], hp: +bot.health.toFixed(1), ticks: c.ticks - t0 });
  if (bot.entities[id]) c.survive.mute("mob", 60);
}

/** Price of a cell for the navigator. */
export function price(c) {
  const depth = new Map();
  // bastions are guarded by brutes: two blows and the run is over
  const bastion = [];
  for (const p of c.sight.known(["polished_blackstone_bricks", "gilded_blackstone"], { radius: 90, limit: 4000 })) if (!bastion.some((q) => Math.hypot(q.x - p.x, q.z - p.z) < 12)) bastion.push(p);
  return (x, y, z, g) => {
    let p = y < 38 ? 5 : 0; // the shore of the lava sea
    for (const q of bastion) { const d = Math.hypot(q.x - x, (q.y - y) * 0.7, q.z - z); if (d < 34) p += 5 + (34 - d) * 2; }
    const floor = g.f(x, y - 1, z);
    if (!(floor & F.STAND)) {
      // a bridge: over the lava sea a slip or one ghast is the end of the run
      const k = `${x},${z}`;
      let d = depth.get(k);
      if (d === undefined) {
        d = 0;
        for (let q = y - 2; q > 5; q--) { const f = g.f(x, q, z); if (f & F.LAVA) { d = 1; break; } if (f & F.STAND) { d = y - q > 5 ? 2 : 0; break; } }
        depth.set(k, d);
      }
      p += d === 1 ? 45 : d === 2 ? 15 : 0;
    } else if (/^nether_brick/.test(g.name(x, y - 1, z) ?? "")) p += 14; // floors of the fortress are patrolled
    return p;
  };
}

/** One leg towards a goal. Returns true when the goal or `until` is reached, false when the way ended early. */
export async function leg(c, target, { timeout = 1600, until = null, mode = null, plan = {} } = {}) {
  const m = mode ?? (hot(c) || WAY === "mole" ? "mole" : "walk");
  const lim = { minY: Math.min(33, c.nav.feet().y), maxY: 118, extra: price(c), maxDrop: 3 };
  return c.nav.go(target, { mode: m, timeout, stall: 700, soft: true, until, plan: { ...lim, ...(m === "mole" ? { cave: 8, openAir: 10, weight: 5 } : { weight: 1.6, maxNodes: 90000 }), ...plan } });
}
const WAY = process.env.WAY ?? "mole";

/**
 * A window from the tunnel: the side where open space is nearest behind the rock and goes farthest.
 * Returns { dir, thick, view } or null. The hole is one block at the height of the eyes.
 */
export function window(c, { rock = 5, min = 14 } = {}) {
  const C = c.cells.refresh();
  const f = c.nav.feet();
  const y = f.y + 1;
  let best = null;
  for (const [dx, dz] of SIDES) {
    let n = 0;
    while (n < rock && C.at(f.x + dx * (n + 1), y, f.z + dz * (n + 1)) & F.DIG && !(C.at(f.x + dx * (n + 1), y, f.z + dz * (n + 1)) & F.PASS)) n++;
    let v = 0;
    while (v < 48 && C.at(f.x + dx * (n + 1 + v), y, f.z + dz * (n + 1 + v)) & F.PASS) v++;
    if (v < min) continue;
    const s = v - n * 5;
    if (!best || s > best.s) best = { dx, dz, thick: n, view: v, s };
  }
  return best;
}
/** Stone pickaxes ahead of the work: every metre of tunnel costs two uses. */
export async function picks(c, uses = 150) {
  const left = c.inv.items.filter((i) => /_pickaxe$/.test(i.name)).reduce((s, i) => s + c.inv.usesLeft(i), 0);
  if (left >= uses || !c.act.make) return;
  if (!c.nav.sealed()) await c.nav.bunker();
  await c.act.make("stone_pickaxe", c.inv.count("stone_pickaxe") + 2);
}
export { hitPoint, Vec3 };
