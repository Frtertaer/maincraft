/**
 * Moving about the Nether.
 *
 * In the open the bot walks fast and looks around; as soon as something hunts it, it goes into the rock and travels as a
 * mole until the danger is behind. Ghasts are answered with their own fireball: a blow sends it back along the look.
 */
import vec3 from "vec3";
import { F } from "../core/cells.js";
import { MOBS } from "../core/survive.js";
import { hitPoint } from "./rays.js";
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
  s.mob = async (threat) => (threat.name === "ghast" ? ghast(c, threat.id) : mob(threat));
  const hostiles = s.hostiles.bind(s);
  // gold on the feet or the head makes piglins friendly
  s.hostiles = (range) => hostiles(range === undefined && c.dimension === "nether" ? 60 : range).filter((x) => x.e.name !== "piglin" || !gilded(c));
}
const gilded = (c) => c.bot.inventory.slots.slice(5, 9).some((i) => i?.name.startsWith("golden_"));
export const hot = (c) => c.ticks - c.heat < HOT;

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
  return (x, y, z, g) => {
    let p = 0;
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
  const m = mode ?? (hot(c) ? "mole" : "walk");
  const lim = { minY: 33, maxY: 118, extra: price(c), maxDrop: 3 };
  return c.nav.go(target, { mode: m, timeout, stall: 700, soft: true, until, plan: { ...lim, ...(m === "mole" ? { cave: 8, openAir: 10, weight: 2.5 } : { weight: 1.6, maxNodes: 90000 }), ...plan } });
}

/** Stone pickaxes ahead of the work: every metre of tunnel costs two uses. */
export async function picks(c, uses = 150) {
  const left = c.inv.items.filter((i) => /_pickaxe$/.test(i.name)).reduce((s, i) => s + c.inv.usesLeft(i), 0);
  if (left >= uses || !c.act.make) return;
  if (!c.nav.sealed()) await c.nav.bunker();
  await c.act.make("stone_pickaxe", c.inv.count("stone_pickaxe") + 2);
}
export { hitPoint, Vec3 };
