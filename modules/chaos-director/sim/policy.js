/**
 * Бот-стример песочницы хаоса: стратегия охотника (по умолчанию mixed, sim/bot.js) плюс то, что знает настоящий
 * бот стрима.
 *
 * Варден. Клиент видит его координаты и уровень злости (метаданные CLIENT_ANGER_LEVEL, раз в 20 тиков).
 * - Варден выбрал бота целью (ATTACK_TARGET или ROAR_TARGET) → бегство: бег прочь, без боя.
 * - Бот в коробке нюха (±24 блока по X и Z) или слышен (глаза Вардена ближе 16 + 3):
 *   - злость ≥ 40 (ещё одна услышанная вибрация +35 сделает Вардена злым) и бот слышен → тишина: подкрадывание
 *     прочь, без ударов, выстрелов, блоков и еды (шаги крадущегося и щит не слышны);
 *   - иначе → уход: бег прочь без боя (одна услышанная вибрация даёт +35 и 2 с глухоты слушателя).
 * - Варден дальше → обычная стратегия (её шум до Вардена не долетает).
 * Направление ухода: 16 лучей, счёт — «прочь от Вардена» + свободная длина луча до 8 блоков − мобы на пути.
 *
 * Проклятия инвентаря (события хаоса):
 * - гнилая плоть вместо еды: бот ест её только при голоде ≤ 6 или здоровье ≤ 6 (Голод с вероятностью 0.8);
 * - перепутанный хотбар (каждые 5 с заново): первое применение меча, лука или еды после перемешивания стоит
 *   3 тика — предмет перекладывается через окно инвентаря (clickWindow и ответ сервера). Щит во второй руке,
 *   блоки и предметы спасения проклятие не трогает.
 */
import { makePolicy } from "../../ai-director/sim/bot.js";
import { WARDEN } from "../../warden-killer/src/mechanics.js";
import { MOBS } from "../../ai-director/src/mobs.js";

export const STREAMER = Object.freeze({
  sniffBox: WARDEN.sensorRadius + 0.75,
  silentRange: WARDEN.listenerRadius + 3,
  angerSafe: 40,
  probe: 8,
  fumbleTicks: 3,
  shuffleEveryTicks: 100,
  rottenFood: 6,
  rottenHp: 6,
});

const DIRS = Array.from({ length: 16 }, (_, k) => [Math.cos((k * Math.PI) / 8), Math.sin((k * Math.PI) / 8)]);

export class StreamerPolicy {
  /**
   * @param {import("../../ai-director/sim/world.js").World} world
   * @param {object} meta метаданные арены
   * @param {object} [o]
   * @param {string} [o.strategy]
   * @param {import("./warden.js").WardenBridge|null} [o.bridge] можно задать позже (bridge создаётся после мира)
   */
  constructor(world, meta, { strategy = "mixed", bridge = null } = {}) {
    this.world = world;
    this.inner = makePolicy(strategy, world, meta);
    this.bridge = bridge;
    this.shuffleFrom = -1;
    this.shuffleUntil = -1;
    this.ready = new Set();
    this.fumble = null;
    this.mode = "normal";
    this.stats = { silent: 0, evade: 0, flee: 0, fumbles: 0, fumbleTicks: 0, rottenSkipped: 0, rottenEaten: 0 };
  }

  /** Проклятие «перепутанный хотбар» до тика until. */
  shuffle(fromTick, untilTick) {
    if (this.shuffleUntil < fromTick) this.shuffleFrom = fromTick;
    this.shuffleUntil = Math.max(this.shuffleUntil, untilTick);
    this.ready.clear();
    this.fumble = null;
  }

  act() {
    const a = this.inner.act();
    const w = this.bridge ? this.bridge.active() : null;
    this.mode = "normal";
    if (w) {
      const b = this.world.bot;
      const near = Math.abs(b.x - w.x) < STREAMER.sniffBox && Math.abs(b.z - w.z) < STREAMER.sniffBox;
      const heard = this.bridge.hearDistance() < STREAMER.silentRange;
      if (this.bridge.hunting()) return this.away(w, "flee");
      if (near || heard) return this.away(w, heard && w.clientAnger >= STREAMER.angerSafe ? "silent" : "evade");
    }
    return this.curses(a);
  }

  /** Уход от Вардена: подкрадывание (тишина) или бег (уход, бегство). Щит — только в тишине. */
  away(w, mode) {
    const world = this.world;
    const b = world.bot;
    const g = world.grid;
    this.mode = mode;
    this.stats[mode]++;
    const ax = b.x - w.x;
    const az = b.z - w.z;
    const al = Math.hypot(ax, az) || 1;
    const cur = g.cellAt(b.x, b.z);
    const floor = cur >= 0 ? g.h[cur] : 0;
    let best = null;
    let bs = -Infinity;
    for (const [dx, dz] of DIRS) {
      let free = 0;
      for (let s = 0.5; s <= STREAMER.probe; s += 0.5) {
        const j = g.cellAt(b.x + dx * s, b.z + dz * s);
        if (j < 0 || !world.passable(j, null) || g.h[j] > floor + 1) break;
        free = s;
      }
      let mobs = 0;
      const px = b.x + dx * 3;
      const pz = b.z + dz * 3;
      for (const m of world.mobs) if (m.alive && MOBS[m.kind].melee && Math.hypot(m.x - px, m.z - pz) < 2.5) mobs++;
      const score = (2 * (dx * ax + dz * az)) / al + free / STREAMER.probe - 0.6 * mobs;
      if (score > bs) {
        bs = score;
        best = [dx, dz];
      }
    }
    const out = { move: { x: best[0], z: best[1] }, sprint: mode !== "silent", sneak: mode === "silent", facing: Math.atan2(best[1], best[0]), attack: null, block: false, draw: false, release: false, aim: null, eat: false, pillar: false, place: null };
    if (mode === "silent") {
      // щит к ближайшему бойцу ближнего боя (подкрадывание с щитом — 0.06 скорости ходьбы, зато не слышно)
      let near = null;
      let nd = 2.5;
      for (const m of world.mobs) {
        if (!m.alive || !MOBS[m.kind].melee) continue;
        const d = Math.hypot(m.x - b.x, m.z - b.z);
        if (d < nd) {
          nd = d;
          near = m;
        }
      }
      if (near) {
        out.block = true;
        out.facing = Math.atan2(near.z - b.z, near.x - b.x);
      }
    }
    return out;
  }

  /** Проклятия инвентаря поверх действия стратегии. */
  curses(a) {
    const b = this.world.bot;
    const tick = this.world.tick;
    if (b.foodKind === "rotten_flesh" && a.eat && b.eatT === 0) {
      if (b.food > STREAMER.rottenFood && b.hp > STREAMER.rottenHp) {
        a.eat = false;
        this.stats.rottenSkipped++;
      } else this.stats.rottenEaten++;
    }
    if (tick > this.shuffleUntil) return a;
    if ((tick - this.shuffleFrom) % STREAMER.shuffleEveryTicks === 0) {
      this.ready.clear();
      this.fumble = null;
    }
    const need = a.attack != null ? "sword" : a.draw || a.release ? "bow" : a.eat && b.eatT === 0 ? "food" : null;
    if (need === null || this.ready.has(need)) return a;
    if (!this.fumble || this.fumble.cls !== need) {
      this.fumble = { cls: need, left: STREAMER.fumbleTicks };
      this.stats.fumbles++;
    }
    this.fumble.left--;
    this.stats.fumbleTicks++;
    if (this.fumble.left <= 0) {
      this.ready.add(need);
      this.fumble = null;
    }
    // предмет ещё ищется: действие этого класса пропадает, движение остаётся
    if (need === "sword") a.attack = null;
    else if (need === "bow") {
      a.draw = false;
      a.release = false;
      a.aim = null;
    } else a.eat = false;
    return a;
  }
}
