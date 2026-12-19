/**
 * Память о привычках игрока (Система B, M16): счётчики эпизодов «прятался в одном месте», «убегал по воде»,
 * «ставил блоки-стены», «бил огнём». Счётчик дошёл до порога — открывается ответная ветка (profile.js BRANCHES):
 * проверять укрытия, обходить стены с фланга, ждать у выхода из воды, бить и отходить. Так «учится» Чужой:
 * не машинным обучением, а открытием заранее написанных веток.
 *
 * Сыр (раунд 1 критика): столб, ров, укрытие с дверью, кайт, щит — тоже привычки. Эпизод — новое узнавание приёма
 * детектором (cheese.js; не чаще раза в cheeseSec секунд) и каждые следующие cheeseSec секунд, пока он узнаёт приём
 * без перерыва: так считаются и долгий столб, и кайт вспышками. Ветка counter_* разрешает охотникам ответ —
 * контрмеру по матрице (alien.js, испытание одно за раз).
 *
 * Эпизоды считает Директор (он знает, где игрок): входы — только поведение игрока. Смерти игрока здесь нет
 * вообще — ни как входа, ни как условия: ветка за смерть не открывается (правило Брэя). Счётчики и ветки
 * переходят из сессии в сессию (toJSON/fromJSON), как матрица контрмер, вместе с местами, где игрок прятался
 * (ветка «проверять укрытия» ищет там первым делом; координаты — карты Директора, живой Директор хранит их в
 * координатах мира между сессиями).
 */
import { BRANCHES } from "./profile.js";

export const HABITS = Object.freeze(["hide_spot", "water_escape", "block_walls", "fire", "pillar", "moat", "doorway", "kite", "shield"]);

/** Приём детектора (cheese.js TACTICS) → привычка. */
export const TACTIC_HABIT = Object.freeze({ pillar: "pillar", moat_water: "moat", moat_lava: "moat", doorway: "doorway", kite: "kite", shield: "shield" });

export const HABIT = Object.freeze({
  /** Эпизодов до открытия ветки. */
  threshold: 3,
  /** Прятался: столько секунд никто из мобов не подтверждал игрока, пока охотник искал в 24 блоках… */
  hideSec: 10,
  /** …а игрок не отходил от точки дальше этого (блоков). */
  hideRadius: 3,
  /** Убегал по воде: в воде, а подтверждение было не раньше, чем столько секунд назад. */
  chaseSec: 5,
  /** Ставил стены: блоков за окно wallWindowSec, пока мобы его видели. */
  wallsPerEpisode: 3,
  wallWindowSec: 20,
  /** Огонь: не чаще эпизода за столько секунд. */
  fireGapSec: 10,
  /** Сыр: новое узнавание приёма — эпизод (не чаще раза в столько секунд); без перерыва — эпизод за столько секунд. */
  cheeseSec: 20,
  /** Ветку, открытую профилем (LLM), держит привычка с таким счётчиком. */
  minEvidence: 2,
  /** Мест, где игрок прятался, помнится не больше стольких (старые забываются). */
  spotsMax: 6,
});

export class HabitTracker {
  constructor() {
    this.counts = Object.fromEntries(HABITS.map((h) => [h, 0]));
    this.unlocked = new Set();
    this.log = []; // {t, habit, count, unlocked}
    // состояние эпизодов (время — секунды Директора)
    this.hide = null; // {x, z, since, counted}
    this.water = { armed: true, outSince: 0 };
    this.walls = []; // времена блоков
    this.wallsArmedAt = 0;
    this.fireAt = -1e9;
    this.cheese = {}; // привычка сыра → {on: узнаётся сейчас, run: секунд подряд, last: время эпизода}
    this.spots = []; // где игрок прятался (эпизоды hide_spot): {x, z}, последние spotsMax
  }

  /**
   * Эпизод «прятался» закончился (игрока нашли или он ушёл с места): место — в память. Пока игрок там, место
   * мобам не известно: иначе Директор подсказал бы им точку игрока.
   */
  closeHide() {
    if (this.hide?.counted) this.rememberSpot(this.hide.x, this.hide.z);
  }

  /** Запомнить место эпизода «прятался»: то же место (в hideRadius) освежается, старые забываются. */
  rememberSpot(x, z) {
    const i = this.spots.findIndex((p) => Math.hypot(p.x - x, p.z - z) <= HABIT.hideRadius);
    if (i >= 0) this.spots.splice(i, 1);
    this.spots.push({ x: +x.toFixed(2), z: +z.toFixed(2) });
    if (this.spots.length > HABIT.spotsMax) this.spots.shift();
  }

  /**
   * Эпизод привычки: +1 к счётчику; на пороге — ветка открыта. Возвращает открытую ветку или null.
   * @param {string} habit HABITS
   * @param {number} t секунды
   */
  note(habit, t) {
    if (!HABITS.includes(habit)) throw new Error(`HabitTracker: неизвестная привычка ${habit}`);
    this.counts[habit]++;
    let opened = null;
    for (const [b, spec] of Object.entries(BRANCHES)) {
      if (spec.habit === habit && this.counts[habit] >= HABIT.threshold && !this.unlocked.has(b)) {
        this.unlocked.add(b);
        opened = b;
      }
    }
    this.log.push({ t: +t.toFixed(1), habit, count: this.counts[habit], unlocked: opened });
    if (this.log.length > 64) this.log.shift();
    return opened;
  }

  /**
   * Наблюдение за секунду (макро-уровень Директора).
   * @param {number} t секунды
   * @param {object} s
   * @param {{x: number, z: number}|null} s.player где игрок (Директор знает)
   * @param {boolean} s.inWater игрок в воде
   * @param {number} s.sinceConfirmed секунд с последнего подтверждения игрока любым мобом
   * @param {boolean} s.searching охотник ищет в 24 блоках от игрока
   * @param {number} s.placed блоков поставлено за эту секунду
   * @param {number} s.fireHits ударов огнём по мобам за эту секунду
   * @param {string|null} [s.tactic] приём, который детектор узнаёт сейчас (cheese.js TACTICS)
   * @returns {string[]} открытые за эту секунду ветки
   */
  observe(t, { player = null, inWater = false, sinceConfirmed = Infinity, searching = false, placed = 0, fireHits = 0, tactic = null }) {
    const opened = [];
    const add = (h) => {
      const b = this.note(h, t);
      if (b) opened.push(b);
    };
    // прятался в одном месте
    if (player) {
      const h = this.hide;
      if (sinceConfirmed >= 1 && searching) {
        if (!h || Math.hypot(player.x - h.x, player.z - h.z) > HABIT.hideRadius) {
          this.closeHide();
          this.hide = { x: player.x, z: player.z, since: t, counted: false };
        } else if (!h.counted && t - h.since >= HABIT.hideSec) {
          h.counted = true;
          add("hide_spot");
        }
      } else if (sinceConfirmed < 1) {
        this.closeHide();
        this.hide = null;
      }
    }
    // убегал по воде
    if (inWater) {
      if (this.water.armed && sinceConfirmed <= HABIT.chaseSec) {
        this.water.armed = false;
        add("water_escape");
      }
      this.water.outSince = t;
    } else if (!this.water.armed && t - this.water.outSince >= 10) this.water.armed = true;
    // ставил блоки-стены, пока его видели
    if (placed > 0 && sinceConfirmed <= 10) for (let k = 0; k < placed; k++) this.walls.push(t);
    while (this.walls.length && this.walls[0] < t - HABIT.wallWindowSec) this.walls.shift();
    if (this.walls.length >= HABIT.wallsPerEpisode && t >= this.wallsArmedAt) {
      this.walls = [];
      this.wallsArmedAt = t + HABIT.wallWindowSec;
      add("block_walls");
    }
    // бил огнём
    if (fireHits > 0 && t - this.fireAt >= HABIT.fireGapSec) {
      this.fireAt = t;
      add("fire");
    }
    // сыр: новое узнавание — эпизод (не чаще раза в cheeseSec), без перерыва — эпизод каждые cheeseSec
    const ch = tactic ? TACTIC_HABIT[tactic] : null;
    for (const [h, st] of Object.entries(this.cheese)) if (h !== ch) st.on = false;
    if (ch) {
      const st = (this.cheese[ch] ??= { on: false, run: 0, last: -1e9 });
      if (!st.on) {
        st.on = true;
        st.run = 0;
        if (t - st.last >= HABIT.cheeseSec) {
          st.last = t;
          add(ch);
        }
      } else if (++st.run >= HABIT.cheeseSec) {
        st.run = 0;
        st.last = t;
        add(ch);
      }
    }
    return opened;
  }

  /** Ветку открыл профиль (LLM или правила): только при доказанной привычке. */
  unlock(branch, minEvidence = HABIT.minEvidence) {
    const spec = BRANCHES[branch];
    if (!spec || (this.counts[spec.habit] ?? 0) < minEvidence) return false;
    if (this.unlocked.has(branch)) return false;
    this.unlocked.add(branch);
    return true;
  }

  /** Для следующей сессии: незакрытый засчитанный эпизод «прятался» тоже уходит в места (сессия кончилась). */
  toJSON() {
    const spots = this.spots.map((p) => ({ ...p }));
    const h = this.hide;
    if (h?.counted) {
      const i = spots.findIndex((p) => Math.hypot(p.x - h.x, p.z - h.z) <= HABIT.hideRadius);
      if (i >= 0) spots.splice(i, 1);
      spots.push({ x: +h.x.toFixed(2), z: +h.z.toFixed(2) });
      if (spots.length > HABIT.spotsMax) spots.shift();
    }
    return { counts: { ...this.counts }, unlocked: [...this.unlocked].sort(), spots };
  }

  static fromJSON(j) {
    const h = new HabitTracker();
    if (j && typeof j === "object") {
      for (const k of HABITS) if (Number.isInteger(j.counts?.[k]) && j.counts[k] >= 0) h.counts[k] = j.counts[k];
      for (const b of Array.isArray(j.unlocked) ? j.unlocked : []) {
        // ветка из сохранения остаётся открытой, только если её привычка доказана
        if (Object.hasOwn(BRANCHES, b) && h.counts[BRANCHES[b].habit] >= HABIT.minEvidence) h.unlocked.add(b);
      }
      // годные места по порядку; rememberSpot оставит последние spotsMax
      for (const p of Array.isArray(j.spots) ? j.spots.slice(-64) : []) {
        if (Number.isFinite(p?.x) && Number.isFinite(p?.z)) h.rememberSpot(p.x, p.z);
      }
    }
    return h;
  }
}
