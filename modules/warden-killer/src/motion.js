/**
 * Движение бота по клеткам: следование по маршруту навигационного графа и точная постановка в точку.
 *
 * Маршрут — узлы NavGraph (клетки ног). Бот идёт к центру очередного узла; на ступень вверх прыгает,
 * когда до узла меньше 1.2 блока. Спуск на 1 блок при подкрадывании — прыжком (с края при подкрадывании
 * не сойти, а приземление при подкрадывании не слышно); спуск глубже — шагом без подкрадывания,
 * подкрадывание снова включается в воздухе. Застревание: расстояние до узла не уменьшается 25 тиков.
 */

/** Направление ввода к точке (tx, tz): длина 1 вдали, пропорционально расстоянию ближе slow. */
export function steer(me, tx, tz, slow = 0.5) {
  const dx = tx - me.x;
  const dz = tz - me.z;
  const d = Math.hypot(dx, dz);
  if (d < 0.03) return null;
  const k = Math.min(1, d / slow) / d;
  return [dx * k, dz * k];
}

export class PathFollower {
  /**
   * @param {import("./nav.js").NavGraph} nav
   * @param {number[]} path узлы от текущей клетки до цели
   */
  constructor(nav, path) {
    this.nav = nav;
    this.path = path;
    this.i = path.length > 1 ? 1 : 0;
    this.best = Infinity;
    this.stall = 0;
    this._c = [0, 0, 0];
    this._n = [0, 0, 0];
  }

  get goal() {
    return this.path.length ? this.nav.coords(this.path[this.path.length - 1], [0, 0, 0]) : null;
  }

  /** Узел пройден: центр ближе 0.4 по горизонтали и высота ног совпадает. */
  near(me, node, r) {
    const c = this.nav.coords(node, this._n);
    const dx = c[0] + 0.5 - me.x;
    const dz = c[2] + 0.5 - me.z;
    return dx * dx + dz * dz < r * r && Math.abs(me.y - c[1]) < 0.5 && me.onGround;
  }

  /**
   * Один тик следования. stealth — подкрадываться (шаги не слышны), sprint — бежать.
   * Возвращает {move, jump, sneak, sprint, done, stuck}.
   */
  step(me, { stealth = false, sprint = false } = {}) {
    const path = this.path;
    while (this.i < path.length - 1) {
      if (this.near(me, path[this.i], 0.45) || (this.i + 1 < path.length && this.near(me, path[this.i + 1], 0.45))) {
        this.i += this.near(me, path[this.i + 1], 0.45) ? 2 : 1;
        this.best = Infinity;
        this.stall = 0;
        continue;
      }
      break;
    }
    if (this.i >= path.length) this.i = path.length - 1;
    const out = { move: null, jump: false, sneak: stealth, sprint: sprint && !stealth, done: false, stuck: false };
    if (!path.length) {
      out.done = true;
      return out;
    }
    const c = this.nav.coords(path[this.i], this._c);
    const tx = c[0] + 0.5;
    const tz = c[2] + 0.5;
    const d = Math.hypot(tx - me.x, tz - me.z);
    const last = this.i === path.length - 1;
    if (last && d < 0.2 && Math.abs(me.y - c[1]) < 0.5 && me.onGround) {
      out.done = true;
      out.sprint = false;
      return out;
    }
    if (d < this.best - 0.05) {
      this.best = d;
      this.stall = 0;
    } else if (++this.stall > 25) out.stuck = true;
    out.move = steer(me, tx, tz, last ? 0.6 : 0.25);
    if (last && d < 1.5) out.sprint = false;
    const dy = c[1] - me.y;
    if (dy > 0.5 && d < 1.2 && me.onGround) out.jump = true;
    if (dy < -0.5 && me.onGround && stealth) {
      if (dy > -1.5) {
        if (d < 1.1) out.jump = true; // прыжок с края: при подкрадывании шагом не сойти
      } else out.sneak = false; // глубже — шагом без подкрадывания, в воздухе подкрадывание вернётся
    }
    return out;
  }
}
