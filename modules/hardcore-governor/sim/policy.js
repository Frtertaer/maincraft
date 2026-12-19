/**
 * «Наивный спидранер» для песочницы: торопится к цели и не думает о выживании — не ест, не держит тотем,
 * не пользуется ведром, бьёт всё, что рядом (включая криперов), копает прямо вниз. Именно такие ошибки делает
 * бот без Governor. Один и тот же код идёт в обоих прогонах; с Governor политика получает обратную связь
 * (список вето прошлого тика) и делает то, что сделал бы обычный планировщик: меняет цель удара или способ копать.
 */
const fl = Math.floor;

function nearestThreat(snap, maxD = Infinity, skip = null) {
  const p = snap.player;
  let best = null;
  for (const t of snap.threats ?? []) {
    if (skip && skip.has(t.id)) continue;
    const d = Math.hypot(t.x - p.x, t.y - p.y, t.z - p.z);
    if (d <= maxD && (!best || d < best.d)) best = { t, d };
  }
  return best;
}

/** Общая часть: шум курса (процесс Орнштейна–Уленбека), детектор застревания, удар по ближайшему. */
class Base {
  constructor({ rng, noise = 0.3, sprint = true, attack = true }) {
    this.rng = rng;
    this.noise = noise;
    this.sprint = sprint;
    this.attackOn = attack;
    this.err = 0;
    this.stuck = 0;
    this.lx = null;
    this.lz = null;
    this.done = false;
    this.avoid = new Map(); // id → тик, до которого не бить (после вето)
    this.tick = 0;
    this.detour = 0;
    this.detourSide = 1;
  }

  heading(dx, dz) {
    this.err = this.err * 0.9 + this.rng.gaussian(0, this.noise * 0.45);
    const a = Math.atan2(dz, dx) + this.err;
    return { x: Math.cos(a), z: Math.sin(a) };
  }

  trackStuck(p) {
    const moved = this.lx == null ? 1 : Math.hypot(p.x - this.lx, p.z - this.lz);
    this.lx = p.x;
    this.lz = p.z;
    this.stuck = moved < 0.02 ? this.stuck + 1 : 0;
    return this.stuck >= 3;
  }

  /**
   * Курс с обходом: упёрся и прыжок не помог (12 тиков на месте) — 15 тиков вбок (сторона чередуется), как
   * простейший обход препятствия у бота без поиска пути.
   */
  steer(dx, dz, p) {
    if (this.detour > 0) {
      this.detour--;
      const l = Math.hypot(dx, dz) || 1;
      return { x: (-dz / l) * this.detourSide + (dx / l) * 0.3, z: (dx / l) * this.detourSide + (dz / l) * 0.3 };
    }
    if (this.stuck >= 12) {
      this.detour = 15;
      this.detourSide = this.detourSide === 1 ? -1 : 1;
      this.stuck = 0;
    }
    return this.heading(dx, dz);
  }

  learn(fb) {
    this.tick++;
    if (!fb) return;
    for (const v of fb.vetoes ?? []) {
      if (v.startsWith("attack_") && this.lastAttack != null) this.avoid.set(this.lastAttack, this.tick + 200);
    }
  }

  skipSet() {
    const s = new Set();
    for (const [id, until] of this.avoid) if (until > this.tick) s.add(id);
    return s;
  }

  maybeAttack(snap, action) {
    if (!this.attackOn) return action;
    const n = nearestThreat(snap, 2.9, this.skipSet());
    this.lastAttack = n ? n.t.id : null;
    if (n) action.attack = n.t.id;
    return action;
  }
}

/** Идёт к цели по прямой с шумом курса, бегом; прыгает, если упёрся. */
export class Walker extends Base {
  constructor(o) {
    super(o);
    this.goal = o.goal;
    this.tolerance = o.tolerance ?? 1.2;
  }

  act(snap, fb) {
    this.learn(fb);
    const p = snap.player;
    const dx = this.goal.x - p.x;
    const dz = this.goal.z - p.z;
    if (Math.hypot(dx, dz) < this.tolerance && Math.abs((this.goal.y ?? p.y) - p.y) < 1.5) {
      this.done = true;
      return {};
    }
    const action = { move: this.heading(dx, dz), sprint: this.sprint, jump: this.trackStuck(p) };
    return this.maybeAttack(snap, action);
  }
}

/** Обходит точки маршрута по кругу (для долгих прогулок). */
export class Patroller extends Base {
  constructor(o) {
    super(o);
    this.points = o.points;
    this.i = 0;
  }

  act(snap, fb) {
    this.learn(fb);
    const p = snap.player;
    let g = this.points[this.i];
    if (Math.hypot(g.x - p.x, g.z - p.z) < 1.5) {
      this.i = (this.i + 1) % this.points.length;
      g = this.points[this.i];
    }
    const action = { move: this.heading(g.x - p.x, g.z - p.z), sprint: this.sprint, jump: this.trackStuck(p) };
    return this.maybeAttack(snap, action);
  }
}

/** Боец: бежит к ближайшему врагу и бьёт; без врагов возвращается домой. */
export class Fighter extends Base {
  constructor(o) {
    super(o);
    this.home = o.home;
  }

  act(snap, fb) {
    this.learn(fb);
    const p = snap.player;
    const skip = this.skipSet();
    const n = nearestThreat(snap, 16, skip);
    const jump = this.trackStuck(p);
    if (!n) {
      this.lastAttack = null;
      const dx = this.home.x - p.x;
      const dz = this.home.z - p.z;
      if (Math.hypot(dx, dz) < 2) return {};
      return { move: this.heading(dx, dz), sprint: false, jump };
    }
    const dx = n.t.x - p.x;
    const dz = n.t.z - p.z;
    if (n.d <= 2.9) {
      this.lastAttack = n.t.id;
      return { attack: n.t.id, move: n.d > 2 ? { x: dx, z: dz } : { x: 0, z: 0 } };
    }
    this.lastAttack = null;
    return { move: this.steer(dx, dz, p), sprint: this.sprint, jump };
  }
}

const DIRS = [
  [1, 0],
  [0, 1],
  [-1, 0],
  [0, -1],
];

/**
 * Копатель: копает блок под ногами до targetY. После вето на «вниз» отходит вбок на блок (туннель 1×2 в выбранную
 * сторону, шаг) и пробует снова; вето на боковой ход — поворот на 90°. Так обычный бот обходит карман лавы.
 */
export class Digger extends Base {
  constructor(o) {
    super({ ...o, attack: false });
    this.targetY = o.targetY;
    this.mode = "down";
    this.dir = this.rng.int(0, 3);
    this.side = null;
    this.turns = 0;
    this.sideSteps = 0;
  }

  vetoedDig(fb) {
    return (fb?.vetoes ?? []).some((v) => v.startsWith("dig_"));
  }

  vetoedMove(fb) {
    return (fb?.vetoes ?? []).some((v) => v.startsWith("move_"));
  }

  act(snap, fb) {
    this.learn(fb);
    const p = snap.player;
    const t = snap.terrain;
    if (p.y <= this.targetY + 1e-6) {
      this.done = true;
      return {};
    }
    if (!p.onGround && !p.inWater) return {};
    const X = fl(p.x);
    const Y = fl(p.y + 1e-6);
    const Z = fl(p.z);
    if (this.vetoedDig(fb) || (this.mode === "side" && this.vetoedMove(fb))) {
      if (this.mode === "side") {
        this.dir = (this.dir + 1) % 4;
        this.turns++;
      }
      this.mode = "side";
      this.side = { X, Y, Z, dir: this.dir };
    }
    if (this.mode === "down") {
      const toC = { x: X + 0.5 - p.x, z: Z + 0.5 - p.z };
      const move = Math.hypot(toC.x, toC.z) > 0.15 ? toC : { x: 0, z: 0 };
      if (t.blockAt(X, Y - 1, Z) === "solid") return { dig: { x: X, y: Y - 1, z: Z }, move, sneak: true };
      return { move };
    }
    // боковой ход на блок
    const s = this.side;
    const [dx, dz] = DIRS[s.dir];
    const nx = s.X + dx;
    const nz = s.Z + dz;
    for (const y of [s.Y + 1, s.Y]) if (t.blockAt(nx, y, nz) === "solid") return { dig: { x: nx, y, z: nz } };
    if (X === nx && Z === nz) {
      this.mode = "down";
      this.side = null;
      this.sideSteps++;
      return {};
    }
    return { move: { x: nx + 0.5 - p.x, z: nz + 0.5 - p.z }, sneak: true };
  }
}

/** Шахтёр: туннель 1×2 вдоль +x до targetX; с attack — бьёт всех в досягаемости, без — смотрит только в забой. */
export class Miner extends Base {
  constructor(o) {
    super({ ...o, sprint: false });
    this.targetX = o.targetX;
  }

  act(snap, fb) {
    this.learn(fb);
    const p = snap.player;
    const t = snap.terrain;
    const X = fl(p.x);
    const Y = fl(p.y + 1e-6);
    const Z = fl(p.z);
    if (p.x >= this.targetX) {
      this.done = true;
      return {};
    }
    let action;
    if (t.blockAt(X + 1, Y + 1, Z) === "solid") action = { dig: { x: X + 1, y: Y + 1, z: Z } };
    else if (t.blockAt(X + 1, Y, Z) === "solid") action = { dig: { x: X + 1, y: Y, z: Z } };
    else action = { move: { x: 1, z: Z + 0.5 - p.z } };
    if (!action.dig) return this.maybeAttack(snap, action);
    const n = nearestThreat(snap, 2.9, this.skipSet());
    this.lastAttack = n ? n.t.id : null;
    if (n && this.attackOn) return { attack: n.t.id };
    return action;
  }
}
