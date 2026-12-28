// Дорога к цели по частям: ищем путь в загруженных чанках, идём, ищем дальше.
import { findPath, MNAME } from "./astar.js";
import { Grid, F } from "./blocks.js";
import { Walker, startCell, stopMoving, tick } from "./walk.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class Traveller {
  /**
   * @param ctx.bot
   * @param ctx.guard () => string|null — причина прервать шаг (угроза, голод, воздух)
   * @param ctx.handle async (reason) => void — что с ней сделать
   */
  constructor(bot, { guard = null, handle = null, log = () => {}, avoid = () => [] } = {}) {
    this.bot = bot;
    this.walker = new Walker(bot, { log });
    this.now = null; // для отладки: что делается сейчас
    this.guard = guard;
    this.handle = handle;
    this.log = log;
    this.mobs = avoid;
    this.scars = []; // места, где шаг не получился
    this.stats = { plans: 0, planMs: 0, fails: {} };
  }

  _avoid() {
    const now = Date.now();
    this.scars = this.scars.filter((s) => s.until > now);
    return [...this.scars, ...this.mobs()];
  }

  scar(x, y, z, r = 1.6, cost = 60, ms = 120000) {
    this.scars.push({ x, y, z, r, cost, until: Date.now() + ms });
  }

  start(bot) { return startCell(bot); }
  plan(...a) { return findPath(...a); }

  /** @returns {{ok:boolean, reason:string}} */
  async go(goal, { timeoutMs = 600000, plan = {}, stall = 90000, until = null, sprint = true, maxFails = 6 } = {}) {
    const bot = this.bot;
    const t0 = Date.now();
    let bestH = Infinity;
    let bestT = Date.now();
    let fails = 0;
    while (Date.now() - t0 < timeoutMs) {
      if (!bot.entity || bot.health <= 0) return { ok: false, reason: "dead" };
      const why = this.guard?.();
      if (why) {
        stopMoving(bot);
        if (!this.handle) return { ok: false, reason: why };
        await this.handle(why);
        continue;
      }
      if (until?.()) return { ok: true, reason: "until" };
      for (let i = 0; i < 20 && !bot.entity.onGround && !bot.entity.isInWater; i += 1) await tick(bot);
      const s = this.start(bot);
      if (goal.done(s.x, s.y, s.z)) return { ok: true, reason: "goal" };
      const h = goal.h(s.x, s.y, s.z);
      if (h < bestH - 6) {
        bestH = h;
        bestT = Date.now();
        fails = 0;
      } else if (Date.now() - bestT > stall) return { ok: false, reason: "stall" };
      const p = await this.plan(bot, s, goal, { avoid: this._avoid(), guard: this.guard, ...plan });
      if (p.stopped) continue; // причину разберёт начало цикла
      this.stats.plans += 1;
      this.stats.planMs += p.ms;
      if (!p.path.length || p.path.length < 2) {
        fails += 1;
        let round = "";
        if (p.nodes <= 3 && this.walled !== `${s.x},${s.y},${s.z}`) {
          // not a single step is allowed here: what stands around says why
          this.walled = `${s.x},${s.y},${s.z}`;
          const g = new Grid(bot), b = bot.entity.position;
          round = ` тело ${b.x.toFixed(2)},${b.y.toFixed(2)},${b.z.toFixed(2)} вокруг ${[-1, 0, 1, 2].map((dy) => [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]].map(([dx, dz]) => g.name(s.x + dx, s.y + dy, s.z + dz) ?? "нет").join(" ")).join(" / ")}, в сумке ${bot.inventory.items().filter((i) => /pickaxe/.test(i.name)).length} кирок`;
        }
        this.log(`[nav] нет пути от ${s.x},${s.y},${s.z} (${p.reason}, узлов ${p.nodes})${round}`);
        if (fails > maxFails) return { ok: false, reason: "no-path" };
        await this.unstick();
        continue;
      }
      // последние шаги частичного пути уже видны лучше после подхода
      const cut = p.ok ? 0 : Math.min(6, Math.floor(p.path.length / 4));
      this.now = p;
      const was = bot.entity.position.clone();
      const r = await this.walker.follow(p.path, { guard: () => this.guard?.() || (until?.() ? "until" : null), stopBefore: cut, sprint });
      if (r.ok) {
        // шаги «уже выполнены», а мы на месте (так бывает в воде): без тика цикл заморозил бы всю программу
        if (bot.entity.position.distanceTo(was) < 0.3) {
          await tick(bot, 2);
          fails += 1;
          if (fails > 12) return { ok: false, reason: "stuck" };
        }
        // частичный путь, который не приблизил: это тупик, пометить
        if (!p.ok && p.h0 - p.h < 8) {
          const e = p.path.at(-1);
          this.scar(e.x, e.y, e.z, 10, 40, 180000);
          fails += 1;
          if (fails > Math.min(8, maxFails + 2)) return { ok: false, reason: "no-progress" };
        }
        continue;
      }
      if (r.reason === "until") return { ok: true, reason: "until" };
      const own = ["stuck", "off", "fell", "blocked", "dig", "place", "reach", "pillar", "no-floor", "no-blocks", "lava"].includes(r.reason);
      if (own) {
        this.stats.fails[`${r.move}:${r.reason}`] = (this.stats.fails[`${r.move}:${r.reason}`] || 0) + 1;
        const q = bot.entity.position;
        const g = new Grid(bot);
        const names = [[r.at.x, r.at.y, r.at.z], [Math.floor(q.x), Math.floor(q.y), Math.floor(q.z)], [Math.floor(q.x), Math.floor(q.y - 0.2), Math.floor(q.z)]].map((p) => g.name(...p)).join(", ");
        this.log(`[nav] ${r.move} ${r.reason} у ${r.at.x},${r.at.y},${r.at.z}, стою ${q.x.toFixed(2)},${q.y.toFixed(2)},${q.z.toFixed(2)} (${names})`);
        // the same step that failed again and again gets more expensive each time
        const n = this.scars.filter((s) => s.x === r.at.x && s.y === r.at.y && s.z === r.at.z).length;
        if (r.reason !== "off" && r.reason !== "blocked") this.scar(r.at.x, r.at.y, r.at.z, 1.6, 60 * 4 ** Math.min(n, 4));
        fails += 1;
        if (fails > 12) return { ok: false, reason: "stuck" };
        if (fails % 4 === 3) await this.unstick();
      } else if (!this.handle && /^(alarm|dead|gone|air|budget)$/.test(r.reason)) {
        // the word of the guard is final. Asked again one tick later it could answer "nothing": mobs are looked for on every other tick,
        // and so a bot with a zombie at its throat took one step back and forth for a hundred ticks and never drew the sword
        return { ok: false, reason: r.reason };
      } else await tick(bot); // a hook said no: without a tick the loop would freeze the whole program
    }
    return { ok: false, reason: "timeout" };
  }

  // Сдвинуться с мёртвой точки: шаг в случайную сторону с прыжком
  async unstick() {
    const bot = this.bot;
    const g = new Grid(bot);
    const c = startCell(bot, g);
    const inside = g.f(c.x, c.y, c.z);
    if (!(inside & (F.PASS | F.LOW)) && inside & F.DIG) await this.walker.hands.dig(c.x, c.y, c.z);
    if (!(g.f(c.x, c.y + 1, c.z) & F.PASS)) await this.walker.hands.dig(c.x, c.y + 1, c.z);
    // never towards a drop or lava: a blind jump is how a life ends in the Nether
    const q = bot.entity.position;
    let yaw = null;
    // a wall ahead is no safety either: the body slides along it to the edge beside. With a drop anywhere near only a jump on the spot
    const near = Array.from({ length: 16 }, (_, k) => (k * Math.PI) / 8).some((a) => [0.8, 1.6, 2.4].some((r) => this.walker._danger(g, Math.floor(q.x - Math.sin(a) * r), c.y, Math.floor(q.z - Math.cos(a) * r))));
    // in the Nether never: three blocks through the air end behind the step that was looked at. Two of the seven falls to the lava began so
    if (near || /nether/.test(bot.game?.dimension ?? "")) {
      // leaning over an edge even a jump on the spot is a fall: creep back over the cell that carries the body
      await this.walker.center(c.x, c.z, 0.12, 12);
      await tick(bot, 2);
      return;
    }
    for (let n = 0; n < 12 && yaw === null; n += 1) {
      const a = Math.random() * Math.PI * 2;
      const safe = [0.8, 1.6, 2.4].every((r) => !this.walker._danger(g, Math.floor(q.x - Math.sin(a) * r), c.y, Math.floor(q.z - Math.cos(a) * r)));
      if (safe) yaw = a;
    }
    if (yaw !== null) {
      bot.look(yaw, 0, true);
      bot.setControlState("forward", true);
    }
    bot.setControlState("jump", true);
    await tick(bot, 8);
    stopMoving(bot);
    await tick(bot, 6);
  }
}

export { sleep, MNAME };
