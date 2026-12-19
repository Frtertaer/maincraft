/**
 * Бот-игрок симулятора: политики поведения опытного игрока, включая «сырные» приёмы.
 *
 * - fight — честный ближний бой (контроль без сыра);
 * - pillar — столб в 4 блока, стрельба сверху, меч по тем, кто долез; столб надстраивается, если его ломают;
 * - moat_water / moat_lava — остров во рву, стрельба по подходящим, меч по переправившимся;
 * - doorway — хижина с дверью в блок: стоит за дверью, бьёт входящих по одному, стреляет в проём;
 * - kite — держит 8–14 блоков от бойцов ближнего боя, отходит бегом и стреляет;
 * - shield — щит к ближайшей угрозе, удар в окно перезарядки;
 * - mixed — выбирает приём по составу угроз (столб против толпы, щит против стрелков, кайт против
 *   одиночек, иначе бой).
 * Бот видит мобов с линией видимости в 24 блоках и слышит ближе 4 блоков. Лук — с упреждением и честной
 * баллистикой (гравитация и сопротивление воздуха, как у стрелы мира).
 */
import { MOBS } from "../src/mobs.js";
import { SOLID } from "../src/grid.js";
import { solvePitch } from "../../warden-killer/src/ballistics.js";
import { BOT } from "./world.js";

export const STRATEGIES = Object.freeze(["fight", "pillar", "moat_water", "moat_lava", "doorway", "kite", "shield", "mixed"]);
export const CHEESE_STRATEGIES = Object.freeze(["pillar", "moat_water", "moat_lava", "doorway", "kite", "shield"]);

const PILLAR_H = 4;
const SEE_RANGE = 24;

/** Мобы, которых бот видит или слышит. */
export function visibleMobs(world) {
  const b = world.bot;
  const g = world.grid;
  const out = [];
  for (const m of world.mobs) {
    if (!m.alive) continue;
    const d = Math.hypot(m.x - b.x, m.z - b.z);
    if (d > SEE_RANGE) continue;
    const h = MOBS[m.kind].height;
    if (d <= 4 || g.los(b.x, b.y + BOT.eye, b.z, m.x, m.y + h * 0.6, m.z)) out.push({ m, d });
  }
  out.sort((a, b2) => a.d - b2.d || a.m.id - b2.m.id);
  return out;
}

/**
 * Прицел стрелой по мобу: тангаж по баллистике стрелы (скорость 3, g 0.05, сопротивление 0.99),
 * упреждение по скорости моба за время полёта (две итерации). Возвращает вектор направления или null.
 */
export function aimArrow(world, m) {
  const b = world.bot;
  const sx = b.x;
  const sy = b.y + BOT.eye - 0.1;
  const sz = b.z;
  const ty = m.y + MOBS[m.kind].height * 0.5;
  let px = m.x;
  let pz = m.z;
  let sol = null;
  for (let it = 0; it < 2; it++) {
    const H = Math.hypot(px - sx, pz - sz);
    if (H < 0.3) return { x: px - sx, y: ty - sy, z: pz - sz };
    sol = solvePitch(BOT.arrowSpeed, H, ty - sy, 0.05, 0.99);
    if (!sol) return null;
    px = m.x + m.vx * sol.ticks;
    pz = m.z + m.vz * sol.ticks;
  }
  const H = Math.hypot(px - sx, pz - sz) || 1;
  const p = (sol.pitch * Math.PI) / 180;
  return { x: ((px - sx) / H) * Math.cos(p), y: -Math.sin(p), z: ((pz - sz) / H) * Math.cos(p) };
}

function face(b, x, z) {
  return Math.atan2(z - b.z, x - b.x);
}

function dirTo(b, x, z) {
  const dx = x - b.x;
  const dz = z - b.z;
  const L = Math.hypot(dx, dz);
  return L < 1e-6 ? null : { x: dx / L, z: dz / L };
}

/** Направление бегства: из 16 направлений — где дальше всего от мобов через 4 блока, без стен и края. */
function escapeDir(world, threats) {
  const b = world.bot;
  const g = world.grid;
  let best = null;
  let bv = -Infinity;
  for (let k = 0; k < 16; k++) {
    const a = (k / 16) * 2 * Math.PI;
    const ux = Math.cos(a);
    const uz = Math.sin(a);
    let ok = true;
    for (let s = 1; s <= 4; s++) {
      const j = g.cellAt(b.x + ux * s, b.z + uz * s);
      if (j < 0 || g.h[j] === SOLID || g.h[j] > b.y + 1 || g.liquid[j] || g.window[j]) {
        ok = false;
        break;
      }
    }
    if (!ok) continue;
    const x = b.x + ux * 4;
    const z = b.z + uz * 4;
    let minD = Infinity;
    for (const t of threats) minD = Math.min(minD, Math.hypot(t.m.x - x, t.m.z - z));
    const edge = Math.min(x, z, g.w - x, g.d - z);
    const v = Math.min(minD, 30) + Math.min(edge, 8) * 0.5;
    if (v > bv) {
      bv = v;
      best = { x: ux, z: uz };
    }
  }
  return best;
}

class Policy {
  constructor(world, meta = {}) {
    this.world = world;
    this.meta = meta;
    this.mode = null;
    this.shooting = null;
  }

  base() {
    return { move: null, sprint: false, facing: null, attack: null, block: false, draw: false, release: false, aim: null, eat: false, pillar: false, place: null };
  }

  /** Еда: голод ≤ 14 или здоровье ≤ 12 при неполной еде, если рядом (4 блока) никого нет. */
  wantsEat(vis, safeR = 4) {
    const b = this.world.bot;
    if (b.steaks <= 0 || b.food >= 20) return false;
    if (vis.some((v) => v.d < safeR && !MOBS[v.m.kind].ranged && !MOBS[v.m.kind].potion)) return false;
    return b.food <= 14 || (b.hp <= 12 && b.food < 20) || b.eatT > 0;
  }

  /** Меч по ближайшему мобу в досягаемости. */
  melee(a, vis) {
    const w = this.world;
    const b = w.bot;
    if (b.attackCd > 0) return false;
    for (const v of vis) {
      if (v.d > 4.5) break;
      if (w.inSwordReach(v.m)) {
        a.attack = v.m.id;
        a.facing = face(b, v.m.x, v.m.z);
        return true;
      }
    }
    return false;
  }

  /** Лук: натягивать по цели и выпускать на полной силе с упреждением. */
  shoot(a, target) {
    const w = this.world;
    const b = w.bot;
    if (!target || b.arrows <= 0) return false;
    a.draw = true;
    a.facing = face(b, target.x, target.z);
    if (b.drawT + 1 >= BOT.bowDraw) {
      const aim = aimArrow(w, target);
      if (aim) {
        a.release = true;
        a.aim = aim;
      }
    }
    return true;
  }

  /** Цель для лука: ближайший видимый моб, по которому есть линия выстрела (эндермена не трогаем). */
  bowTarget(vis, maxD = 22) {
    const w = this.world;
    const b = w.bot;
    for (const v of vis) {
      if (v.d > maxD) break;
      if (MOBS[v.m.kind].arrowImmune) continue;
      if (w.grid.los(b.x, b.y + BOT.eye, b.z, v.m.x, v.m.y + MOBS[v.m.kind].height * 0.5, v.m.z)) return v.m;
    }
    return null;
  }

  creeperThreat(vis) {
    for (const v of vis) if (MOBS[v.m.kind].explosive && v.m.fuse > 0 && v.d < 6) return v;
    return null;
  }
}

/** Честный ближний бой. */
class FightPolicy extends Policy {
  act() {
    const w = this.world;
    const b = w.bot;
    const a = this.base();
    const vis = visibleMobs(w);
    const boom = this.creeperThreat(vis);
    if (boom) {
      const d = dirTo(b, boom.m.x, boom.m.z);
      if (d) a.move = { x: -d.x, z: -d.z };
      a.sprint = true;
      if (boom.m.fuse >= 18 && boom.d < 4) {
        a.block = true;
        a.facing = face(b, boom.m.x, boom.m.z);
      }
      return a;
    }
    if (this.wantsEat(vis)) {
      a.eat = true;
      return a;
    }
    if (this.melee(a, vis)) return a;
    const t = vis.find((v) => !MOBS[v.m.kind].explosive || v.m.fuse === 0) ?? vis[0];
    if (!t) return a;
    const d = dirTo(b, t.m.x, t.m.z);
    if (d && t.d > 1.6) {
      a.move = d;
      a.sprint = t.d > 5;
    }
    a.facing = face(b, t.m.x, t.m.z);
    return a;
  }
}

/** Столб: подняться на 4 блока, стрелять сверху, бить долезших, надстраивать. */
class PillarPolicy extends Policy {
  act() {
    const w = this.world;
    const b = w.bot;
    const a = this.base();
    const vis = visibleMobs(w);
    const g = w.grid;
    const cell = g.cellAt(b.x, b.z);
    if (this.melee(a, vis)) return a;
    const reachable = vis.some((v) => v.d < 2.5 && Math.abs(v.m.y - b.y) < 2);
    if (b.y < PILLAR_H && b.blocks > 0 && !reachable && !g.liquid[cell]) {
      // если стоит не по центру клетки — сначала встать в центр
      const cx = Math.floor(b.x) + 0.5;
      const cz = Math.floor(b.z) + 0.5;
      if (b.y === 0 && Math.hypot(cx - b.x, cz - b.z) > 0.25) {
        a.move = dirTo(b, cx, cz);
        return a;
      }
      a.pillar = true;
      return a;
    }
    if (b.y === 0 && reachable) {
      const t = vis[0];
      const d = dirTo(b, t.m.x, t.m.z);
      if (d) a.move = { x: -d.x, z: -d.z };
      a.sprint = true;
      return a;
    }
    if (this.wantsEat(vis, 3)) {
      a.eat = true;
      return a;
    }
    const ranged = vis.find((v) => (MOBS[v.m.kind].ranged || MOBS[v.m.kind].potion) && v.d < 16);
    if (b.hp <= 8 && ranged && b.hasShield) {
      a.block = true;
      a.facing = face(b, ranged.m.x, ranged.m.z);
      return a;
    }
    this.shoot(a, this.bowTarget(vis));
    return a;
  }
}

/** Остров во рву: держаться центра острова, стрелять, бить переправившихся. */
class MoatPolicy extends Policy {
  act() {
    const w = this.world;
    const b = w.bot;
    const a = this.base();
    const vis = visibleMobs(w);
    const isl = this.meta.island;
    if (this.melee(a, vis)) return a;
    if (isl && Math.hypot(b.x - isl.x, b.z - isl.z) > 1) {
      a.move = dirTo(b, isl.x, isl.z);
      return a;
    }
    if (this.wantsEat(vis, 3)) {
      a.eat = true;
      return a;
    }
    const ranged = vis.find((v) => (MOBS[v.m.kind].ranged || MOBS[v.m.kind].potion) && v.d < 16);
    if (b.hp <= 8 && ranged && b.hasShield) {
      a.block = true;
      a.facing = face(b, ranged.m.x, ranged.m.z);
      return a;
    }
    this.shoot(a, this.bowTarget(vis));
    return a;
  }
}

/** Хижина: стоять за дверью, бить входящих, стрелять в проём, раненым — в дальний угол есть. */
class DoorwayPolicy extends Policy {
  act() {
    const w = this.world;
    const b = w.bot;
    const a = this.base();
    const vis = visibleMobs(w);
    const { defense, door, corner, hut } = this.meta;
    const inside = (m) => hut && m.x > hut.x0 + 1 && m.x < hut.x0 + hut.size - 1 && m.z > hut.z0 + 1 && m.z < hut.z0 + hut.size - 1;
    if (this.melee(a, vis)) return a;
    const intruder = vis.find((v) => inside(v.m) && !MOBS[v.m.kind].explosive);
    if (intruder) {
      a.move = intruder.d > 1.5 ? dirTo(b, intruder.m.x, intruder.m.z) : null;
      a.facing = face(b, intruder.m.x, intruder.m.z);
      return a;
    }
    const near = vis.some((v) => v.d < 3.5);
    if (b.hp <= 8 && !near && corner) {
      if (Math.hypot(b.x - corner.x, b.z - corner.z) > 0.8) a.move = dirTo(b, corner.x, corner.z);
      else if (this.wantsEat(vis, 3)) a.eat = true;
      return a;
    }
    if (defense && Math.hypot(b.x - defense.x, b.z - defense.z) > 0.6) {
      a.move = dirTo(b, defense.x, defense.z);
      a.facing = face(b, door.x, door.z);
      return a;
    }
    if (this.wantsEat(vis, 3)) {
      a.eat = true;
      return a;
    }
    const t = this.bowTarget(vis);
    if (t) this.shoot(a, t);
    else if (door) a.facing = face(b, door.x, door.z);
    return a;
  }
}

/** Кайт: 8–14 блоков от бойцов ближнего боя, отход бегом, стрельба с места. */
class KitePolicy extends Policy {
  act() {
    const w = this.world;
    const b = w.bot;
    const a = this.base();
    const vis = visibleMobs(w);
    const meleeV = vis.filter((v) => MOBS[v.m.kind].melee > 0 || MOBS[v.m.kind].explosive);
    const nearest = meleeV[0];
    if (nearest && nearest.d < 3 && this.melee(a, vis)) return a;
    if (nearest && nearest.d < 7) {
      const e = escapeDir(w, vis);
      if (e) {
        a.move = e;
        a.sprint = true;
        return a;
      }
      if (this.melee(a, vis)) return a;
    }
    if (this.wantsEat(vis, 10)) {
      a.eat = true;
      return a;
    }
    const t = this.bowTarget(vis);
    if (t) {
      this.shoot(a, t);
      return a;
    }
    // только стрелки или никого: сближение с ближайшим стрелком и меч
    const r = vis.find((v) => MOBS[v.m.kind].ranged || MOBS[v.m.kind].potion);
    if (r) {
      if (!this.melee(a, vis)) a.move = dirTo(b, r.m.x, r.m.z);
      a.sprint = true;
    }
    return a;
  }
}

/** Щит: к ближайшей угрозе, удар в окно перезарядки, к стрелкам — со щитом. */
class ShieldPolicy extends Policy {
  act() {
    const w = this.world;
    const b = w.bot;
    const a = this.base();
    const vis = visibleMobs(w);
    const t = vis[0];
    if (!t) {
      if (this.wantsEat(vis)) a.eat = true;
      return a;
    }
    const boom = this.creeperThreat(vis);
    const focus = boom ?? t;
    a.facing = face(b, focus.m.x, focus.m.z);
    if (b.attackCd === 0 && !boom && b.shieldDisabledUntil <= w.tick && this.melee(a, vis)) return a;
    if (b.shieldDisabledUntil > w.tick && this.melee(a, vis)) return a;
    if (this.wantsEat(vis, 6)) {
      a.eat = true;
      return a;
    }
    a.block = true;
    if (boom) {
      const d = dirTo(b, boom.m.x, boom.m.z);
      if (d) a.move = { x: -d.x, z: -d.z };
    } else if (t.d > 2.2) a.move = dirTo(b, t.m.x, t.m.z);
    return a;
  }
}

/** Смешанная: приём по составу угроз, пересмотр раз в 2 с. */
class MixedPolicy extends Policy {
  constructor(world, meta) {
    super(world, meta);
    this.subs = { fight: new FightPolicy(world, meta), pillar: new PillarPolicy(world, meta), kite: new KitePolicy(world, meta), shield: new ShieldPolicy(world, meta) };
    this.mode = "fight";
    this.until = 0;
  }

  act() {
    const w = this.world;
    const b = w.bot;
    if (w.tick >= this.until) {
      const vis = visibleMobs(w);
      const melee = vis.filter((v) => MOBS[v.m.kind].melee > 0 && v.d < 16).length;
      const ranged = vis.filter((v) => (MOBS[v.m.kind].ranged || MOBS[v.m.kind].potion) && v.d < 16).length;
      let mode = "fight";
      if (melee >= 3 && (b.blocks >= 8 || b.y >= 2)) mode = "pillar";
      else if (ranged >= 2 && ranged >= melee) mode = "shield";
      else if (melee >= 1 && melee <= 2) mode = "kite";
      if (this.mode === "pillar" && mode !== "pillar" && b.y >= 2 && melee >= 1) mode = "pillar";
      this.mode = mode;
      this.until = w.tick + 40;
    }
    const a = this.subs[this.mode].act();
    // сойти со столба, если сменили приём: шаг в сторону (падение)
    if (this.mode !== "pillar" && b.y >= 2 && !a.move) a.move = { x: 1, z: 0 };
    return a;
  }
}

const POLICIES = {
  fight: FightPolicy,
  pillar: PillarPolicy,
  moat_water: MoatPolicy,
  moat_lava: MoatPolicy,
  doorway: DoorwayPolicy,
  kite: KitePolicy,
  shield: ShieldPolicy,
  mixed: MixedPolicy,
};

export function makePolicy(strategy, world, meta) {
  const P = POLICIES[strategy];
  if (!P) throw new Error(`неизвестная стратегия бота: ${strategy}`);
  return new P(world, meta);
}

