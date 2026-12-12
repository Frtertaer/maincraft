/**
 * Антиспам очереди донатов. Деньги не теряются: донат, который антиспам не пустил в игру, всё равно учтён
 * и показан на оверлее (статус overlay_only с причиной), в игру он только не попадает.
 *
 * Правила (время — секунды хоста):
 * - below_min: донат дешевле minRub в игру не идёт;
 * - queue_full: живых заказов в очереди режиссёра уже queueMax;
 * - rate_viewer: от одного зрителя не больше perViewerPerMin воздействий за 60 с (зритель — имя без учёта
 *   регистра и ё; анонимы делят одно окно);
 * - rate_global: от всех донатов не больше perMin воздействий за 60 с.
 * Текст доната на оверлее: не дешевле textMinRub и не повтор того же текста от того же зрителя за dupWindowSec.
 */

export const ANTISPAM = Object.freeze({
  perViewerPerMin: 3,
  perMin: 20,
  queueMax: 12,
  minRub: 0,
  textMinRub: 0,
  dupWindowSec: 120,
  keep: 5000,
});

const fold = (s) => String(s ?? "").toLowerCase().replace(/ё/g, "е").replace(/\s+/g, " ").trim();

export class AntiSpam {
  /** @param {object} [params] переопределение ANTISPAM */
  constructor(params = {}) {
    this.p = { ...ANTISPAM, ...params };
    this.byViewer = new Map(); // зритель → моменты его воздействий за последние 60 с
    this.global = [];
    this.texts = new Map(); // зритель + текст → когда показан
    this.stats = { allowed: 0, below_min: 0, queue_full: 0, rate_viewer: 0, rate_global: 0, text_below_min: 0, duplicate_text: 0 };
  }

  no(reason) {
    this.stats[reason]++;
    return { ok: false, reason };
  }

  /**
   * Можно ли донату запустить воздействие в игре. Разрешение занимает место в окнах.
   * @param {string} viewer
   * @param {number} value ценность, руб.
   * @param {number} t
   * @param {{queue?: number}} [ctx] живых заказов сейчас
   */
  gameplay(viewer, value, t, { queue = 0 } = {}) {
    if (!(value >= this.p.minRub)) return this.no("below_min");
    if (queue >= this.p.queueMax) return this.no("queue_full");
    const key = fold(viewer);
    const mine = (this.byViewer.get(key) ?? []).filter((x) => t - x < 60);
    if (mine.length >= this.p.perViewerPerMin) {
      this.byViewer.set(key, mine);
      return this.no("rate_viewer");
    }
    this.global = this.global.filter((x) => t - x < 60);
    if (this.global.length >= this.p.perMin) return this.no("rate_global");
    mine.push(t);
    this.byViewer.delete(key);
    this.byViewer.set(key, mine);
    if (this.byViewer.size > this.p.keep) this.byViewer.delete(this.byViewer.keys().next().value);
    this.global.push(t);
    this.stats.allowed++;
    return { ok: true, reason: null };
  }

  /**
   * Показывать ли текст доната на оверлее.
   * @returns {{show: boolean, reason: null|"text_below_min"|"duplicate_text"}}
   */
  message(viewer, text, value, t) {
    if (!text) return { show: false, reason: null };
    if (!(value >= this.p.textMinRub)) {
      this.stats.text_below_min++;
      return { show: false, reason: "text_below_min" };
    }
    const key = `${fold(viewer)}\u0000${fold(text)}`;
    const at = this.texts.get(key);
    if (at != null && t - at < this.p.dupWindowSec) {
      this.stats.duplicate_text++;
      return { show: false, reason: "duplicate_text" };
    }
    this.texts.delete(key);
    this.texts.set(key, t);
    if (this.texts.size > this.p.keep) this.texts.delete(this.texts.keys().next().value);
    return { show: true, reason: null };
  }
}
