/**
 * Кристаллы без лука. Столб вдоль башни до верхушки, между собой и кристаллом стенка в два блока, удар мечом поверх неё.
 *
 * Взрыв кристалла считается от точки у его ног, а бить можно в верх: коробка у него 2 на 2. Стенка через клетку от
 * кристалла (вплотную сервер блок не ставит, мешает сама коробка) закрывает от этой точки всё тело, и урон выходит
 * нулевой, а верхний край кристалла поверх неё видно, если отойти к дальнему краю своей клетки.
 *
 * Столб ставим с внутренней стороны острова: за башней дракон нас не видит, кружит вплотную и сбивает.
 */
import vec3 from "vec3";
import { Interrupt } from "./body.js";
import { PHASE, anglesTo, playerBox } from "./math.js";

const { Vec3 } = vec3;
const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]];

/** Доля тела, которую видно из точки взрыва: те же точки, что перебирает сервер. */
export function exposure(world, src, box) {
  const steps = (len) => {
    const d = 1 / (len * 2 + 1);
    const out = [];
    for (let f = 0; f <= 1; f += d) out.push(f);
    return { out, pad: (1 - Math.floor(1 / d) * d) / 2 };
  };
  const [w, h] = [box.x1 - box.x0, box.y1 - box.y0];
  const a = steps(w);
  const v = steps(h);
  let seen = 0;
  let all = 0;
  for (const fx of a.out)
    for (const fy of v.out)
      for (const fz of a.out) {
        const p = new Vec3(box.x0 + w * fx + a.pad, box.y0 + h * fy, box.z0 + w * fz + a.pad);
        if (!world.hit(p, src)) seen += 1;
        all += 1;
      }
  return seen / all;
}
/** Урон взрыва силы 6 на сложности hard до брони. */
export function blast(dist, seen) {
  if (dist > 12) return 0;
  const i = (1 - dist / 12) * seen;
  return (((i * i + i) / 2) * 84 + 1) * 1.5;
}

export class Climber {
  constructor(fight) {
    this.f = fight;
    this.b = fight.b;
    this.w = fight.w;
    this.bot = fight.bot;
  }
  /** Башня под кристаллом: feet — высота ног на верхней площадке, r — радиус по оси, side — с какой стороны лезть. */
  plan(c) {
    const { b, w } = this;
    const [cx, cz] = [Math.floor(c.pos.x), Math.floor(c.pos.z)];
    const feet = Math.round(c.pos.y) - 1;
    const caged = this.f.caged(c);
    const out = Math.hypot(cx, cz) || 1;
    let best = null;
    for (const [dx, dz] of SIDES) {
      let r = 0;
      while (r < 8 && w.name(cx + dx * (r + 1), feet - 1, cz + dz * (r + 1)) === "obsidian") r += 1;
      if (!r) continue;
      const [x, z] = [cx + dx * (r + 1), cz + dz * (r + 1)];
      let g = feet - 1;
      while (g > w.minY && w.open(x, g, z)) g -= 1;
      if (g <= w.minY + 1 || feet - g > 60) continue;
      const cost = feet - g + Math.hypot(x - b.pos.x, z - b.pos.z) * 0.6 - ((dx * cx + dz * cz) / -out) * 14;
      if (!best || cost < best.cost) best = { cost, cx, cz, dx, dz, r, x, z, ground: g + 1, feet, caged, need: (feet - g) * 4 + 8 };
    }
    return best;
  }
  /** Самый дешёвый кристалл из живых: ближе и ниже. */
  choose(left) {
    let best = null;
    for (const c of left) {
      const t = this.plan(c);
      const cost = (t ? t.cost : 60 + Math.hypot(c.pos.x - this.b.pos.x, c.pos.z - this.b.pos.z)) + (c.failed || 0) * 60;
      if (!best || cost < best.cost) best = { c, t, cost };
    }
    return best;
  }
  /** Пока висим на столбе: дракон рядом — щит (он гасит и урон, и толчок), облако — на блок выше и ждать. */
  async held(step) {
    const { b } = this;
    for (let k = 0; k < 8; k += 1) {
      b.guard = () => {
        if (b.cloudHere(0.15)) throw new Interrupt("облако");
        if (b.dragonNear(16, 1.8)) throw new Interrupt("дракон рядом");
        if (this.wantScreen()) throw new Interrupt("ширма");
        if (this.bot.health <= 13 && this.bot.food < 20 && b.foodItem() && !b.cloudHere(0.2)) throw new Interrupt("мало здоровья");
      };
      try {
        return await step();
      } catch (e) {
        if (!(e instanceof Interrupt) || e.kind === "death") throw e;
        b.guard = null;
        b.stop();
        if (e.kind === "облако") await this.overCloud();
        else if (e.kind === "дракон рядом") await this.cover();
        else if (e.kind === "ширма") await this.screen();
        else await b.eat();
      } finally {
        b.guard = null;
      }
    }
    return false;
  }
  /** На столбе от облака не убежать: блок вверх, переждать, вернуться на свою высоту. */
  async overCloud() {
    const { b } = this;
    const y = b.startCell().y;
    if (!(await this.f.rise())) return;
    // спускаться назад можно, только когда внизу чисто: облако живёт полминуты и растёт
    let t = 0;
    for (; t < 700 && this.cloudBelow() && !b.cloudHere(0.1); t += 1) await b.tick();
    this.f.dbg(`над облаком ещё ${t}, рядом ${b.clouds().map((c) => `${c.x.toFixed(0)},${c.y.toFixed(1)},${c.z.toFixed(0)} r=${c.r.toFixed(1)}`).join("; ") || "чисто"}, я в ${b.pos}`);
    if (b.cloudHere(0.1)) return;
    for (let k = 0; k < 4 && b.startCell().y > y; k += 1) {
      const c = b.startCell();
      if (!(await b.dig(c.x, c.y - 1, c.z, { any: true }))) return;
      for (let i = 0; i < 10 && !(this.bot.entity.onGround && b.startCell().y < c.y); i += 1) await b.tick();
    }
  }
  async cover() {
    const { b } = this;
    const hp = this.bot.health;
    // крыло подбрасывает вверх, и из трубы вылетаешь на тридцать блоков: на спуске закрываемся крышкой
    const q = b.startCell();
    if (this.down && this.w.open(q.x, q.y + 2, q.z)) await b.put(q.x, q.y + 2, q.z);
    if (b.hasShield()) this.bot.activateItem(true);
    try {
      for (let i = 0; i < 60; i += 1) {
        const d = b.dragon();
        if (!d || (i > 4 && !b.dragonNear(16, 1.8))) break;
        const a = anglesTo(b.eye, d.pos.offset(0, 1.5, 0));
        this.bot.look(a.yaw, b.gazeBad(a.yaw, a.pitch, 0.05) ? -1.2 : a.pitch, true);
        this.bot.setControlState("sneak", true);
        await b.tick();
      }
    } finally {
      if (b.hasShield()) this.bot.deactivateItem();
      b.stop();
    }
    this.f.dbg(`дракон у столба: hp ${hp.toFixed(1)} -> ${this.bot.health.toFixed(1)}, я в ${b.pos.floored()}`);
  }
  /** Первая посадка, а мы на виду: блок перед лицом, и дракон не увидит бота до конца боя. */
  wantScreen() {
    const { b, f } = this;
    if (b.sees != null || this.noScreen || !this.t || b.startCell().y < this.t.ground + 2 || !this.bot.entity.onGround) return false;
    const d = b.dragon();
    const ph = d ? d.phase : b.phase;
    if (ph !== PHASE.LANDING && ph !== PHASE.SCAN) return false;
    if (b.ticks - (b.phaseAt ?? 0) > 700) return false;
    return f.inView(d);
  }
  async screen() {
    const { b, w, f } = this;
    const c = b.startCell();
    // к середине острова, по той оси, вдоль которой она дальше
    const [dx, dz] = Math.abs(c.x) > Math.abs(c.z) ? [-Math.sign(c.x), 0] : [0, -Math.sign(c.z)];
    const at = [c.x + dx, c.z + dz];
    if (w.open(at[0], c.y - 1, at[1])) await b.bridge({ put: [at[0], c.y - 1, at[1]] });
    for (const y of [c.y, c.y + 1]) if (w.open(at[0], y, at[1])) await b.put(at[0], y, at[1]);
    const hid = !f.inView(b.dragon());
    f.dbg(`ширма: ${hid ? "дракону не видно" : "не вышла"}, я в ${c}`);
    if (!hid) {
      this.noScreen = (this.tries = (this.tries || 0) + 1) >= 2;
      return;
    }
    // вдали дракон ищет цель на сотом такте осмотра: до тех пор не высовываемся
    for (let i = 0; i < 700 && b.sees == null; i += 1) {
      const ph = b.dragon()?.phase ?? b.phase;
      if (ph !== PHASE.LANDING && ph !== PHASE.SCAN) break;
      await b.tick();
    }
    f.log(`${f.at()}с после посадки из-за ширмы: ${b.sees === false ? "дракон бота не видит" : b.sees ? "видит" : "не проверял"}`);
  }
  async smash(left) {
    const { b, f } = this;
    const { c, t } = this.choose(left);
    if (!t) {
      // верхушка ещё не прогрузилась: подойти
      await b.near(c.pos.x, null, c.pos.z, 24, { maxTicks: 400 });
      if (!this.plan(c)) c.failed = (c.failed || 0) + 1;
      return;
    }
    if (b.blocks() < t.need) return f.gatherBlocks(t.need + 6);
    if (this.bot.health < 16 && b.foodItem() && this.bot.food < 20) return void (await b.eat());
    const from = b.ticks;
    if (!(await b.go((x, y, z) => x === t.x && z === t.z, (x, y, z) => Math.hypot(x - t.x, z - t.z) + Math.abs(y - t.ground) * 0.3, { maxTicks: 900 }))) {
      c.failed = (c.failed || 0) + 1;
      return;
    }
    this.t = t;
    const why = await this.climb(c, t);
    this.f.log(`${f.at()}с башня ${t.cx},${t.cz} верх ${t.feet}${t.caged ? " в клетке" : ""}: ${why || "кристалл разбит"}, тактов ${b.ticks - from}, hp ${this.bot.health.toFixed(1)}`);
    if (why) c.failed = (c.failed || 0) + 1;
    f.trackCrystals();
    this.down = true;
    try {
      await this.descend(t);
    } finally {
      this.down = false;
    }
  }
  /**
   * Стенки вокруг столба на уровне головы, пока ноги ещё внизу: с трёх сторон, с четвёртой стоит сама башня. Крыло толкает
   * только туда, где пусто, а без прямого взгляда дракон не плюётся.
   */
  async wall(t, y) {
    const { b, w } = this;
    if (b.startCell().x !== t.x || b.startCell().z !== t.z) return;
    const out = [t.x + t.dx, t.z + t.dz];
    const want = [];
    if (y <= t.ground + 1) want.push([out[0], y, out[1]]);
    want.push([out[0], y + 1, out[1]]);
    want.push([t.x + t.dz, y + 1, t.z + t.dx], [t.x - t.dz, y + 1, t.z - t.dx]);
    for (const q of want) if (w.open(...q)) await this.held(() => b.put(...q));
  }
  async climb(c, t) {
    const { b, w } = this;
    let fails = 0;
    while (b.startCell().y < t.feet) {
      const y = b.startCell().y;
      // шар лопнул рядом: облако ляжет к ногам, и блок вверх важнее стенок
      if (!this.cloudAt()) await this.wall(t, y);
      // прерванный прыжок мог уже поставить блок: второй раз на тот же уровень не лезем
      await this.held(() => b.pillar(1, { sturdy: false, until: () => b.startCell().y > y }));
      if (b.startCell().y <= y) fails += 1;
      if (b.startCell().x !== t.x || b.startCell().z !== t.z) return "сбили со столба";
      if (fails > 5) return "столб не растёт";
      if (!this.bot.entities[c.id] && b.pos.distanceTo(c.pos) < 40) return "кристалла уже нет";
    }
    const at = (d) => [t.cx + t.dx * d, t.cz + t.dz * d];
    const [sx, sz] = at(3);
    if (b.startCell().x !== sx || b.startCell().z !== sz) {
      const ok = await this.held(() => b.go((a, y, q) => a === sx && q === sz, (a, y, q) => Math.hypot(a - sx, q - sz), { maxTicks: 80, dig: false, place: false, sprint: false }));
      if (!ok) return "не дошёл по верхушке";
    }
    for (let k = 0; k < 2 && b.startCell().y > t.feet; k += 1) {
      await this.held(() => b.dig(sx, b.startCell().y - 1, sz, { any: true }));
      await b.tick(8);
    }
    // бортик на уровне ног: крыло сбрасывает именно с верхушки
    for (const [fx, fz] of [[t.dx, t.dz], [t.dz, t.dx], [-t.dz, -t.dx]]) if ((sx + fx !== t.x || sz + fz !== t.z) && w.open(sx + fx, t.feet, sz + fz)) await this.held(() => b.put(sx + fx, t.feet, sz + fz));
    const [x, z] = at(2);
    if (t.caged) for (const y of [t.feet + 2, t.feet + 1, t.feet]) if (!w.open(x, y, z) && !(await this.held(() => b.dig(x, y, z)))) return "решётка не ломается";
    for (const y of [t.feet, t.feet + 1]) for (let k = 0; k < 3 && w.open(x, y, z); k += 1) await this.held(() => b.put(x, y, z));
    // к дальнему краю клетки: оттуда поверх стенки виден верх кристалла
    const back = { x: sx + 0.5 + t.dx * 0.19, z: sz + 0.5 + t.dz * 0.19 };
    for (let i = 0; i < 24 && Math.hypot(b.pos.x - back.x, b.pos.z - back.z) > 0.05; i += 1) {
      b.steer(back, { sprint: false });
      this.bot.setControlState("sneak", true);
      await b.tick();
    }
    b.stop();
    await b.tick(4);
    const src = new Vec3(t.cx + 0.5, t.feet + 1, t.cz + 0.5);
    const seen = exposure(w, src, playerBox(b.pos));
    const hurt = blast(b.pos.distanceTo(src), seen);
    this.f.dbg(`у кристалла: видно ${(seen * 100).toFixed(0)}% тела, жду урон ${hurt.toFixed(1)}; стенка ${w.name(x, t.feet, z)}/${w.name(x, t.feet + 1, z)}, я в ${b.pos}`);
    if (seen > 0 && hurt > this.bot.health * 0.9) return `стенка не закрыла: видно ${(seen * 100).toFixed(0)}%`;
    for (let k = 0; k < 12; k += 1) {
      const e = this.bot.entities[c.id];
      if (!e) return null;
      const aim = this.aim(t);
      if (!aim) {
        if (k >= 11) return `кристалл из-за стенки не видно, глаза на ${(b.eye.y - t.feet).toFixed(2)}`;
        await b.tick(3);
        continue;
      }
      this.bot.look(aim.yaw, aim.pitch, true);
      await b.tick();
      const hp = this.bot.health;
      b.strike(c.id);
      await b.tick(4);
      if (!this.bot.entities[c.id]) {
        this.f.dbg(`взрыв: видно ${(seen * 100).toFixed(0)}% тела, урон ${(hp - this.bot.health).toFixed(1)}`);
        return null;
      }
      await b.tick(4);
    }
    return "удары не доходят";
  }
  aim(t) {
    const { b, w } = this;
    const eye = b.eye;
    for (const y of [2.95, 2.85, 2.7, 2.5, 2.3])
      for (const q of [0, 0.5, -0.5]) {
        const p = new Vec3(t.cx + 0.5 + t.dx * 0.97 + t.dz * q, t.feet + y, t.cz + 0.5 + t.dz * 0.97 + t.dx * q);
        if (eye.distanceTo(p) > 2.95 || w.hit(eye, p)) continue;
        const a = anglesTo(eye, p);
        if (!b.gazeBad(a.yaw, a.pitch, 0.05)) return a;
      }
    return null;
  }
  cloudAt() {
    const { b } = this;
    const p = b.pos;
    return !!b.cloudHere(0.3) || b.hotSpots().some((h) => Math.hypot(h.x - p.x, h.z - p.z) < h.r + 1.5 && Math.abs(h.y - p.y) < 5);
  }
  /** Облако висит полминуты, а сквозь него падать три блока: дешевле постоять над ним в своей трубе. */
  cloudBelow() {
    const p = this.b.pos;
    return this.b.clouds().some((c) => Math.hypot(c.x - p.x, c.z - p.z) < c.r + 0.8 && c.y > p.y - 4 && c.y < p.y + 1.8);
  }
  /** Вниз по своему столбу: блок из-под ног, шаг вниз, блок в сумку. */
  async descend(t) {
    const { b, w } = this;
    const here = () => b.startCell();
    if (here().y < t.ground + 4) return;
    for (let k = 0; k < 4 && (here().x !== t.x || here().z !== t.z); k += 1) {
      // верх столба могло снести взрывом: спрыгнуть можно не больше чем на три блока
      let top = t.feet - 1;
      while (top > t.ground && w.open(t.x, top, t.z)) top -= 1;
      if (here().y - 1 - top > 3) {
        if (!(await this.held(() => b.put(t.x, here().y - 1, t.z)))) break;
      }
      await this.held(() => b.go((x, y, z) => x === t.x && z === t.z, (x, y, z) => Math.hypot(x - t.x, z - t.z), { maxTicks: 100, dig: false, place: false, sprint: false }));
    }
    if (here().x !== t.x || here().z !== t.z) {
      this.f.log(`${this.f.at()}с не вернулся на столб, спускаюсь обычным путём`);
      return;
    }
    let bad = 0;
    while (here().y > t.ground + 2 && bad < 6) {
      const c = here();
      if (this.cloudBelow() || this.cloudAt()) {
        if (this.cloudAt()) await b.pillar(1, { sturdy: false });
        await b.tick(5);
        continue;
      }
      const ok = await this.held(async () => {
        for (let i = 0; i < 10 && Math.hypot(b.pos.x - t.x - 0.5, b.pos.z - t.z - 0.5) > 0.2; i += 1) {
          b.steer({ x: t.x + 0.5, z: t.z + 0.5 }, { sprint: false });
          this.bot.setControlState("sneak", true);
          await b.tick();
        }
        b.stop();
        if (!(await b.dig(t.x, c.y - 1, t.z, { any: true }))) return false;
        for (let i = 0; i < 12 && !(this.bot.entity.onGround && here().y < c.y); i += 1) await b.tick();
        return true;
      });
      if (!ok) bad += 1;
      if (here().x !== t.x || here().z !== t.z) break;
    }
  }
}
