/**
 * Прогрев живого Директора: тот же код Системы B на подставном мире, до первого показа.
 *
 * V8 собирает быстрый код функции только после многих её вызовов, поэтому у холодного сервиса первые секунды показа —
 * самые долгие: шаг с 24 мобами доходит до 5–8 мс при обычных 0.4. Прогрев делает ту же работу заранее, пока сцены
 * нет: отряды (стресс, все виды мобов) и охотники «Чужого», лес, пруд, уступы, бой, шумы, переезды карты.
 *
 * Свои сиды, часы и личности: на матрицу, немезид и привычки показа не влияет. Работает порциями (slice): между ними
 * цикл событий свободен для моста и HTTP. Хозяин — DirectorHost show-сервиса.
 */
import { Rng } from "../../core/src/rng.js";
import { LiveDirector } from "./live-director.js";
import { StandInPaper, encodeSlice } from "./stand-in.js";
import { CELL } from "./terrain.js";

export const WARMUP = Object.freeze({
  steps: 2000, // дальше быстрее не становится: замер — docs/AI_DIRECTOR.md, «Прогрев»
  sliceMs: 4, // порция работы между делами цикла событий
  mobs: 24,
  trees: 220,
  side: 112,
});

/** Подставная сцена: стример то стоит, то идёт по кругу, временами крадётся, шумит, ставит блоки и бьёт ближайшего. */
class Scene {
  constructor({ seed, stressMobs, engineFor }) {
    const rng = new Rng(`warm-up:${seed}`);
    const at = () => rng.int(-WARMUP.side / 2, WARMUP.side / 2);
    const trees = new Set();
    for (let i = 0; i < WARMUP.trees; i++) trees.add(`${at()},${at()}`);
    const wall = (x, z) => Math.abs(x) + Math.abs(z) > 2 && trees.has(`${x},${z}`);
    const pond = (x, z) => x > 10 && x < 17 && z > -20 && z < 6;
    this.cls = (x, z) => (wall(x, z) ? CELL.wall : pond(x, z) ? CELL.water : CELL.floor);
    this.floor = (x) => 64 + (Math.floor(x / 14) & 1);
    this.angle = 0;
    this.ms = 0;
    const now = () => this.ms;
    this.engine = engineFor ? engineFor(now) : null;
    this.paper = new StandInPaper({ wall, senses: { sneaking: false, sprinting: false, invisible: false, light: 10, inWater: false } });
    // без бюджета тика: он растянул бы такты мозгов как раз у холодного или занятого процесса, и работы вышло бы меньше
    this.live = new LiveDirector({ seed: `warm-up:${seed}`, stressMobs, engine: this.engine, now, timeBudgetMs: 0 });
  }

  step() {
    const { live, paper } = this;
    const s = paper.streamer;
    this.ms += 50;
    paper.step();
    const phase = paper.tick % 400;
    if (phase > 250) this.angle += 0.012; // стоит 250 тиков (мобы доходят и бьют), идёт 150
    s.x = 14 * Math.cos(this.angle);
    s.z = 14 * Math.sin(this.angle);
    s.yaw = (this.angle * 57.3) % 360;
    paper.senses.sneaking = phase < 80;
    if (paper.tick % 25 === 0) paper.strike(4);
    if (paper.tick % 7 === 0) paper.events.push({ type: "noise", kind: "step", x: s.x, y: s.y, z: s.z, radius: 6 });
    if (paper.tick % 90 === 0) paper.events.push({ type: "bot_placed", x: Math.floor(s.x), y: s.y, z: Math.floor(s.z) });
    live.observe({ entities: paper.entities(), streamerId: s.id, tick: paper.tick });
    const r = live.step();
    if (r.terrain) live.setTerrain(encodeSlice({ x0: r.terrain.x0, z0: r.terrain.z0, w: r.terrain.w, d: r.terrain.d, cls: this.cls, floor: this.floor }));
    if (r.frame) live.applyAck(paper.frame(r.frame));
    if (this.engine && paper.tick % 5 === 0) live.updatePersonas(0.25);
  }
}

export class WarmUp {
  /**
   * @param {object} [o]
   * @param {number} [o.steps] шагов всего (три из четырёх — отряды, остальные — охотники)
   * @param {((now: () => number) => object)|null} [o.engineFor] Система A для сцены прогрева по её часам
   */
  constructor({ steps = WARMUP.steps, engineFor = null } = {}) {
    this.steps = steps;
    this.done = 0;
    this.ms = 0; // время работы, без пауз между порциями
    this.horde = new Scene({ seed: "horde", stressMobs: WARMUP.mobs, engineFor });
    this.alien = new Scene({ seed: "alien", stressMobs: 0, engineFor });
  }

  /** Порция: шаги, пока не вышло budgetMs (хотя бы один). @returns {boolean} прогрев закончен */
  slice(budgetMs = WARMUP.sliceMs) {
    const t0 = performance.now();
    while (this.done < this.steps) {
      (this.done % 4 === 3 ? this.alien : this.horde).step();
      this.done++;
      if (performance.now() - t0 >= budgetMs) break;
    }
    this.ms += performance.now() - t0;
    return this.done >= this.steps;
  }
}
