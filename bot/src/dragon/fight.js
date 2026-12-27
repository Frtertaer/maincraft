// Бой в Краю: от платформы у портала до смерти дракона.
//   runEnd(bot, {log, deadlineMs, exit}) -> {ok, reason, stats}
// Нужно на старте: бот в Краю, меч, кирка, лук и стрелы, от 32 блоков, еда, броня.
// Гарантия при ok: дракон убит на глазах бота, бот жив (и вошёл в портал домой, если exit).
import vec3 from "vec3";
import { Body, Interrupt } from "./body.js";
import { Climber } from "./tower.js";
import { PHASE, anglesTo, closest, contactZones, dirOf, distToBox, dragonParts, flightPath, grow, inCloud, overlap, playerBox, rayBox } from "./math.js";
const { Vec3 } = vec3;

const REACH = 2.95; // честная досягаемость меча: 3 блока от глаз до коробки
const RING = 9.5; // где стоим перед головой севшего дракона
const LIFT = { 0: 6, 1: 4, 2: 3, 3: 0 }; // столб в 3 блока спасает и от дыхания, и от эндерменов
const sleepless = () => {};

export async function runEnd(bot, opts = {}) {
  const f = new EndFight(bot, opts);
  try {
    return await f.run();
  } finally {
    f.b.dispose();
  }
}

export class EndFight {
  constructor(bot, { log = console.log, deadlineMs = 40 * 60000, exit = false, arm = null } = {}) {
    this.bot = bot;
    this.log = (m) => log(`[край] ${m}`);
    this.b = new Body(bot, this.log);
    this.w = this.b.w;
    this.deadline = Date.now() + deadlineMs;
    this.exit = exit;
    this.arm = arm; // сделать меч и кирки из того, что в сумке; зовём один раз, из норы
    this.stats = { crystals: 0, shots: 0, dragonShots: 0, strikes: 0, perches: 0, interrupts: {}, hurt: this.b.hurtLog, t: {} };
    this.t0 = Date.now();
    this.seen = new Map(); // кристаллы: id -> {pos, shots, dead}
    this.center = new Vec3(0.5, 64, 0.5);
    this.u = null;
  }
  at() {
    return Math.round((Date.now() - this.t0) / 1000);
  }

  // ---------- верхний уровень ----------
  async run() {
    const { b } = this;
    let last = "";
    try {
      // глаза в пол: на входе в Край смотришь прямо на остров, а там эндермены
      this.bot.look(this.bot.entity.yaw, -1.45, true);
      await b.tick(20);
      await b.dress();
      for (;;) {
        if (Date.now() > this.deadline) return this.result(false, "время вышло");
        if (this.won()) return await this.finish();
        b.guard = () => this.threats();
        try {
          const plan = this.plan();
          if (plan.name !== last) {
            last = plan.name;
            this.stats.t[plan.name] ??= this.at();
            const d = b.dragon();
            this.log(`${this.at()}с ${plan.name} hp=${bot5(this.bot.health)} еда=${this.bot.food} стрел=${b.arrows()} дракон=${d ? `${Math.round(d.hp)}/${d.phase}` : "?"}`);
          }
          b.doing = plan.name;
          b.keepOut = /посадку|голову|ем/.test(plan.name) ? 15 : 0;
          const before = b.ticks;
          await plan.run();
          if (b.ticks === before) await b.tick(); // план без единого такта заморозил бы бота
        } catch (e) {
          if (!(e instanceof Interrupt)) throw e;
          if (e.kind === "death") throw e;
          this.dbg(`прерывание: ${e.kind} ${e.data?.note || ""} я в ${b.pos.x.toFixed(1)},${b.pos.y.toFixed(1)},${b.pos.z.toFixed(1)}`);
          this.stats.interrupts[e.kind] = (this.stats.interrupts[e.kind] || 0) + 1;
          b.guard = null;
          b.stop();
          b.doing = `отбой: ${e.kind}`;
          if (e.kind === "цикл") this.log(`сторож: цикл без такта: ${e.data?.note}`);
          else
            await this.handle(e).catch((x) => {
              if (x?.kind !== "цикл") throw x;
              this.log(`сторож: цикл без такта: ${x.data?.note}`);
            });
          await b.tick();
        }
      }
    } catch (e) {
      if (e instanceof Interrupt && e.kind === "death") return this.result(false, `смерть: ${this.lastHurt()}`);
      this.log(`ошибка: ${e?.stack || e}`);
      return this.result(false, `ошибка: ${e?.message || e}`);
    }
  }
  result(ok, reason) {
    this.b.stop();
    const d = this.b.dragon();
    this.stats.seconds = this.at();
    this.stats.dragonHp = d ? Math.round(d.hp) : ok ? 0 : (this.lastDragonHp ?? null);
    this.stats.arrowsLeft = this.b.dead ? null : this.b.arrows();
    return { ok, reason, stats: this.stats };
  }
  lastHurt() {
    return this.b.hurtLog.slice(-4).map((h) => `${h.dmg} ${h.by}`).join(", ") || "неизвестно";
  }
  won() {
    const d = this.b.dragon();
    if (d) {
      this.lastDragonHp = d.hp;
      this.sawDragon = true;
      if (d.phase === PHASE.DYING || d.hp <= 0) this.killed = true;
    } else if (this.b.ticks % 40 === 0) {
      // дракона нет, а портал домой открыт: он уже мёртв (например, бот перезапущен после победы)
      const c = this.podium();
      if (c.top != null && [1, 2].some((i) => this.w.name(i, c.ground, 0) === "end_portal" || this.w.name(i, c.ground - 1, 0) === "end_portal")) this.killed = true;
    }
    return !!this.killed;
  }
  async finish() {
    const { b } = this;
    this.log(`${this.at()}с дракон умирает`);
    b.guard = () => this.threats();
    for (let i = 0; i < 400; i += 1) {
      try {
        await b.tick();
        if (!b.dragon()) break;
      } catch (e) {
        if (e.kind === "death") return this.result(true, "дракон убит, бот погиб после победы");
        b.guard = null;
        await this.handle(e);
        b.guard = () => this.threats();
      }
    }
    if (this.exit) await this.enterPortal().catch(sleepless);
    return this.result(true, "дракон убит");
  }
  async enterPortal() {
    const { b, w } = this;
    const c = this.podium();
    b.guard = null;
    const inPortal = () => /overworld/.test(String(this.bot.game.dimension));
    await b.near(c.x + 0.5, null, c.z + 0.5, 3.4, { maxTicks: 1200, until: inPortal });
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      if (inPortal()) return;
      if (w.name(c.x + dx * 2, c.ground, c.z + dz * 2) !== "end_portal") continue;
      for (let i = 0; i < 80 && !inPortal(); i += 1) {
        b.steer(new Vec3(c.x + 0.5 + dx * 2, 0, c.z + 0.5 + dz * 2), { sprint: false });
        await b.tick();
      }
    }
  }

  // Что делать сейчас.
  plan() {
    const { b } = this;
    this.trackCrystals();
    const d = b.dragon();
    if (this.mustHide(d)) return { name: "прячусь", run: () => this.hide() };
    if (this.inHole) return { name: "выхожу из ямы", run: () => this.leaveHole() };
    if (b.needFood() && !b.cloudHere(0.4) && !this.busyDragon(d)) return { name: "ем", run: () => b.eat() };
    if (!this.onIsland()) return { name: "к острову", run: () => this.arrive() };
    if (this.arm) return { name: "вооружаюсь", run: () => this.armUp() };
    if (b.blocks() < 24) return { name: "беру блоки", run: () => this.gatherBlocks(40) };
    const left = this.liveCrystals();
    const bow = b.hasBow();
    // без лука кристаллы бьём руками, и пока они лечат дракона, посадки пропускаем
    if (!bow && (left.length || this.needScan())) return left.length ? { name: "лезу к кристаллам", run: () => (this.climber ||= new Climber(this)).smash(left) } : { name: "ищу кристаллы", run: () => this.scan() };
    if (d?.sitting && d.pos.distanceTo(b.pos) < 60) return { name: "бью голову", run: () => this.perchFight() };
    // стрелу между прутьями решётки не провести: такие кристаллы бьём со столба, когда открытые кончились
    if (bow && (left.length || this.needScan())) {
      const climb = b.usesPick() > 60;
      const shoot = climb ? left.filter((c) => !this.caged(c)) : left;
      if (shoot.length) return { name: "сбиваю кристаллы", run: () => this.shootCrystals(shoot) };
      if (this.needScan()) return { name: "ищу кристаллы", run: () => this.scan() };
      return { name: "лезу к клеткам", run: () => (this.climber ||= new Climber(this)).smash(left) };
    }
    return { name: "жду посадку", run: () => this.waitPerch() };
  }
  // ---------- невидимость ----------
  // Первый осмотр севшего дракона решает, будет ли он видеть бота до конца боя (см. Body.watchSight).
  mustHide(d) {
    const { b } = this;
    if (b.sees != null || this.noHide || !this.onIsland()) return false;
    const ph = d ? d.phase : b.phase; // на заходе дракон бывает дальше дальности слежения
    // заход тянется до минуты и может сорваться; сама посадка длится не меньше 150 тактов, этого хватает
    if (ph === PHASE.LANDING) return b.ticks - (b.phaseAt ?? 0) < 700;
    // вдали от стойки дракон ищет цель на сотом такте осмотра, вблизи на первом
    return ph === PHASE.SCAN && !this.inView(d);
  }
  dragonEye(d) {
    const pod = this.podium();
    if (d?.sitting || pod.top == null) return d ? d.pos.offset(0, 6.8, 0) : null;
    return new Vec3(0.5, pod.top + 1 + 6.8, 0.5);
  }
  // Виден ли бот из глаз севшего дракона; запас в блок на то, что сядет он не ровно в середину.
  inView(d, me = this.b.eye) {
    const e = this.dragonEye(d);
    if (!e) return true;
    return [[0, 0], [1.2, 0], [-1.2, 0], [0, 1.2], [0, -1.2]].some(([x, z]) => !this.w.hit(e.offset(x, 0, z), me));
  }
  // Яма в три блока, а где край ниже глаз или сбоку пусто — ещё и стенки с крышкой.
  async hide() {
    const { b, w } = this;
    b.guard = () => {
      if (b.cloudHere(0.2)) this.threats();
    };
    const phase = () => b.dragon()?.phase ?? b.phase;
    const over = () => b.sees != null || ![PHASE.LANDING, PHASE.SCAN].includes(phase());
    const inside = () => !this.inView(b.dragon());
    if (!inside()) {
      let q = b.startCell();
      const good = (x, y, z) => w.stand(x, y, z) && [1, 2, 3, 4].every((i) => w.name(x, y - i, z) === "end_stone");
      // время есть — роем там, откуда потом два шага до головы
      for (let i = 0; i < 12 && !b.landing(this.podium().top + 1) && !over(); i += 1) await b.tick();
      const seat = this.seat();
      const c = seat && seat.left > 100 && Math.hypot(q.x, q.z) < 32 ? this.waitCell(seat, good) : null;
      if (c) {
        await b.go((x, y, z) => x === c.x && z === c.z, (x, y, z) => Math.hypot(x - c.x, z - c.z), { maxTicks: seat.left - 80, dig: false, place: false, until: over });
        if (over()) return;
        q = b.startCell();
      }
      if (!good(q.x, q.y, q.z)) {
        const ok = await b.go(good, () => 0, { maxTicks: 80, limit: 2500, until: over });
        if (over()) return;
        if (!ok) {
          this.noHide = true;
          this.log(`${this.at()}с негде вырыть укрытие у ${b.pos.floored()}`);
          return;
        }
        q = b.startCell();
      }
      this.inHole = true;
      for (let i = 0; i < 14 && Math.hypot(b.pos.x - q.x - 0.5, b.pos.z - q.z - 0.5) > 0.15; i += 1) {
        b.steer({ x: q.x + 0.5, z: q.z + 0.5 }, { sprint: false });
        this.bot.setControlState("sneak", true);
        await b.tick();
      }
      b.stop();
      for (let k = 1; k <= 3 && !over(); k += 1) {
        if (!(await b.dig(q.x, q.y - k, q.z))) break;
        for (let i = 0; i < 14 && !(this.bot.entity.onGround && b.pos.y < q.y - k + 0.3); i += 1) await b.tick();
      }
      if (!inside() && !over()) await this.seal();
    }
    const hid = inside();
    if (!hid) this.log(`${this.at()}с из ямы ${b.pos.floored()} дракона всё равно видно`);
    while (!over()) {
      const d = b.dragon();
      // первый осмотр проходит в тот же такт, когда дракон сел; вдали ждём сотого такта
      if (d?.phase === PHASE.SCAN && hid && b.pos.distanceTo(d.pos) < 19 && Math.abs(b.pos.y - d.pos.y) < 9.5 && b.ticks - b.phaseAt >= 5) {
        b.sees = false;
        this.log(`${this.at()}с дракон сел и бота не заметил, я в ${b.pos.floored()}`);
        break;
      }
      if (b.needFood() && phase() !== PHASE.SCAN) await b.eat();
      else await b.tick();
    }
  }
  // Стенки на высоте ног и головы, потом крышка.
  async seal() {
    const { b, w } = this;
    const c = b.startCell();
    for (let y = c.y; y <= c.y + 2; y += 1) for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) if (w.open(c.x + dx, y, c.z + dz)) await b.put(c.x + dx, y, c.z + dz);
    if (w.open(c.x, c.y + 2, c.z)) await b.put(c.x, c.y + 2, c.z);
  }
  async leaveHole() {
    const { b } = this;
    this.inHole = false;
    const top = b.startCell();
    for (let y = top.y + 2; y <= top.y + 6; y += 1) if (!this.w.open(top.x, y, top.z)) await b.dig(top.x, y, top.z);
    const deep = Math.min(4, Math.min(...[[1, 0], [-1, 0], [0, 1], [0, -1]].map(([dx, dz]) => {
      const c = b.startCell();
      let n = 0;
      while (n < 5 && this.w.solid(c.x + dx, c.y + n, c.z + dz)) n += 1;
      return n;
    })));
    if (deep >= 2) await b.pillar(deep, { sturdy: false });
  }
  busyDragon(d) {
    return d?.sitting && d.pos.distanceTo(this.b.pos) < 14 && this.bot.health > 8;
  }

  // Верстак и печь ставим под землёй: на поверхности дракон за это время накрывает облаком.
  async armUp() {
    const { b, w } = this;
    const good = (x, y, z) => w.stand(x, y, z) && [1, 2, 3, 4, 5].every((i) => w.name(x, y - i, z) === "end_stone") && [[1, 0], [-1, 0]].every(([dx, dz]) => [2, 3, 4].every((i) => w.solid(x + dx, y - i, z + dz)));
    if (!this.bagDone) {
      this.bagDone = true;
      const n = await b.clearBag();
      const p = b.pos.clone();
      this.dbg(`выбросил хлам: ${n}, свободно ${this.bot.inventory.emptySlotCount()}`);
      // отойти, иначе всё вернётся в сумку
      await b.go((x, y, z) => Math.hypot(x + 0.5 - p.x, z + 0.5 - p.z) > 5 && w.surface(x, z) === y - 1, () => 0, { maxTicks: 200, limit: 8000 });
    }
    if (!(await b.go(good, () => 0, { maxTicks: 300, limit: 8000 }))) {
      if ((this.armTry = (this.armTry || 0) + 1) > 4) this.arm = null;
      return;
    }
    const c = b.startCell();
    for (let k = 1; k <= 4; k += 1) {
      if (!(await b.dig(c.x, c.y - k, c.z))) return;
      for (let i = 0; i < 14 && !(this.bot.entity.onGround && b.pos.y < c.y - k + 0.3); i += 1) await b.tick();
    }
    const y = c.y - 4;
    await b.put(c.x, y + 2, c.z);
    for (const dx of [1, -1]) for (const dy of [1, 0]) await b.dig(c.x + dx, y + dy, c.z);
    const arm = this.arm;
    this.arm = null;
    b.guard = null;
    this.inHole = true;
    const wasDead = b.dead;
    await arm();
    if (b.dead && !wasDead) throw new Interrupt("death");
    this.log(`${this.at()}с вооружился: ${b.weapon()?.name || "без оружия"}, hp ${this.bot.health.toFixed(1)}`);
  }

  // ---------- место ----------
  podium() {
    // верх бедроковой стойки в центре; высота земли вокруг — на 4 ниже
    const { w } = this;
    let top = null;
    for (let y = 100; y > w.minY + 5; y -= 1) {
      if (w.name(0, y, 0) === "bedrock") {
        top = y;
        break;
      }
    }
    return { x: 0, z: 0, top, ground: top == null ? 60 : top - 3 };
  }
  onIsland() {
    const p = this.b.pos;
    if (Math.hypot(p.x, p.z) > 92) return false;
    // на границе клеток опора может быть у соседней: по одной клетке бот вечно «шёл к острову», стоя на нём
    return [this.b.cell, this.b.startCell()].some((c) => {
      const s = this.w.surface(c.x, c.z);
      return s != null && s <= c.y; // над головой чисто
    });
  }
  async arrive() {
    const { b, w } = this;
    const open = (x, y, z) => Math.hypot(x, z) < 88 && w.stand(x, y, z) && w.surface(x, z) === y - 1;
    const h = (x, y, z) => Math.max(0, Math.hypot(x, z) - 88) * 1.2 + Math.max(0, 55 - y) * 0.8;
    const ok = await b.go(open, h, { dig: true, place: true, maxTicks: 1500, limit: 24000, sprint: false });
    if (!ok) {
      this.log(`не вышел к острову из ${b.pos.floored()}`);
      await b.tick(10);
    }
  }
  async gatherBlocks(n) {
    const { b, w } = this;
    // из своей трубы ничего не накопать: сперва выйти на ровное место
    if (this.boxed()) {
      const p = b.pos.clone();
      await b.go((x, y, z) => Math.hypot(x + 0.5 - p.x, z + 0.5 - p.z) > 3 && w.surface(x, z) === y - 1 && w.name(x, y - 1, z) === "end_stone", () => 0, { maxTicks: 300, limit: 8000 });
    }
    const c = b.startCell();
    for (let r = 1; r <= 3 && b.blocks() < n; r += 1) {
      for (let dx = -r; dx <= r; dx += 1)
        for (let dz = -r; dz <= r; dz += 1) {
          if (Math.max(Math.abs(dx), Math.abs(dz)) !== r || b.blocks() >= n) continue;
          const [x, y, z] = [c.x + dx, c.y - 1, c.z + dz];
          if (w.name(x, y, z) === "end_stone" && w.open(x, y + 1, z) && w.solid(x, y - 1, z)) await b.dig(x, y, z);
        }
    }
    await b.near(c.x + 0.5, null, c.z + 0.5, 1.2, { maxTicks: 60 });
    const x = b.ents(/^item$/).filter((e) => e.position.distanceTo(b.pos) < 6);
    for (const e of x.slice(0, 12)) await b.near(e.position.x, null, e.position.z, 1, { maxTicks: 40 });
  }

  // ---------- кристаллы ----------
  trackCrystals() {
    const now = this.b.crystals();
    for (const e of now) if (!this.seen.has(e.id)) this.seen.set(e.id, { id: e.id, pos: e.position.clone(), shots: 0, dead: false });
    const ids = new Set(now.map((e) => e.id));
    const p = this.b.pos;
    for (const c of this.seen.values()) {
      if (c.dead || ids.has(c.id)) continue;
      // исчез из виду вблизи — взорван; далеко — просто вне слежения
      if (Math.hypot(c.pos.x - p.x, c.pos.z - p.z) < 58) {
        c.dead = true;
        this.stats.crystals += 1;
        this.log(`${this.at()}с кристалл сбит (${this.stats.crystals}), стрел потрачено на него ${c.shots}, в ${c.pos}`);
      }
    }
  }
  liveCrystals() {
    return [...this.seen.values()].filter((c) => !c.dead && !c.given);
  }
  needScan() {
    return !this.scanned;
  }
  async scan() {
    // из середины острова видны все башни: дальность слежения больше радиуса кольца
    const ok = await this.b.near(0.5, null, 0.5, 14, { maxTicks: 900, until: () => this.b.crystals().some((e) => !this.seen.has(e.id)) });
    if (ok && Math.hypot(this.b.pos.x, this.b.pos.z) < 18) {
      await this.b.tick(20);
      this.trackCrystals();
      this.scanned = true;
    }
  }
  caged(c) {
    const p = c.pos.floored();
    let n = 0;
    for (let dx = -2; dx <= 2; dx += 1) for (let dz = -2; dz <= 2; dz += 1) for (let dy = -1; dy <= 3; dy += 1) if (/bars$/.test(this.w.name(p.x + dx, p.y + dy, p.z + dz) || "")) n += 1;
    return n >= 8;
  }
  // Лучший выстрел по кристаллу из точки глаз: доля удачных стрел с учётом разброса.
  shotAt(eye, c, { quick = false } = {}) {
    const caged = this.caged(c);
    const aims = caged ? [[0.5, 1.9, 0.5], [-0.5, 1.9, 0.5], [0.5, 1.9, -0.5], [-0.5, 1.9, -0.5]] : [[0, 1, 0], [0, 1.7, 0]];
    let best = null;
    for (const [x, y, z] of aims) {
      for (const s of this.b.solveShot(eye, c.pos.offset(x, y, z))) {
        if (!caged && s.t > 60 && best) continue;
        if (this.b.gazeBad(s.yaw, s.pitch, 0.05)) continue;
        const p = quick ? 1 : this.hitChance(eye, s, c);
        const score = p / (1 + s.t / 80);
        if (p > 0.08 && (!best || score > best.score)) best = { ...s, p, score };
      }
      if (best && !caged && best.p > 0.6) break;
    }
    return best;
  }
  // Разброс лука: по каждой оси треугольное распределение ±0.0172 от единичного вектора.
  hitChance(eye, s, c, n = 14) {
    const boxC = grow({ x0: c.pos.x - 1, x1: c.pos.x + 1, y0: c.pos.y, y1: c.pos.y + 2, z0: c.pos.z - 1, z1: c.pos.z + 1 }, 0.3);
    let hits = 0;
    const tri = () => (Math.random() - Math.random()) * 0.0172;
    for (let i = 0; i < n; i += 1) {
      const d = dirOf(s.yaw, s.pitch).offset(tri(), tri(), tri());
      const a = anglesTo(new Vec3(0, 0, 0), d);
      const pts = flightPath(eye, a.yaw, a.pitch, s.t + 6);
      for (let k = Math.max(0, Math.floor(s.t) - 28); k + 1 < pts.length; k += 1) {
        const seg = pts[k + 1].minus(pts[k]);
        const len = seg.norm();
        const r = rayBox(pts[k], seg.scaled(1 / len), boxC, len);
        const wall = this.w.hit(pts[k], pts[k + 1]);
        if (r && (!wall || wall.dist >= r.t - 0.05)) {
          hits += 1;
          break;
        }
        if (wall) break;
      }
    }
    return hits / n;
  }
  // Вокруг мало клеток, куда можно шагнуть бегом.
  rough(c) {
    let ok = 0;
    for (let k = 0; k < 12; k += 1) {
      const a = (k / 12) * Math.PI * 2;
      let y = c.y;
      let good = true;
      for (let r = 1; r <= 6 && good; r += 1) {
        const s = this.w.surface(Math.floor(c.x + 0.5 + Math.cos(a) * r), Math.floor(c.z + 0.5 + Math.sin(a) * r), y + 6);
        if (s == null || Math.abs(s + 1 - y) > 1) good = false;
        else y = s + 1;
      }
      if (good) ok += 1;
    }
    return ok < 6;
  }
  async shootCrystals(left) {
    const { b, w } = this;
    const eye = b.eye;
    const order = left
      .map((c) => ({ c, d: Math.hypot(c.pos.x - eye.x, c.pos.z - eye.z), caged: this.caged(c) }))
      .sort((p, q) => p.caged - q.caged || p.d - q.d);
    if (!this.bot.entity.onGround) await b.tick(3);
    // на склоне у края от облака не убежать: сначала на ровное место
    if (b.ticks > (this.roughUntil || 0) && this.rough(b.startCell())) {
      this.roughUntil = b.ticks + 1200;
      const r0 = Math.hypot(b.pos.x, b.pos.z);
      const ok = await b.go((x, y, z) => Math.hypot(x, z) < Math.min(66, r0 + 2) && w.surface(x, z) === y - 1 && !this.rough({ x, y, z }), (x, y, z) => Math.max(0, Math.hypot(x, z) - 60), { maxTicks: 500, limit: 12000, until: () => b.dragon()?.sitting });
      this.dbg(`на ровное место: ${ok}, ${b.pos.floored()}`);
      return;
    }
    // из текущей точки
    for (const o of order) {
      if (o.d > 75 || !this.bot.entities[o.c.id]) continue; // вне слежения: сначала подойти
      if (order[0].caged === false && o.caged) break;
      const s = this.shotAt(b.eye, o.c);
      if (!s || s.p < (o.caged ? 0.2 : 0.45)) continue;
      return this.fireAt(o.c, o.caged);
    }
    // ищем точку для ближайшего
    const o = order[0];
    const spot = this.findSpot(o.c, o.caged);
    if (!spot) {
      o.c.skip = (o.c.skip || 0) + 1;
      this.log(`нет точки для выстрела по ${o.c.pos} (${o.c.skip})`);
      if (o.c.skip > 3) {
        o.c.given = true;
        this.log(`кристалл ${o.c.pos} оставлен`);
      }
      const ok = await b.near(0.5, null, 0.5, 20, { maxTicks: 200 });
      this.dbg(`к центру: ${ok}`);
      return;
    }
    const at = b.pos.clone();
    const ok = await b.near(spot.x, spot.y, spot.z, 1, { maxTicks: 500, until: () => this.b.dragon()?.sitting });
    this.dbg(`к точке ${spot.x},${spot.y},${spot.z} p=${spot.p.toFixed(2)} для ${o.c.pos}: ${ok} из ${at.floored()} в ${b.pos.floored()}`);
  }
  dbg(m) {
    if (process.env.END_DEBUG) this.log(`${this.at()}с · ${m}`);
  }
  findSpot(c, caged) {
    const { b, w } = this;
    let best = null;
    const rs = caged ? [12, 16, 20, 25, 30] : [44, 52, 36, 28];
    const me = b.pos;
    for (const r of rs) {
      for (let k = 0; k < 24; k += 1) {
        const a = (k / 24) * Math.PI * 2;
        const x = Math.floor(c.pos.x + Math.cos(a) * r);
        const z = Math.floor(c.pos.z + Math.sin(a) * r);
        if (Math.hypot(x, z) > 72) continue;
        const s = w.surface(x, z, 90);
        if (s == null || !w.stand(x, s + 1, z) || w.name(x, s, z) !== "end_stone") continue;
        const p = new Vec3(x + 0.5, s + 1, z + 0.5);
        const walk = Math.hypot(p.x - me.x, p.z - me.z);
        if (best && walk > best.cost) continue;
        if (b.ents(/^enderman$/).some((e) => e.position.distanceTo(p) < 4)) continue;
        if (b.clouds().some((q) => inCloud(p, q, 1.5))) continue;
        const shot = this.shotAt(p.offset(0, 1.62, 0), c);
        if (!shot || shot.p < (caged ? 0.25 : 0.6)) continue;
        const cost = walk + (1 - shot.p) * 30;
        if (!best || cost < best.cost) best = { x: p.x, y: p.y, z: p.z, cost, p: shot.p };
      }
    }
    return best;
  }
  async fireAt(c, caged) {
    const { b } = this;
    const alive = () => !!this.bot.entities[c.id];
    let shot = null;
    const got = await b.shoot(
      () => {
        if (!alive()) return null;
        shot = this.lastAim && this.lastAim.id === c.id && this.lastAim.eye.distanceTo(b.eye) < 0.02 ? this.lastAim.s : this.shotAt(b.eye, c);
        if (shot) this.lastAim = { id: c.id, eye: b.eye, s: shot };
        return shot;
      },
      { draw: 22 }
    );
    this.dbg(`выстрел по ${c.pos} из ${b.pos.floored()}: ${got ? `t=${got.t.toFixed(0)} p=${got.p}` : "сорван"}`);
    if (!got) return;
    c.shots += 1;
    this.stats.shots += 1;
    // прямой выстрел ждём до попадания, навесной долгий — сразу натягиваем следующую
    const wait = caged ? (c.shots % 3 === 0 ? got.t + 8 : 4) : got.t + 6;
    for (let i = 0; i < wait && alive(); i += 1) await b.tick();
    this.trackCrystals();
    if (!caged && alive() && c.shots >= 4) {
      this.lastAim = null;
      if (c.shots % 4 === 0) {
        // с этой точки не выходит: сменить место
        const spot = this.findSpot(c, caged);
        if (spot) await b.near(spot.x, spot.y, spot.z, 1, { maxTicks: 300 });
      }
    }
  }

  // ---------- посадка ----------
  // Где встать, чтобы доставать до головы и не получать ни укусов, ни крыльев, ни дыхания.
  perchSpot(pos, yaw, neck = 0) {
    const { w, b } = this;
    const parts = dragonParts(pos, yaw, true, neck);
    const z = contactZones(parts);
    const hc = new Vec3((parts.head.x0 + parts.head.x1) / 2, parts.head.y0 + 0.5, (parts.head.z0 + parts.head.z1) / 2);
    const cl = hc.plus(parts.f.scaled(2.5));
    const [cx, cz] = [Math.floor(cl.x), Math.floor(cl.z)];
    let cy = Math.floor(hc.y);
    while (cy > w.minY && w.open(cx, cy, cz)) cy -= 1;
    const blind = b.sees === false; // дышать ему не на кого: ступень нужна только для досягаемости
    const flame = { x: cl.x, z: cl.z, y: cy + 1, r: blind ? 0 : 5 };
    const cost = blind ? { 0: 0, 1: 1.5, 3: 5 } : LIFT;
    const old = b.clouds();
    let best = null;
    for (let dx = -4; dx <= 4; dx += 1)
      for (let dz = -4; dz <= 4; dz += 1) {
        const x = Math.floor(hc.x) + dx;
        const zz = Math.floor(hc.z) + dz;
        const s = w.surface(x, zz, Math.floor(hc.y) + 1);
        if (s == null) continue;
        for (const lift of [0, 1, 3]) {
          const y = s + 1 + lift;
          if (y > hc.y + 2.5) continue;
          let clear = true;
          for (let q = s + 1; q <= y + 2 && clear; q += 1) clear = w.open(x, q, zz);
          if (!clear) continue;
          if (lift && x === cx && zz === cz) continue; // блок в столбе дыхания поднимет облако на нас
          const p = new Vec3(x + 0.5, y, zz + 0.5);
          const eye = p.offset(0, 1.62, 0);
          const d = distToBox(parts.head, eye);
          if (d > REACH - 0.15) continue;
          const me = playerBox(p);
          const m = grow(me, 0.2);
          if (z.bite.some((q) => overlap(q, m)) || z.push.some((q) => overlap(q, m))) continue;
          if (w.hit(eye, closest(parts.head, eye))) continue;
          const burn = inCloud(p, flame, 0.4) || old.some((q) => inCloud(p, q, 0.4));
          const far = Math.hypot(p.x - b.pos.x, p.z - b.pos.z);
          // ближе 10° к курсу дракон не поворачивается, и место остаётся годным
          const off = Math.acos(Math.min(1, ((p.x - pos.x) * parts.f.x + (p.z - pos.z) * parts.f.z) / Math.max(0.1, Math.hypot(p.x - pos.x, p.z - pos.z)))) * 57.3;
          const tight = grow(me, 0.6);
          const risky = z.bite.some((q) => overlap(q, tight)) || z.push.some((q) => overlap(q, tight));
          // к месту с другой стороны головы дорога идёт прямо под пастью
          let through = false;
          for (let k = 1; k < 8 && far < 16 && !through; k += 1) {
            const q = grow(playerBox(new Vec3(b.pos.x + ((p.x - b.pos.x) * k) / 8, Math.max(b.pos.y, p.y), b.pos.z + ((p.z - b.pos.z) * k) / 8)), 0.1);
            through = z.bite.some((v) => overlap(v, q));
          }
          const score = (burn ? 40 : 0) + (through ? 25 : 0) + (risky ? 14 : 0) + (blind ? 0 : Math.max(0, off - 8) * 0.6) + cost[lift] + d + far * 0.15 + (b.ents(/^enderman$/).some((e) => e.position.distanceTo(p) < 2.5) ? 8 : 0);
          if (!best || score < best.score) best = { x, y, z: zz, lift, base: s, burn, score, p };
        }
      }
    return best;
  }
  headPoint(parts) {
    // точка на голове, взгляд на которую не цепляет эндерменов
    const eye = this.b.eye;
    const h = parts.head;
    const near = closest(grow(h, -0.12), eye);
    const opts = [near];
    for (const fy of [0.15, 0.5, 0.85]) for (const s of [0.2, 0.5, 0.8]) opts.push(new Vec3(h.x0 + (h.x1 - h.x0) * s, h.y0 + fy, near.z), new Vec3(near.x, h.y0 + fy, h.z0 + (h.z1 - h.z0) * s));
    for (const p of opts) {
      const a = anglesTo(eye, p);
      const r = rayBox(eye, dirOf(a.yaw, a.pitch), h, REACH);
      if (!r) continue;
      if (this.b.gazeBad(a.yaw, a.pitch, 0.05)) continue;
      if (this.w.hit(eye, r.p)) continue;
      return a;
    }
    return null;
  }
  async perchFight() {
    const { b, w } = this;
    const sit = () => {
      const d = b.dragon();
      return d && d.sitting ? d : null;
    };
    let d = sit();
    if (!d) return;
    if (this.perchId !== this.stats.perches || !this.inPerch) {
      this.stats.perches += 1;
      this.inPerch = true;
      this.perchHp = d.hp;
      this.log(`${this.at()}с дракон сел: hp=${Math.round(d.hp)} фаза ${d.phase} в ${d.pos.x.toFixed(1)},${d.pos.y.toFixed(1)},${d.pos.z.toFixed(1)} угол ${(d.yaw * 57.3).toFixed(0)}, я в ${b.pos.x.toFixed(1)},${b.pos.y.toFixed(1)},${b.pos.z.toFixed(1)}`);
      this.perchId = this.stats.perches;
    }
    b.guard = () => this.threats({ perch: true });
    let spot = null;
    let bornAt = b.ticks;
    let idle = 0;
    let seen = -1;
    const hp0 = this.bot.health;
    for (;;) {
      // ни один виток не проходит без такта: иначе цикл запирает процесс, а сервер бьёт стоячего
      if (seen === b.ticks) await b.tick();
      seen = b.ticks;
      d = sit();
      if (!d) break;
      const parts = dragonParts(d.pos, d.yaw, true, d.neck);
      const eye = b.eye;
      // взлёт известен заранее: невидящий дракон сидит 100 тактов, а после 50 урона уходит любой.
      // Летит он головой вперёд, прямо через нас, поэтому щит поднимаем до взлёта.
      const left = b.sees === false && d.phase === PHASE.SCAN ? 100 - (b.ticks - b.phaseAt) : 999;
      const back = this.dug?.ready ? 14 + 4 * Math.hypot(this.dug.a.x + 0.5 - b.pos.x, this.dug.a.z + 0.5 - b.pos.z) : 9;
      if (left <= back || (b.satAt != null && b.ticks - b.satAt < 10)) break;
      // укусил один раз, укусит и второй: место посчитано с ошибкой, эту посадку пропускаем
      if (this.bot.health < hp0 - 3) {
        await this.clearLane(d, parts);
        await b.tick();
        continue;
      }
      const inReach = distToBox(parts.head, eye) <= REACH;
      const zones = contactZones(parts);
      const me = grow(playerBox(b.pos), 0.05);
      const bitten = zones.bite.some((q) => overlap(q, me)) || zones.push.some((q) => overlap(q, me));
      const burning = b.cloudHere(0.3);
      if (inReach && !bitten && !burning) {
        const a = this.headPoint(parts);
        if (a) {
          idle = 0;
          b.stop();
          const wp = b.weapon();
          if (wp && this.bot.heldItem?.name !== wp.name) await b.hold(new RegExp(`^${wp.name}$`));
          this.bot.look(a.yaw, a.pitch, true);
          await b.tick();
          if (b.ready() && sit()) {
            b.strike(d.id + 1); // голова — первая часть дракона, её номер сразу за номером самого дракона
            this.stats.strikes += 1;
            this.dbg(`удар: hp дракона ${Math.round(d.hp)}, фаза ${d.phase}, я в ${b.pos.x.toFixed(1)},${b.pos.y.toFixed(1)},${b.pos.z.toFixed(1)}`);
          }
          continue;
        }
      }
      idle += 1;
      // занять место
      if (!spot || b.ticks - bornAt > 60 || idle > 40) {
        spot = this.perchSpot(d.pos, d.yaw, d.neck);
        bornAt = b.ticks;
        idle = 0;
        const id = spot ? `${spot.x},${spot.y},${spot.z}` : "нет";
        if (id !== this.lastSpot) this.dbg(`место у головы: ${spot ? `${spot.x},${spot.y},${spot.z} столб=${spot.lift} дыхание=${spot.burn}` : "нет"}; дракон ${d.pos.x.toFixed(1)},${d.pos.y.toFixed(1)},${d.pos.z.toFixed(1)} угол ${(d.yaw * 57.3).toFixed(0)}, шея ${(d.neck * 57.3).toFixed(0)}, фаза ${d.phase}; я в ${b.pos.x.toFixed(1)},${b.pos.y.toFixed(1)},${b.pos.z.toFixed(1)}`);
        this.lastSpot = id;
      }
      if (b.spinning() && d.phase === PHASE.SCAN) {
        // крутится, пока мы дальше 10° от его курса; ждём снаружи зон касания
        spot = null;
        const r = Math.hypot(b.pos.x - d.pos.x, b.pos.z - d.pos.z);
        if (r < 11) await b.go((x, y, z) => Math.hypot(x + 0.5 - d.pos.x, z + 0.5 - d.pos.z) >= 11.5, (x, y, z) => Math.max(0, 11.5 - Math.hypot(x + 0.5 - d.pos.x, z + 0.5 - d.pos.z)), { maxTicks: 30, dig: false, place: false, until: () => !b.spinning() });
        else {
          b.stop();
          await b.tick();
        }
        continue;
      }
      const c = b.cell;
      const there = spot && c.x === spot.x && c.z === spot.z;
      const walk = spot ? Math.hypot(spot.x + 0.5 - b.pos.x, spot.z + 0.5 - b.pos.z) : 0;
      const need = there ? 0 : walk * 3.8 + (spot?.lift === 3 ? 38 : spot?.lift === 1 ? 14 : 3);
      // дышит, а мы ещё внизу: ждём конца выдоха снаружи облака и зон касания
      if (left < need + 22 && !there) {
        // не успеть: пережидаем взлёт в стороне от его курса
        await this.clearLane(d, parts);
        continue;
      }
      if (!spot || spot.burn || (!there && b.toFlame() + 15 < need)) {
        await this.standOff(d);
        spot = null;
        continue;
      }
      const yaw0 = d.yaw;
      const turned = () => Math.abs(Math.atan2(Math.sin(b.dragon().yaw - yaw0), Math.cos(b.dragon().yaw - yaw0))) > 0.3;
      if (d.phase === PHASE.SCAN && b.ticks - bornAt > 8) spot = this.perchSpot(d.pos, d.yaw, d.neck) || spot;
      await this.mount(spot, () => !sit() || turned() || (b.dragon().phase === PHASE.FLAME && Math.hypot(spot.x + 0.5 - b.pos.x, spot.z + 0.5 - b.pos.z) > 1.2));
      if (sit() && turned()) spot = null;
    }
    this.inPerch = false;
    const e = b.dragon();
    this.log(`${this.at()}с дракон взлетел: hp ${Math.round(this.perchHp)} -> ${e ? Math.round(e.hp) : "?"}`);
    if (e && e.phase !== PHASE.DYING) await this.retreat();
  }
  // Точка ожидания у севшего дракона: на луче головы, снаружи облака и зон касания.
  async standOff(d) {
    const { b, w } = this;
    const parts = dragonParts(d.pos, d.yaw, true, d.neck);
    const z = contactZones(parts);
    const hz = b.clouds();
    const ok = (x, y, zz) => {
      const p = { x: x + 0.5, y, z: zz + 0.5 };
      const me = grow(playerBox(p), 0.4);
      return !z.bite.some((q) => overlap(q, me)) && !z.push.some((q) => overlap(q, me)) && !hz.some((c) => inCloud(p, { ...c, r: c.r + 1 }, 0.3)) && w.stand(x, y, zz);
    };
    const hx = d.pos.x + parts.f.x * 13.5;
    const hzz = d.pos.z + parts.f.z * 13.5;
    const c = b.startCell();
    // боком от курса не дальше 8°: иначе на следующем осмотре дракон повернётся
    const side = (x, zz) => Math.abs((x - d.pos.x) * -parts.f.z + (zz - d.pos.z) * parts.f.x);
    const good = (x, y, zz) => ok(x, y, zz) && Math.hypot(x + 0.5 - hx, zz + 0.5 - hzz) < 4 && side(x + 0.5, zz + 0.5) < 1.7;
    if (good(c.x, c.y, c.z)) {
      b.stop();
      if (b.needFood()) await b.eat();
      else await b.tick(2);
      return;
    }
    const ph = d.phase;
    const came = await b.go(good, (x, y, zz) => Math.max(0, Math.hypot(x + 0.5 - hx, zz + 0.5 - hzz) - 1.5), { maxTicks: 140, dig: false, place: false, until: () => b.dragon()?.phase !== ph });
    if (!came) await b.tick(3);
  }
  // Встать на место; если нужна ступень, поставить блоки рядом и запрыгнуть.
  async mount(spot, until) {
    const { b, w } = this;
    const c = b.cell;
    if (c.x === spot.x && c.z === spot.z && Math.abs(c.y - spot.y) < 1) {
      await b.tick();
      return true;
    }
    const on = (x, y, z) => x === spot.x && z === spot.z && y >= spot.base + 1 && y <= spot.y;
    const h = (x, y, z) => Math.hypot(x - spot.x, z - spot.z) + Math.abs(y - spot.base - 1) * 0.5;
    if (!(await b.go(on, h, { maxTicks: 140, until, place: false }))) return false;
    if (until?.()) return false;
    const c2 = b.startCell();
    if (c2.x !== spot.x || c2.z !== spot.z) return false;
    if (c2.y < spot.y) return b.pillar(spot.y - c2.y, { until });
    return true;
  }
  // Прочь с луча головы: вбок от курса, за пределы крыльев.
  async clearLane(d, parts) {
    const { b, w } = this;
    const z = contactZones(parts);
    const off = (x, zz) => {
      const [px, pz] = [x + 0.5 - d.pos.x, zz + 0.5 - d.pos.z];
      const r = Math.hypot(px, pz) || 1;
      return { r, a: Math.acos(Math.max(-1, Math.min(1, (px * parts.f.x + pz * parts.f.z) / r))) * 57.3 };
    };
    const ok = (x, y, zz) => {
      const o = off(x, zz);
      if (o.r < 13 || o.r > 24 || o.a < 50 || !w.stand(x, y, zz)) return false;
      const me = grow(playerBox({ x: x + 0.5, y, z: zz + 0.5 }), 0.4);
      return !z.bite.some((q) => overlap(q, me)) && !z.push.some((q) => overlap(q, me));
    };
    const c = b.startCell();
    if (ok(c.x, c.y, c.z)) {
      b.stop();
      if (b.needFood()) await b.eat();
      else await b.tick(2);
      return;
    }
    const ph = d.phase;
    if (!(await b.go(ok, (x, y, zz) => Math.max(0, 13 - off(x, zz).r), { maxTicks: 60, limit: 4000, dig: false, place: false, until: () => b.dragon()?.phase !== ph }))) await b.tick(2);
  }
  async retreat() {
    const { b } = this;
    // щит в сторону дракона и отход наружу, пока он не пролетит
    b.guard = null;
    if (this.dug?.ready && Math.hypot(this.dug.a.x + 0.5 - b.pos.x, this.dug.a.z + 0.5 - b.pos.z) < 5) {
      const t = this.dug;
      await b.go((x, y, z) => x === t.a.x && z === t.a.z, (x, y, z) => Math.hypot(x - t.a.x, z - t.a.z), { maxTicks: 24, dig: false, place: false });
      if (this.inTrench()) {
        for (let i = 0, flown = 0; i < 90; i += 1) {
          const d = b.dragon();
          if (!d) break;
          if (!d.sitting) flown += 1;
          if (flown > 12 && d.pos.distanceTo(b.pos) > 15) break;
          await b.tick();
        }
        return;
      }
    }
    if (!b.hasShield()) return this.runOff();
    this.bot.activateItem(true);
    try {
      let flown = 0;
      for (let i = 0; i < 70; i += 1) {
        const d = b.dragon();
        if (!d) break;
        const a = anglesTo(b.eye, d.pos.offset(0, 1.5, 0));
        this.bot.look(a.yaw, b.gazeBad(a.yaw, a.pitch, 0.05) ? -1.2 : a.pitch, true);
        this.bot.setControlState("back", true);
        await b.tick();
        if (!d.sitting) flown += 1;
        if (flown > 14 && d.pos.distanceTo(b.pos) > 14 && !b.dragonNear(8)) break;
      }
    } finally {
      this.bot.setControlState("back", false);
      this.bot.deactivateItem();
    }
  }
  // Без щита остаётся только уйти из-под взлёта вбок.
  async runOff() {
    const { b } = this;
    for (let i = 0; i < 8; i += 1) {
      const d = b.dragon();
      if (!d || (!d.sitting && !b.dragonNear(8))) break;
      await this.clearLane(d, dragonParts(d.pos, d.yaw, true, d.neck));
    }
  }
  // Ждём посадку на луче, вдоль которого дракон зайдёт: он садится головой к игроку.
  waitSpot() {
    const { b, w } = this;
    const pod = this.podium();
    if (pod.top == null) return null;
    const clouds = b.clouds();
    let best = null;
    for (let k = 0; k < 8; k += 1) {
      const a = (k / 8) * Math.PI * 2;
      const u = new Vec3(Math.round(Math.cos(a) * 1000) / 1000, 0, Math.round(Math.sin(a) * 1000) / 1000);
      const yaw = Math.PI - Math.atan2(u.x, -u.z); // угол дракона, при котором голова смотрит вдоль u
      const at = new Vec3(0.5, pod.top + 1, 0.5);
      const spot = this.perchSpot(at, yaw);
      if (!spot) continue;
      const x = Math.floor(0.5 + u.x * 14);
      const z = Math.floor(0.5 + u.z * 14);
      const s = w.surface(x, z, pod.top + 6);
      if (s == null || !w.stand(x, s + 1, z)) continue;
      const p = new Vec3(x + 0.5, s + 1, z + 0.5);
      let cost = Math.hypot(p.x - b.pos.x, p.z - b.pos.z) + spot.score * 2;
      if (clouds.some((c) => Math.hypot(c.x - p.x, c.z - p.z) < c.r + 3)) cost += 60;
      cost += b.ents(/^enderman$/).filter((e) => e.position.distanceTo(p) < 6).length * 6;
      if (this.u === k) cost -= 12;
      if (!best || cost < best.cost) best = { k, p, y: s + 1, spot, cost };
    }
    if (best) this.u = best.k;
    return best;
  }
  // Посадка наперёд: где будет голова, куда встать и где переждать пролёт.
  seat() {
    const { b } = this;
    const pod = this.podium();
    if (pod.top == null || b.phase !== PHASE.LANDING) return null;
    const p = b.landing(pod.top + 1);
    if (!p) return null;
    if (this._seat?.p === p) return Object.assign(this._seat, { left: p.t - b.ticks });
    const zones = p.path.filter((q, i) => p.path.length - i < 80 && i % 2 === 0).map((q) => contactZones(dragonParts(q.pos, q.yaw, false, q.neck)));
    zones.push(contactZones(dragonParts(p.pos, p.yaw, true, p.neck)));
    this._seat = { p, zones, spot: this.perchSpot(p.pos, p.yaw, p.neck), left: p.t - b.ticks };
    return this._seat;
  }
  // Клетка поближе к месту у головы, которую дракон на посадке не заденет.
  waitCell(seat, ok = () => true) {
    const { b, w } = this;
    const sp = seat.spot;
    if (!sp) return null;
    const clear = (x, y, z) => {
      const me = grow(playerBox({ x: x + 0.5, y, z: z + 0.5 }), 0.35);
      return !seat.zones.some((q) => q.bite.some((k) => overlap(k, me)) || q.push.some((k) => overlap(k, me)));
    };
    const foul = b.clouds().concat(b.hotSpots());
    if (ok(sp.x, sp.base + 1, sp.z) && clear(sp.x, sp.y, sp.z) && clear(sp.x, sp.base + 1, sp.z)) return { x: sp.x, y: sp.base + 1, z: sp.z, cost: 0, on: true };
    let best = null;
    for (let dx = -11; dx <= 11; dx += 1)
      for (let dz = -11; dz <= 11; dz += 1) {
        const [x, z] = [sp.x + dx, sp.z + dz];
        const cost = Math.hypot(dx, dz) + Math.hypot(x + 0.5 - b.pos.x, z + 0.5 - b.pos.z) * 0.2;
        if (best && cost >= best.cost) continue;
        const s = w.surface(x, z, sp.base + 6);
        if (s == null || Math.abs(s - sp.base) > 3 || !w.stand(x, s + 1, z) || !ok(x, s + 1, z)) continue;
        if (foul.some((c) => Math.hypot(c.x - x - 0.5, c.z - z - 0.5) < c.r + 1.5)) continue;
        if (!clear(x, s + 1, z)) continue;
        best = { x, y: s + 1, z, cost };
      }
    return best;
  }
  /**
   * Окоп рядом с будущей головой: клетка в два блока глубиной (a) и ступенька к ней (b).
   * Крылья и голова на посадке и взлёте проходят над ним, а до места удара два шага.
   */
  trench(seat) {
    const { b, w } = this;
    const sp = seat.spot;
    if (!sp || sp.lift === 3) return null;
    const near = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    const soil = (x, z, n) => {
      const s = w.surface(x, z, sp.base + 4);
      if (s == null) return null;
      for (let i = 0; i <= n; i += 1) if (w.name(x, s - i, z) !== "end_stone") return null;
      return s;
    };
    const foul = b.clouds().concat(b.hotSpots());
    let best = null;
    for (const [dx, dz] of near.concat([[1, 1], [1, -1], [-1, 1], [-1, -1], [2, 0], [-2, 0], [0, 2], [0, -2]])) {
      const [bx, bz] = [sp.x + dx, sp.z + dz];
      const sb = soil(bx, bz, 1);
      if (sb == null || sp.base - sb > 0 || sp.base - sb < -1) continue;
      for (const [ex, ez] of near) {
        const [ax, az] = [bx + ex, bz + ez];
        if (ax === sp.x && az === sp.z) continue;
        if (soil(ax, az, 3) !== sb) continue;
        if (foul.some((c) => Math.hypot(c.x - ax - 0.5, c.z - az - 0.5) < c.r + 1.5)) continue;
        const cost = Math.hypot(dx, dz) * 2 + Math.hypot(ax - sp.x, az - sp.z) - Math.hypot(ax + 0.5, az + 0.5) * 0.3 + Math.hypot(bx - b.pos.x, bz - b.pos.z) * 0.1;
        if (!best || cost < best.cost) best = { cost, a: { x: ax, y: sb - 1, z: az }, b: { x: bx, y: sb + 1, z: bz } };
      }
    }
    return best;
  }
  async digIn(t, moved) {
    const { b, w } = this;
    const at = (p) => (x, y, z) => x === p.x && z === p.z;
    const h = (p) => (x, y, z) => Math.hypot(x - p.x, z - p.z);
    const c = b.startCell();
    const deep = w.open(t.a.x, t.a.y, t.a.z) && w.open(t.b.x, t.b.y - 1, t.b.z);
    if (!deep) {
      if (c.x !== t.b.x || c.z !== t.b.z) return b.go(at(t.b), h(t.b), { maxTicks: 60, dig: false, place: false, until: moved });
      b.stop();
      for (const y of [t.a.y + 1, t.a.y]) if (!moved() && !w.open(t.a.x, y, t.a.z)) await b.dig(t.a.x, y, t.a.z);
      if (!moved()) await b.dig(t.b.x, t.b.y - 1, t.b.z);
      await b.tick(2);
    }
    t.ready = true;
    if (c.x !== t.a.x || c.z !== t.a.z) return b.go(at(t.a), h(t.a), { maxTicks: 40, dig: false, place: false, until: moved });
    return true;
  }
  inTrench() {
    const t = this.dug;
    if (!t?.ready) return false;
    const c = this.b.startCell();
    return c.x === t.a.x && c.z === t.a.z && c.y === t.a.y;
  }
  async standAside(seat) {
    const { b, w } = this;
    const at = seat.p.pos;
    const f = dragonParts(at, seat.p.yaw, false).f;
    const ok = (x, y, z) => {
      const [px, pz] = [x + 0.5 - at.x, z + 0.5 - at.z];
      const r = Math.hypot(px, pz) || 1;
      const a = Math.acos(Math.max(-1, Math.min(1, (px * f.x + pz * f.z) / r))) * 57.3;
      return r >= 12 && r <= 20 && a > 60 && a < 125 && w.stand(x, y, z);
    };
    const c = b.startCell();
    if (!ok(c.x, c.y, c.z) && (await b.go(ok, (x, y, z) => Math.max(0, 12 - Math.hypot(x + 0.5 - at.x, z + 0.5 - at.z)), { maxTicks: 50, limit: 4000, dig: false, place: false, until: () => b.dragon()?.sitting }))) return;
    b.stop();
    await b.tick(2);
  }
  async takeSeat(seat) {
    const { b, w } = this;
    if (b.sees === false && !(this.dug?.glide === b.glide)) {
      // место считаем один раз за посадку: прогноз уже точен
      const t = seat.left > 95 ? this.trench(seat) : null;
      this.dug = { ...t, glide: b.glide };
      if (t) this.dbg(`окоп ${t.a.x},${t.a.y},${t.a.z} ступень ${t.b.x},${t.b.y},${t.b.z} к месту ${seat.spot.x},${seat.spot.y},${seat.spot.z}, до посадки ${seat.left}`);
    }
    if (this.dug?.a && !this.inTrench()) {
      // не успели зарыться: садящийся дракон идёт сквозь это место головой вперёд, ждём сбоку
      if (seat.left < 30) {
        await this.standAside(seat);
        return true;
      }
      const glide = b.glide;
      const end = b.ticks + seat.left - 30;
      await this.digIn(this.dug, () => b.glide !== glide || this.fireball() || (b.ticks > end && !this.inTrench()));
      return true;
    }
    const c = this.waitCell(seat);
    if (!c) return false;
    const ph = b.phase;
    const moved = () => b.phase !== ph;
    const at = b.startCell();
    if (this.inTrench()) {
      // в окопе только ждём
    } else if (at.x !== c.x || at.z !== c.z) {
      const ok = await b.go((x, y, z) => x === c.x && z === c.z, (x, y, z) => Math.hypot(x - c.x, z - c.z), { maxTicks: 45, dig: false, place: false, until: moved });
      if (!ok) await b.tick(2);
      return true;
    }
    b.stop();
    const sp = seat.spot;
    if (sp.lift && !this.inTrench() && seat.left > (sp.lift === 3 ? 48 : 16) && b.blocks() > sp.lift + 2) {
      // ступень готовим заранее: сидит он всего сто тактов
      if (c.on) {
        if (await b.pillar(sp.lift, { until: moved })) return true;
      } else if (sp.lift === 1 && Math.hypot(sp.x - at.x, sp.z - at.z) < 4 && w.open(sp.x, sp.base + 1, sp.z)) {
        if (await b.put(sp.x, sp.base + 1, sp.z)) return true;
      }
    }
    if (b.needFood() && seat.left > 40) {
      await b.eat();
      return true;
    }
    const wp = b.weapon();
    if (wp && this.bot.heldItem?.name !== wp.name) await b.hold(new RegExp(`^${wp.name}$`));
    const { f } = dragonParts(seat.p.pos, seat.p.yaw, true, seat.p.neck);
    const a = anglesTo(b.eye, seat.p.pos.plus(f.scaled(6.5)).offset(0, -0.5, 0));
    if (!b.gazeBad(a.yaw, a.pitch, 0.06)) this.bot.look(a.yaw, a.pitch, true);
    await b.tick();
    return true;
  }
  async waitPerch() {
    const { b } = this;
    const seat = this.seat();
    if (seat && b.sees === false && (await this.takeSeat(seat))) return;
    const ws = this.waitSpot();
    if (!ws) {
      await b.near(0.5, null, 0.5, 16, { maxTicks: 200 });
      await b.tick(5);
      return;
    }
    const d = b.dragon();
    if (d?.phase !== PHASE.LANDING && Math.hypot(b.pos.x - ws.p.x, b.pos.z - ws.p.z) > 2.5) {
      await b.near(ws.p.x, ws.y, ws.p.z, 1.2, { maxTicks: 300, until: () => b.dragon()?.sitting });
      return;
    }
    if (d && d.phase === PHASE.LANDING) {
      // курс посадки уже виден: голова окажется в 6.5 блоках от середины по ходу полёта
      const f = dragonParts(d.pos, seat ? seat.p.yaw : d.yaw, false).f;
      const [x, z] = [0.5 + f.x * 13.5, 0.5 + f.z * 13.5];
      if (Math.hypot(b.pos.x - x, b.pos.z - z) > 3) {
        const phase = d.phase;
        await b.near(x, null, z, 1.5, { maxTicks: 60, dig: false, place: false, until: () => b.dragon()?.phase !== phase });
        return;
      }
    }
    if (d && (d.phase === PHASE.APPROACH || d.phase === PHASE.LANDING)) {
      b.stop();
      const wp = b.weapon();
      if (wp && this.bot.heldItem?.name !== wp.name) await b.hold(new RegExp(`^${wp.name}$`));
      const a = anglesTo(b.eye, d.pos);
      if (!b.gazeBad(a.yaw, a.pitch, 0.06)) this.bot.look(a.yaw, a.pitch, true);
      await b.tick();
      return;
    }
    if (d && b.hasBow() && b.arrows() > 0 && (await this.shootDragon())) return;
    b.face(this.bot.entity.yaw);
    await b.tick(2);
  }
  // Стрельба влёт: тетива натянута, упреждение считаем только на время полёта и ждём верного мига.
  async shootDragon() {
    const { b } = this;
    const flying = () => {
      const d = b.dragon();
      return d && !d.sitting && d.phase !== PHASE.APPROACH && d.phase !== PHASE.LANDING && d.phase !== PHASE.DYING ? d : null;
    };
    const solve = () => {
      if (!flying()) return null;
      let t = 14;
      let s = null;
      for (let i = 0; i < 3; i += 1) {
        const p = b.dragonAhead(t + 1).offset(0, 1.5, 0);
        if (Math.hypot(p.x - b.pos.x, p.z - b.pos.z) > 78) return null;
        s = b.solveShot(b.eye, p, { maxT: 46, lob: false })[0];
        if (!s) return null;
        t = s.t;
      }
      return s;
    };
    const d0 = flying();
    if (!d0 || d0.pos.distanceTo(b.pos) > 85) return false;
    if (!(await b.hold(/^bow$/))) return false;
    b.stop();
    const hp0 = d0.hp;
    this.bot.activateItem();
    let released = false;
    try {
      for (let i = 0; i < 80; i += 1) {
        await b.tick();
        if (!flying()) return false;
        const s = solve();
        if (!s) continue;
        const bad = b.gazeBad(s.yaw, s.pitch, 0.05);
        if (bad) {
          b.face(s.yaw, s.pitch - 0.3);
          continue;
        }
        this.bot.look(s.yaw, s.pitch, true);
        if (i >= 21 && (s.t < 24 || i > 45)) {
          await b.tick();
          this.bot.deactivateItem();
          released = true;
          this.stats.dragonShots += 1;
          this.dbg(`стрела в дракона: D=${s.D.toFixed(0)} t=${s.t.toFixed(0)} hp=${Math.round(hp0)}`);
          await b.tick();
          return true;
        }
      }
      return false;
    } finally {
      if (!released) {
        const other = b.weapon();
        if (other) await this.bot.equip(other, "hand").catch(() => {});
        this.bot.usingHeldItem = false;
      }
    }
  }

  // ---------- угрозы ----------
  // Шар летит по прямой и разгоняется, поэтому считаем не время, а луч до первого блока.
  // Облако встаёт на живую цель, если она ближе 4 блоков от разрыва.
  fireball() {
    const { b } = this;
    const me = b.pos;
    let worst = null;
    for (const e of b.ents(/^dragon_fireball$/)) {
      const was = (this.balls ||= new Map()).get(e.id);
      let v = was && e.position.distanceTo(was) > 0.3 ? e.position.minus(was) : e.velocity;
      if (!was) this.balls.set(e.id, e.position.clone());
      if (!v || v.norm() < 1e-3) v = me.minus(e.position);
      const u = v.scaled(1 / v.norm());
      let near = 99;
      let at = null;
      for (let k = 0; k < 110; k += 0.5) {
        const p = e.position.plus(u.scaled(k));
        near = Math.min(near, Math.hypot(p.x - me.x, p.z - me.z) + Math.max(0, Math.abs(p.y - me.y - 0.9) - 1.4));
        at = p;
        if (this.w.solid(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z))) break;
      }
      // место разрыва помним и после того, как шар исчез: облако появится там чуть позже
      b.hot.set(e.id, { x: at.x, y: at.y - 1.5, z: at.z, r: 4.6, until: b.ticks + 25 });
      const far = Math.hypot(at.x - me.x, at.z - me.z);
      if ((far < 5 && Math.abs(at.y - me.y) < 6) || near < 1.6) if (!worst || near < worst.near) worst = { e, at, from: e.position.clone(), u, near };
    }
    return worst;
  }
  threats({ perch = false } = {}) {
    const { b } = this;
    const cl = b.cloudHere(0.2);
    if (cl) throw new Interrupt("облако", { note: `r=${cl.r.toFixed(1)} в ${cl.x.toFixed(1)},${cl.y.toFixed(1)},${cl.z.toFixed(1)}` });
    const fb = this.fireball();
    if (fb) throw new Interrupt("огненный шар", fb);
    const en = b.angryEndermen(perch ? 5 : 20);
    if (en.length && !(perch && this.height() >= 3)) throw new Interrupt("эндермен", en);
    if (!perch) {
      const d = b.dragonNear(8);
      if (d && !(d.phase === PHASE.LANDING && Math.hypot(b.pos.x, b.pos.z) > 11.5)) throw new Interrupt("дракон рядом", d);
    }
    if (this.bot.health <= (perch ? 7 : 10) && this.bot.food < 20 && b.foodItem() && !b.cloudHere(0.4)) throw new Interrupt("мало здоровья");
  }
  async handle(e) {
    const { b } = this;
    if (e.kind === "облако" || e.kind === "огненный шар") return this.dodge(e.data?.u ? e.data : null);
    if (e.kind === "дракон рядом") return this.brace();
    if (e.kind === "эндермен") return this.fightEnderman();
    if (e.kind === "мало здоровья") return this.recover();
    return b.tick();
  }
  /** Внутри своей трубы убегать некуда: шаг в сторону закрыт со всех четырёх сторон. */
  boxed() {
    const { b, w } = this;
    const c = b.startCell();
    return [[1, 0], [-1, 0], [0, 1], [0, -1]].every(([x, z]) => !w.open(c.x + x, c.y, c.z + z) || !w.open(c.x + x, c.y + 1, c.z + z));
  }
  /** Облако толщиной в полблока: на блок выше оно уже не достаёт. Подняться и переждать, пока растает. */
  async rise() {
    const { b, w } = this;
    const c = b.startCell();
    if (!w.open(c.x, c.y + 2, c.z) || !b.blockItem()) return false;
    const y = c.y;
    if (!(await b.pillar(1, { sturdy: false }))) return false;
    const near = () => b.clouds().some((q) => Math.hypot(q.x - b.pos.x, q.z - b.pos.z) < q.r + 1 && Math.abs(q.y - y) < 3);
    for (let i = 0; i < 640 && (i < 30 || near()); i += 1) {
      if (b.cloudHere(0.1) && !(await b.pillar(1, { sturdy: false }))) break;
      if (this.bot.food < 20 && this.bot.health < 16 && b.foodItem() && !b.cloudHere(0.1)) await b.eat();
      await b.tick();
    }
    this.log(`${this.at()}с переждал облако в трубе, hp ${this.bot.health.toFixed(1)}`);
    return true;
  }
  async dodge(impact) {
    const { b } = this;
    if (this.boxed() && (await this.rise())) return;
    const bad = () => {
      const l = b.clouds().map((c) => ({ x: c.x, y: c.y, z: c.z, r: c.r + 1 }));
      for (const h of b.hotSpots()) l.push({ ...h, r: h.r + 1, any: Math.abs(h.y - b.pos.y) < 6 });
      if (impact) l.push({ x: impact.at.x, y: impact.at.y - 2, z: impact.at.z, r: 5.6, any: true });
      return l;
    };
    const hz = bad();
    const d = b.dragon();
    const dz = d?.sitting ? contactZones(dragonParts(d.pos, d.yaw, true, d.neck)) : null;
    const bitten = (x, y, z) => {
      if (!dz) return false;
      const me = grow(playerBox({ x: x + 0.5, y, z: z + 0.5 }), 0.3);
      return dz.bite.some((q) => overlap(q, me)) || dz.push.some((q) => overlap(q, me));
    };
    const center = b.keepOut && d && [PHASE.APPROACH, PHASE.LANDING, PHASE.FLAME, PHASE.SCAN, PHASE.ROAR].includes(d.phase) ? 11.5 : 0;
    // в сам луч шара тоже не соваться: он рвётся о бота
    const line = (x, y, z) => {
      if (!impact) return false;
      const q = new Vec3(x + 0.5, y + 0.9, z + 0.5).minus(impact.from);
      const k = Math.max(0, q.dot(impact.u));
      return q.minus(impact.u.scaled(k)).norm() < 2.2;
    };
    const safe = (x, y, z) => !line(x, y, z) && !bitten(x, y, z) && Math.hypot(x, z) >= center && !hz.some((c) => (c.any ? Math.hypot(c.x - x - 0.5, c.z - z - 0.5) < c.r : inCloud({ x: x + 0.5, y, z: z + 0.5 }, c, 0.5)));
    const t0 = b.ticks;
    const until = () => b.ticks - t0 > 6 && !this.fireball() && !b.cloudHere(1);
    // бегом, без копания: кирка в облаке стоит жизни
    if (await b.go(safe, () => 0, { maxTicks: 70, limit: 3000, until, dig: false, place: false })) return;
    await b.go(safe, () => 0, { maxTicks: 120, limit: 3000, until });
  }
  async brace() {
    const { b } = this;
    this.bot.activateItem(true);
    try {
      for (let i = 0; i < 30; i += 1) {
        const d = b.dragon();
        if (!d) break;
        const a = anglesTo(b.eye, d.pos.offset(0, 1.5, 0));
        if (!b.gazeBad(a.yaw, a.pitch, 0.05)) this.bot.look(a.yaw, a.pitch, true);
        await b.tick();
        if (!b.dragonNear(10)) break;
      }
    } finally {
      this.bot.deactivateItem();
    }
  }
  // Клетка поблизости, которая дальше всего от края.
  midPlatform() {
    const c = this.b.startCell();
    let best = null;
    for (let dx = -3; dx <= 3; dx += 1)
      for (let dz = -3; dz <= 3; dz += 1) {
        const [x, z] = [c.x + dx, c.z + dz];
        if (!this.w.stand(x, c.y, z)) continue;
        let edge = 4;
        for (let ex = -3; ex <= 3; ex += 1) for (let ez = -3; ez <= 3; ez += 1) if (this.w.drop(x + ex, c.y, z + ez) >= 6) edge = Math.min(edge, Math.max(Math.abs(ex), Math.abs(ez)));
        const score = edge * 3 - Math.hypot(dx, dz);
        if (!best || score > best.score) best = { score, p: new Vec3(x + 0.5, c.y, z + 0.5) };
      }
    return best?.p || null;
  }
  // Рядом пропасть: на столбе один удар эндермена сбросит в пустоту, дерёмся на полу со щитом.
  overVoid() {
    const c = this.b.startCell();
    let n = 0;
    for (let dx = -3; dx <= 3; dx += 1) for (let dz = -3; dz <= 3; dz += 1) if (this.w.drop(c.x + dx, c.y, c.z + dz) >= 12) n += 1;
    return n >= 5;
  }
  bittenNow() {
    const d = this.b.dragon();
    if (!d?.sitting) return false;
    const z = contactZones(dragonParts(d.pos, d.yaw, true, d.neck));
    const me = grow(playerBox(this.b.pos), 0.1);
    return z.bite.some((q) => overlap(q, me)) || z.push.some((q) => overlap(q, me));
  }
  // Высота над соседними клетками: 3 и больше — эндермен не достаёт.
  height() {
    const c = this.b.startCell();
    let h = 12;
    for (let dx = -1; dx <= 1; dx += 1) for (let dz = -1; dz <= 1; dz += 1) if (dx || dz) h = Math.min(h, this.w.open(c.x + dx, c.y, c.z + dz) ? this.w.drop(c.x + dx, c.y, c.z + dz) : 0);
    return h;
  }
  // Эндермен ростом 2.9 не достаёт до того, кто стоит на столбе в 3 блока, а меч сверху до него достаёт.
  async fightEnderman() {
    const { b, w } = this;
    if (b.cloudHere(0.5) || this.fireball()) return this.dodge(this.fireball());
    if (this.inPerch && b.dragon()?.sitting && !this.bittenNow()) {
      // мы уже у головы: достраиваем столб на месте и продолжаем бить дракона
      const ok = await b.pillar(3 - Math.min(3, this.height()));
      this.dbg(`столб у головы: ${ok}, высота ${this.height()}`);
      if (ok) return;
    }
    const t0 = b.ticks;
    // у севшего или садящегося дракона столб не строят: голова и крылья опаснее эндермена
    const danger = () => {
      const d = b.dragon();
      return d && Math.hypot(b.pos.x - 0.5, b.pos.z - 0.5) < 11.3 && (d.sitting || d.phase === PHASE.LANDING || d.phase === PHASE.APPROACH);
    };
    if (danger()) await b.go((x, y, z) => Math.hypot(x, z) >= 12.5, (x, y, z) => Math.max(0, 12.5 - Math.hypot(x, z)), { maxTicks: 60, dig: false, place: false });
    const near = () => b.angryEndermen(24).sort((p, q) => p.position.distanceTo(b.pos) - q.position.distanceTo(b.pos));
    const height = () => this.height();
    const foes = near();
    const close = foes[0] ? foes[0].position.distanceTo(b.pos) : 99;
    // один и уже рядом: пока ставим столб, он ударит дважды, а от щита за замах не проходит ничего
    const duel = foes.length === 1 && close < 6;
    if (!duel && height() < 3 && b.blocks() >= 4 && !this.overVoid()) {
      const ok = await b.pillar(3 - Math.min(3, height()), { until: () => this.fireball() || b.cloudHere(0.2) });
      this.dbg(`столб от эндерменов: ${ok}, высота ${height()}`);
    }
    const wp = b.weapon();
    if (wp) await b.hold(new RegExp(`^${wp.name}$`));
    const high = height() >= 3;
    const home = this.overVoid() ? this.midPlatform() : null;
    const shield = b.hasShield();
    let up = false;
    const raise = () => {
      if (!up && !high && shield) {
        this.bot.activateItem(true);
        up = true;
      }
    };
    const lower = () => {
      if (up) this.bot.deactivateItem();
      up = false;
    };
    let quiet = 0;
    try {
      while (b.ticks - t0 < 600) {
        const en = near()[0];
        if (!en) break;
        const p = en.position;
        const d3 = p.distanceTo(b.pos);
        const bx = { x0: p.x - 0.3, x1: p.x + 0.3, y0: p.y, y1: p.y + 2.9, z0: p.z - 0.3, z1: p.z + 0.3 };
        const eye = b.eye;
        // бьём в грудь или в темя, но не в глаза: их видят и соседние эндермены
        const aim = new Vec3(p.x, Math.max(p.y + 0.3, Math.min(p.y + (eye.y > p.y + 3 ? 2.88 : 1.9), eye.y - 0.2)), p.z);
        let r = null;
        if (d3 < 6.5) {
          const a = b.lookAtPoint(aim);
          r = rayBox(eye, dirOf(a.yaw, a.pitch), bx, REACH);
        } else b.face(Math.atan2(-(p.x - eye.x), -(p.z - eye.z)), -0.7);
        // после замаха у эндермена 20 тактов передышки: в них и бьём, к следующему щит уже поднят
        const since = b.ticks - (b.swings?.get(en.id) ?? -99);
        const window = high || !shield || since <= 13 || since > 34;
        if (r && b.ready() && window) {
          lower();
          await b.tick();
          if (this.bot.entities[en.id]) {
            b.strike(en.id);
            quiet = 0;
            this.dbg(`удар по эндермену ${en.id} d=${d3.toFixed(1)} hp=${this.bot.health.toFixed(1)} злых ${b.angryEndermen(16).length}, после замаха ${since}`);
          }
          raise();
        } else {
          if (!(since < 12 && r)) raise(); // второй удар в ту же передышку: щит не поднимаем
          quiet += 1;
        }
        await b.tick();
        if (b.cloudHere(0.2) || this.fireball()) {
          lower();
          await this.dodge(this.fireball());
          break;
        }
        if (danger()) break;
        // не дать себя столкнуть: держимся середины площадки
        if (!high && home && b.pos.distanceTo(home) > 0.8 && this.bot.entity.onGround) {
          b.steer(home, { sprint: false });
          await b.tick(2);
          b.stop();
        }
        // подошёл второй: дуэль кончилась, наверх
        if (!high && b.angryEndermen(12).length > 1 && b.blocks() >= 4 && !this.overVoid()) break;
        if (quiet > 60 && this.bot.food < 20 && this.bot.health < 18 && high) {
          lower();
          await b.eat();
          if (wp) await b.hold(new RegExp(`^${wp.name}$`));
        }
        if (quiet > (d3 > 8 ? 40 : 80)) {
          b.mine.delete(en.id); // не подходит — значит, занят не нами
          break;
        }
        const d = b.dragon();
        if (d?.sitting && quiet > 25) break;
        if (this.bot.health <= 6 && !high) break;
      }
    } finally {
      lower();
    }
    if (this.bot.health <= 8) await this.recover();
  }
  async recover() {
    const { b } = this;
    // отойти от облаков и поесть до сытости: сытость лечит по полсердца за полсекунды
    if (b.cloudHere(1)) await this.dodge();
    const t0 = b.ticks;
    while (b.ticks - t0 < 300 && this.bot.health < 18) {
      if (b.cloudHere(0.3) || this.fireball()) {
        await this.dodge(this.fireball());
        continue;
      }
      if (this.bot.food < 20 && b.foodItem()) {
        if (!(await b.eat())) await b.tick(3);
      } else await b.tick(5);
      if (b.angryEndermen(4).length && this.bot.health > 8) break;
    }
  }
}

const bot5 = (h) => Math.round(h * 10) / 10;
