// Исполнитель пути: тик за тиком жмёт клавиши, копает и ставит блоки по дороге.
// Только обычные действия игрока: управление через setControlState, взгляд, копание, установка.
import { Vec3 } from "vec3";
import { F, Grid, Tools, BUILD, buildCount } from "./blocks.js";
import { M, MNAME } from "./astar.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function tick(bot, n = 1) {
  return new Promise((resolve) => {
    let left = n;
    const t = setTimeout(done, n * 50 + 1500); // физика молчит при смерти и смене мира
    function on() {
      left -= 1;
      if (left <= 0) done();
    }
    function done() {
      clearTimeout(t);
      bot.removeListener("physicsTick", on);
      resolve();
    }
    bot.on("physicsTick", on);
  });
}

export function stopMoving(bot) {
  for (const c of ["forward", "back", "left", "right", "jump", "sprint", "sneak"]) if (bot.getControlState(c)) bot.setControlState(c, false);
}

export const cellOf = (p) => ({ x: Math.floor(p.x), y: Math.floor(p.y + 0.001), z: Math.floor(p.z) });

/** Клетка, от которой честно искать путь: опора под краем хитбокса, вода, низкие блоки. */
export function startCell(bot, grid = new Grid(bot)) {
  const p = bot.entity.position;
  let { x, y, z } = cellOf(p);
  // на краю блока центр висит над пустотой: берём клетку, на которой держится хитбокс
  if (p.y - y > 0.55 && !grid.standable(x, y, z) && grid.standable(x, y + 1, z)) y += 1;
  if (grid.standable(x, y, z) || grid.f(x, y, z) & F.WATER) return { x, y, z };
  // sunk into soul sand, on gravel that holds for now: whatever carries the body, its own floor is never the cell of the feet
  if (bot.entity.onGround && p.y - y > 0.55 && grid.f(x, y, z) & F.STAND && grid.f(x, y + 1, z) & F.PASS) return { x, y: y + 1, z };
  if (bot.entity.onGround) {
    const near = [];
    for (let dx = -1; dx <= 1; dx += 1) for (let dz = -1; dz <= 1; dz += 1) for (const dy of [0, 1, -1]) {
      if (!grid.standable(x + dx, y + dy, z + dz)) continue;
      const d = Math.max(Math.abs(p.x - (x + dx + 0.5)), Math.abs(p.z - (z + dz + 0.5)));
      if (d < 0.85) near.push({ x: x + dx, y: y + dy, z: z + dz, d: d + Math.abs(grid.feetY(x + dx, y + dy, z + dz) - p.y) * 2 });
    }
    near.sort((a, b) => a.d - b.d);
    if (near.length) return { x: near[0].x, y: near[0].y, z: near[0].z };
  }
  return { x, y, z };
}

export class Hands {
  constructor(bot) {
    this.bot = bot;
    this.tools = new Tools(bot);
  }

  async equip(item) {
    if (!item) return false;
    if (this.bot.heldItem?.type === item.type) return true;
    try {
      await Promise.race([this.bot.equip(item, "hand"), sleep(2500).then(() => Promise.reject(new Error("equip timeout")))]);
      return true;
    } catch {
      return false;
    }
  }

  /** Сломать блок, стоя на месте. Возвращает true, если клетка стала проходимой. */
  async dig(x, y, z, { maxMs = 12000 } = {}) {
    const bot = this.bot;
    const grid = new Grid(bot);
    const t0 = Date.now();
    for (let tries = 0; tries < 12 && Date.now() - t0 < maxMs; tries += 1) {
      const f = new Grid(bot).f(x, y, z);
      if (f & F.PASS && !(f & F.LAVA)) return true;
      if (!(f & F.DIG)) return false;
      const block = bot.blockAt(new Vec3(x, y, z));
      if (!block) return false;
      this.tools.refresh();
      const best = this.tools.best(grid.state(x, y, z));
      if (best.type != null) {
        const it = bot.inventory.items().find((i) => i.type === best.type);
        await this.equip(it);
      }
      try {
        const need = bot.digTime(block);
        await Promise.race([bot.dig(block, true), sleep(need + 3000).then(() => Promise.reject(new Error("dig timeout")))]);
      } catch {
        try {
          bot.stopDigging();
        } catch { /* не копали */ }
        await tick(bot, 2);
      }
      // осыпь падает не сразу
      if (new Grid(bot).f(x, y + 1, z) & F.FALL) await tick(bot, 8);
      else if (!(new Grid(bot).f(x, y, z) & F.PASS)) await tick(bot);
    }
    return !!(new Grid(bot).f(x, y, z) & F.PASS);
  }

  buildItem() {
    const items = this.bot.inventory.items().filter((i) => BUILD.test(i.name));
    // сначала мусор, доски бережём для верстака и лодки
    const rank = (n) => (/planks/.test(n) ? 3 : /cobblestone|cobbled_deepslate/.test(n) ? 1 : 0);
    items.sort((a, b) => rank(a.name) - rank(b.name) || a.count - b.count);
    return items[0] || null;
  }

  /** Поставить блок в клетку, опираясь на соседний. */
  async place(x, y, z, item = this.buildItem(), { tries = 3 } = {}) {
    const bot = this.bot;
    if (!item) return false;
    for (let t = 0; t < tries; t += 1) {
      const g = new Grid(bot);
      const f = g.f(x, y, z);
      if (!(f & F.REPL)) return true;
      if (!(await this.equip(item))) return false;
      const eye = bot.entity.position.offset(0, bot.entity.eyeHeight, 0);
      let ref = null;
      for (const [dx, dy, dz] of [[0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0]]) {
        const s = g.f(x + dx, y + dy, z + dz);
        if (!(s & (F.STAND | F.DIG)) || s & (F.PASS | F.REPL | F.VOID)) continue;
        const face = new Vec3(x + 0.5 + dx * 0.5, y + 0.5 + dy * 0.5, z + 0.5 + dz * 0.5);
        const d = face.distanceTo(eye);
        if (d > 4.4) continue;
        // грань должна быть повёрнута к глазу
        const facing = (eye.x - face.x) * -dx + (eye.y - face.y) * -dy + (eye.z - face.z) * -dz;
        const score = d + (facing > 0 ? 0 : 3);
        if (!ref || score < ref.score) ref = { score, block: bot.blockAt(new Vec3(x + dx, y + dy, z + dz)), v: new Vec3(-dx, -dy, -dz) };
      }
      if (!ref?.block) return false;
      try {
        await bot._placeBlockWithOptions(ref.block, ref.v, { swingArm: "right", forceLook: true });
      } catch {
        /* проверим по миру */
      }
      for (let i = 0; i < 6; i += 1) {
        if (!(new Grid(bot).f(x, y, z) & F.REPL)) return true;
        await tick(bot);
      }
    }
    return false;
  }
}

export class Walker {
  constructor(bot, { log = () => {} } = {}) {
    this.bot = bot;
    this.hands = new Hands(bot);
    this.log = log;
  }

  /**
   * Пройти путь. guard() вызывается каждый тик и может вернуть строку — причину прервать шаг.
   * @returns {{ok:boolean, reason:string, i:number, at?:object}}
   */
  async follow(path, { guard = null, sprint = true, stopBefore = 0 } = {}) {
    const bot = this.bot;
    const last = path.length - 1 - stopBefore;
    try {
      for (let i = 1; i <= last; i += 1) {
        const r = await this.step(path, i, { guard, sprint });
        if (!r.ok) return { ...r, i, at: path[i], move: MNAME[path[i].t] };
        if (r.skip) i += r.skip;
      }
      return { ok: true, reason: "done", i: last };
    } finally {
      stopMoving(bot);
    }
  }

  _face(tx, tz, pitch = -0.3) { // a little down: a level gaze meets the eyes of every enderman far away
    const p = this.bot.entity.position;
    const dx = tx - p.x;
    const dz = tz - p.z;
    if (Math.hypot(dx, dz) < 0.05) return;
    this.bot.look(Math.atan2(-dx, -dz), pitch, true);
  }

  /** Один шаг пути. this.hooks (по договору этапа): before(path, i) может остановить шаг причиной, after(path, i) убирает за ним. */
  async step(path, i, opt) {
    const why = await this.hooks?.before?.(path, i);
    if (why) return { ok: false, reason: why };
    const r = await this._step(path, i, opt);
    if (r.ok && this.hooks?.after) await this.hooks.after(path, i);
    return r;
  }

  async _step(path, i, { guard, sprint }) {
    const bot = this.bot;
    const a = path[i - 1];
    const b = path[i];
    this.onStep?.(a, b);
    const dx = Math.sign(b.x - a.x);
    const dz = Math.sign(b.z - a.z);
    const tx = b.x + 0.5;
    const tz = b.z + 0.5;
    const need = this._needs(a, b);
    if (need === null) return { ok: false, reason: "blocked" };
    if (need.length && b.t === M.WALK) need.push(...this._ahead(path, i, dx, dz));
    if (need.length) {
      // копать и ставить можно только стоя
      stopMoving(bot);
      const g0 = guard?.();
      if (g0) return { ok: false, reason: g0 };
      for (let w = 0; w < 12 && !bot.entity.onGround && !bot.entity.isInWater; w += 1) await tick(bot);
      for (const act of need) {
        const g1 = guard?.();
        if (g1) return { ok: false, reason: g1 };
        if (act.dig) {
          if (!(await this._reach(act, a))) return { ok: false, reason: "reach" };
          if (!(await this.hands.dig(act.x, act.y, act.z))) return { ok: false, reason: "dig" };
        }
      }
    }
    if (b.t === M.BRIDGE) return this._bridge(a, b, dx, dz, guard);
    if (b.t === M.PILLAR) return this._pillar(a, b, guard);
    if (b.t === M.DOWN) return this._down(a, b, guard);
    if (b.t === M.STEP_PLACE) {
      stopMoving(bot);
      if (!(await this.hands.place(b.x, b.y - 1, b.z))) return { ok: false, reason: "place" };
    }
    if (b.t === M.JUMP) return this._jump(a, b, dx, dz, guard);

    const grid = new Grid(bot);
    const next = path[i + 1];
    const straight = next && Math.sign(next.x - b.x) === dx && Math.sign(next.z - b.z) === dz && next.t !== M.BRIDGE && next.t !== M.PILLAR && next.t !== M.DOWN;
    const feetB = grid.feetY(b.x, b.y, b.z);
    const wetB = !!(grid.f(b.x, b.y, b.z) & F.WATER);
    // мелкая вода с дном под ногами: идём вброд, иначе в низком ходе бот всплывает и упирается головой в притолоку
    const shallow = (q) => !!(grid.f(q.x, q.y - 1, q.z) & F.STAND) && !(grid.f(q.x, q.y + 1, q.z) & F.WATER);
    const wade = a.y === b.y && shallow(a) && shallow(b);
    // опасный край за клеткой: лава или глубокий обрыв — не разгоняться
    const edge = !straight && this._danger(grid, b.x + dx, b.y, b.z + dz);
    const deepDrop = b.t === M.DROP && a.y - b.y >= 2;
    const len = Math.hypot(tx - a.x - 0.5, tz - a.z - 0.5) || 1;
    const maxTicks = 50 + (a.y - b.y > 3 ? (a.y - b.y) * 3 : 0) + (wetB ? 60 : 0);
    let jumped = 0;
    for (let t = 0; t < maxTicks; t += 1) {
      const why = guard?.();
      if (why) return { ok: false, reason: why };
      const e = bot.entity;
      const p = e.position;
      const rx = tx - p.x;
      const rz = tz - p.z;
      const dist = Math.hypot(rx, rz);
      const along = (rx * dx + rz * dz) / (dx && dz ? Math.SQRT2 : 1); // сколько осталось вдоль шага
      const inWater = e.isInWater;
      const vertOk = b.t === M.SWIM_DOWN ? p.y < b.y + 0.6 : b.t === M.SWIM_UP ? p.y > b.y - 0.35 : wetB ? Math.abs(p.y - b.y) < 1.1 : Math.abs(p.y - feetB) < 0.35 || (p.y > feetB && p.y - feetB < 0.6 && b.t !== M.UP);
      const landed = e.onGround || inWater;
      const tol = edge || deepDrop ? 0.22 : straight ? 0.55 : 0.32;
      if (vertOk && (landed || (straight && b.t === M.WALK)) && (dist < tol || (along < 0.1 && dist < 0.5) || (straight && along < 0.35 && dist < 0.75))) return { ok: true };
      if (p.y < Math.min(a.y, b.y) - 1.6 && !inWater) return { ok: false, reason: "fell" };
      if (dist > len + 1.8) return { ok: false, reason: "off" };
      // угол стены и встречное течение уравновешивают косой ход: сначала встать на линию шага
      const side = dx && dz ? 0 : dx ? rz : rx;
      if (inWater && e.isCollidedHorizontally && Math.abs(side) > 0.18) this._face(dx ? p.x : tx, dx ? tz : p.z);
      else this._face(tx, tz, inWater ? 0 : -0.1);
      bot.setControlState("forward", true);
      const slow = edge && along < 1.0;
      bot.setControlState("sneak", !!(edge === "lava" && along < 0.6 && !inWater && e.onGround && b.t === M.WALK));
      bot.setControlState("sprint", !!(sprint && !inWater && !slow && !deepDrop && (bot.food ?? 20) > 6));
      let jump = false;
      if (b.t === M.UP || b.t === M.STEP_PLACE) {
        const rise = feetB - p.y;
        if (inWater) jump = true;
        else if (rise > 0.6 && e.onGround && along < 1.35 && Math.abs(rx * dz - rz * dx) < 0.45) jump = true;
        else if (rise > 0.3 && !e.onGround) jump = false;
      } else if (inWater) {
        // under a lintel two blocks above the floor of the cell a floating head hits the stone: stay low
        const low = !(grid.f(b.x, b.y + 2, b.z) & F.PASS) || !(grid.f(a.x, a.y + 2, a.z) & F.PASS);
        jump = wetB ? p.y < b.y + (low ? 0.02 : 0.35) || b.t === M.SWIM_UP : true;
        if (b.t === M.SWIM_DOWN || wade) jump = false;
        // the sneak key pulls a swimmer down (goDownInWater of the real client), the physics library does not know it:
        // without this a block of depth takes 40 ticks of sinking instead of 5
        if (b.t === M.SWIM_DOWN) { bot.setControlState("sneak", true); e.velocity.y -= 0.04; }
      } else if (b.t === M.WALK && e.isCollidedHorizontally && e.onGround && t > 8 && jumped < 3) {
        jump = true; // порог из полублока или края ковра
        jumped += 1;
      }
      // half a block less the half width of a body is 0.2: farther from the middle than that the head or the feet rest on the next
      // column, and the swimmer hangs there until the air is gone. Two drowned so in shafts one block wide, 0.22 and 0.24 off
      if ((b.t === M.SWIM_UP || b.t === M.SWIM_DOWN) && dist < 0.1) bot.setControlState("forward", false);
      if (b.t === M.DROP && !e.onGround && dist < 0.15) bot.setControlState("forward", false);
      bot.setControlState("jump", jump);
      await tick(bot);
    }
    return { ok: false, reason: "stuck" };
  }

  /**
   * A straight level tunnel in solid rock: the arm reaches two more steps, so they are dug from the same place and walked in one
   * go. Only where nothing but rock is around them: no lava, no cave to open into.
   */
  _ahead(path, i, dx, dz) {
    const out = [];
    const g = new Grid(this.bot), eye = this.bot.entity.position.offset(0, this.bot.entity.eyeHeight, 0);
    for (let k = 1; k <= 2; k += 1) {
      const p = path[i + k - 1], q = path[i + k];
      if (!q || q.t !== M.WALK || q.y !== p.y || Math.sign(q.x - p.x) !== dx || Math.sign(q.z - p.z) !== dz || Math.abs(q.x - p.x) + Math.abs(q.z - p.z) !== 1) break;
      if (eye.distanceTo(new Vec3(q.x + 0.5, q.y + 0.5, q.z + 0.5)) > 4.3) break;
      const rock = [[q.x + dx, q.y, q.z + dz], [q.x + dx, q.y + 1, q.z + dz], [q.x + dz, q.y, q.z + dx], [q.x + dz, q.y + 1, q.z + dx], [q.x - dz, q.y, q.z - dx], [q.x - dz, q.y + 1, q.z - dx], [q.x, q.y + 2, q.z], [q.x, q.y, q.z], [q.x, q.y + 1, q.z]];
      if (rock.some(([x, y, z]) => { const f = g.f(x, y, z); return f & (F.PASS | F.LAVA | F.WATER | F.FALL) || !(f & (F.DIG | F.STAND)); })) break;
      const more = this._needs(p, q);
      if (!more?.length) break;
      out.push(...more);
    }
    return out;
  }

  _danger(g, x, y, z) {
    const f = g.f(x, y, z);
    if (!(f & F.PASS)) return f & F.LAVA ? "lava" : null;
    for (let d = 1; d <= 4; d += 1) {
      const q = g.f(x, y - d, z);
      if (q & F.LAVA) return "lava";
      if (q & (F.STAND | F.WATER | F.LOW)) return null;
      if (!(q & F.PASS)) return null;
    }
    return "drop";
  }

  /** Что нужно сломать, чтобы сделать шаг. null — шаг стал невозможен. */
  _needs(a, b) {
    const g = new Grid(this.bot);
    const out = [];
    const want = (x, y, z) => {
      const f = g.f(x, y, z);
      if (f & (F.LAVA | F.HURT | F.VOID)) return false;
      if (f & (F.PASS | F.LOW)) return true;
      if (!(f & F.DIG)) return false;
      const n = g.f(x, y + 1, z) | g.f(x + 1, y, z) | g.f(x - 1, y, z) | g.f(x, y, z + 1) | g.f(x, y, z - 1);
      if (n & F.LAVA) return false;
      out.push({ dig: true, x, y, z });
      return true;
    };
    // снизу вверх низкий блок (кувшинка, ковёр) такой же потолок: сломать
    const above = (x, y, z) => {
      const f = g.f(x, y, z);
      if (!(f & F.LOW) || f & F.PASS) return want(x, y, z);
      if (!(f & F.DIG)) return false;
      out.push({ dig: true, x, y, z });
      return true;
    };
    let ok = true;
    switch (b.t) {
      case M.UP:
      case M.STEP_PLACE:
        ok = above(a.x, a.y + 2, a.z) && want(b.x, b.y + 1, b.z) && want(b.x, b.y, b.z);
        if (ok && b.t === M.UP && !(g.f(b.x, b.y - 1, b.z) & F.STAND)) ok = false;
        break;
      case M.WALK:
      case M.BRIDGE:
      case M.SWIM:
        ok = want(b.x, b.y + 1, b.z) && want(b.x, b.y, b.z);
        if (ok && b.t === M.WALK && !(g.f(b.x, b.y - 1, b.z) & F.STAND) && !(g.f(b.x, b.y, b.z) & (F.LOW | F.WATER))) ok = false;
        break;
      case M.DROP:
        ok = want(b.x, a.y + 1, b.z) && want(b.x, a.y, b.z);
        for (let y = a.y - 1; ok && y >= b.y; y -= 1) if (!(g.f(b.x, y, b.z) & (F.PASS | F.LOW))) ok = false;
        if (ok && !(g.f(b.x, b.y - 1, b.z) & F.STAND) && !(g.f(b.x, b.y, b.z) & (F.LOW | F.WATER))) ok = false;
        break;
      case M.PILLAR:
        ok = above(a.x, a.y + 2, a.z);
        break;
      case M.SWIM_UP:
        ok = above(b.x, b.y + 1, b.z);
        break;
      case M.DIAG:
        ok = g.standable(b.x, b.y, b.z);
        break;
      default:
        break;
    }
    return ok ? out : null;
  }

  // до блока должно хватать руки; если нет — подойти к центру своей клетки
  async _reach(act, a) {
    const bot = this.bot;
    const c = new Vec3(act.x + 0.5, act.y + 0.5, act.z + 0.5);
    for (let t = 0; t < 20; t += 1) {
      if (c.distanceTo(bot.entity.position.offset(0, bot.entity.eyeHeight, 0)) <= 4.6) return true;
      this._face(a.x + 0.5, a.z + 0.5);
      bot.setControlState("forward", true);
      await tick(bot);
    }
    stopMoving(bot);
    return c.distanceTo(bot.entity.position.offset(0, bot.entity.eyeHeight, 0)) <= 5;
  }

  async center(x, z, tol = 0.12, maxT = 40, guard = null) {
    const bot = this.bot;
    for (let t = 0; t < maxT; t += 1) {
      if (guard?.()) break;
      const p = bot.entity.position;
      const d = Math.hypot(x + 0.5 - p.x, z + 0.5 - p.z);
      const v = Math.hypot(bot.entity.velocity.x, bot.entity.velocity.z);
      if (d < tol && v < 0.05) break;
      this._face(x + 0.5, z + 0.5);
      bot.setControlState("sneak", !bot.entity.isInWater); // крадучись течение не пересилить
      bot.setControlState("forward", d >= tol);
      await tick(bot);
    }
    bot.setControlState("forward", false);
    bot.setControlState("sneak", false);
    const p = bot.entity.position;
    return Math.hypot(x + 0.5 - p.x, z + 0.5 - p.z) < tol + 0.15;
  }

  // Мост: крадёмся к краю, видим боковую грань опоры и ставим к ней блок, как это делает игрок.
  // Whoever is called off in the middle hangs over the edge with a hand's breadth of support, held by sneaking alone: let go, he slides on and falls.
  async _bridge(a, b, dx, dz, guard) {
    const back = async () => {
      if (!this.bot.entity || this.bot.entity.position.y < Math.min(a.y, b.y) - 0.6) return;
      const p = this.bot.entity.position, g = new Grid(this.bot);
      const on = g.f(b.x, b.y - 1, b.z) & F.STAND && Math.hypot(b.x + 0.5 - p.x, b.z + 0.5 - p.z) < 0.62 ? b : a;
      await this.center(on.x, on.z, 0.3, 14);
    };
    let r;
    try { r = await this._cross(a, b, dx, dz, guard); } catch (e) { await back(); throw e; }
    if (!r.ok && r.reason !== "fell") await back();
    return r;
  }
  async _cross(a, b, dx, dz, guard) {
    const bot = this.bot;
    if (!buildCount(bot)) return { ok: false, reason: "no-blocks" };
    const over = () => {
      const p = bot.entity.position;
      return (p.x - (a.x + 0.5)) * dx + (p.z - (a.z + 0.5)) * dz;
    };
    for (let t = 0; t < 40 && over() < 0.66; t += 1) {
      const why = guard?.();
      if (why) return { ok: false, reason: why };
      bot.setControlState("sprint", false);
      bot.setControlState("jump", false);
      bot.setControlState("sneak", true);
      bot.setControlState("forward", true);
      this._face(a.x + 0.5 + dx * 3, a.z + 0.5 + dz * 3, -1.2);
      await tick(bot);
      if (bot.entity.position.y < a.y - 1) return { ok: false, reason: "fell" };
    }
    bot.setControlState("forward", false);
    if (!(await this.hands.place(b.x, b.y - 1, b.z))) return { ok: false, reason: "place" };
    for (let t = 0; t < 40; t += 1) {
      const why = guard?.();
      if (why) return { ok: false, reason: why };
      const p = bot.entity.position;
      const left = (b.x + 0.5 - p.x) * dx + (b.z + 0.5 - p.z) * dz;
      if (left < 0.25) {
        bot.setControlState("forward", false);
        return { ok: true };
      }
      this._face(b.x + 0.5 + dx, b.z + 0.5 + dz, -1.2);
      bot.setControlState("sneak", true);
      bot.setControlState("forward", true);
      await tick(bot);
      if (p.y < a.y - 1) return { ok: false, reason: "fell" };
    }
    return { ok: false, reason: "stuck" };
  }

  async _pillar(a, b, guard) {
    const bot = this.bot;
    const item = this.hands.buildItem();
    if (!item) return { ok: false, reason: "no-blocks" };
    await this.center(a.x, a.z, 0.18, 30, guard);
    await this.hands.equip(item);
    const g = new Grid(bot);
    const floor = bot.blockAt(new Vec3(a.x, a.y - 1, a.z));
    if (!floor || !(g.f(a.x, a.y - 1, a.z) & F.STAND)) return { ok: false, reason: "no-floor" };
    // траву под ногами сначала убрать
    if (!(g.f(a.x, a.y, a.z) & F.REPL)) await this.hands.dig(a.x, a.y, a.z);
    for (let k = 0; k < 3; k += 1) {
      const why = guard?.();
      if (why) return { ok: false, reason: why };
      bot.look(bot.entity.yaw, -Math.PI / 2 + 0.01, true);
      bot.setControlState("jump", true);
      let placed = false;
      for (let t = 0; t < 14; t += 1) {
        await tick(bot);
        if (bot.entity.position.y >= a.y + 1.02) {
          bot.setControlState("jump", false);
          bot._placeBlockWithOptions(floor, new Vec3(0, 1, 0), { swingArm: "right", forceLook: true }).catch(() => {});
          placed = true;
          break;
        }
      }
      bot.setControlState("jump", false);
      for (let t = 0; t < 16; t += 1) {
        await tick(bot);
        if (bot.entity.onGround) break;
      }
      if (placed && bot.entity.position.y > b.y - 0.2 && new Grid(bot).f(a.x, a.y, a.z) & F.STAND) return { ok: true };
      await tick(bot, 4);
    }
    return { ok: false, reason: "pillar" };
  }

  async _down(a, b, guard) {
    const bot = this.bot;
    await this.center(a.x, a.z, 0.2, 30, guard);
    const g = new Grid(bot);
    const sides = g.f(a.x + 1, a.y - 1, a.z) | g.f(a.x - 1, a.y - 1, a.z) | g.f(a.x, a.y - 1, a.z + 1) | g.f(a.x, a.y - 1, a.z - 1) | g.f(a.x, a.y - 2, a.z);
    if (sides & F.LAVA) return { ok: false, reason: "lava" };
    if (!(g.f(a.x, a.y - 1, a.z) & (F.PASS)) && !(await this.hands.dig(a.x, a.y - 1, a.z))) return { ok: false, reason: "dig" };
    for (let t = 0; t < 40; t += 1) {
      const why = guard?.();
      if (why) return { ok: false, reason: why };
      await tick(bot);
      if ((bot.entity.onGround || bot.entity.isInWater) && bot.entity.position.y < a.y - 0.4) return { ok: true };
      if (t > 10 && bot.entity.onGround) await this.center(a.x, a.z, 0.1, 10, guard);
    }
    return { ok: false, reason: "stuck" };
  }

  async _jump(a, b, dx, dz, guard) {
    const bot = this.bot;
    const span = Math.abs(b.x - a.x) + Math.abs(b.z - a.z);
    let air = false;
    for (let t = 0; t < 45; t += 1) {
      const why = air ? null : guard?.();
      if (why) return { ok: false, reason: why };
      const e = bot.entity;
      const p = e.position;
      const gone = (p.x - (a.x + 0.5)) * dx + (p.z - (a.z + 0.5)) * dz;
      this._face(b.x + 0.5, b.z + 0.5);
      bot.setControlState("sneak", false);
      bot.setControlState("forward", true);
      bot.setControlState("sprint", span > 2 || gone < 0.3);
      const jump = e.onGround && gone > 0.28 && gone < 1;
      bot.setControlState("jump", jump);
      if (jump) air = true;
      if (air && !e.onGround && gone > span - 0.15) bot.setControlState("forward", false);
      if (air && e.onGround && gone > span - 0.75) {
        bot.setControlState("jump", false);
        return { ok: true };
      }
      if (p.y < b.y - 1.2) return { ok: false, reason: "fell" };
      await tick(bot);
    }
    return { ok: false, reason: "stuck" };
  }
}
