/**
 * Чистая логика виджетов оверлея (без canvas): очередь донатов с анимацией, перенос текста,
 * сглаживание значений. Тестируется в Node.
 */

/**
 * Очередь донатов: на экране не больше maxVisible карточек, остальные ждут.
 * Под нагрузкой очередь не растёт бесконечно и ничего не теряет:
 *  - время показа сокращается пропорционально длине очереди (но не ниже minTtlMs);
 *  - если ожидающих больше aggregateAbove, всё, кроме maxVisible самых крупных, сворачивается
 *    в одну сводную карточку («+N донатов • сумма • крупнейший»).
 * Тексты донатов после модерации (M15, {text: true}) — свои карточки в той же очереди, но не деньги: в pushed,
 * accounted и сводку не входят. Если текстов ждёт больше aggregateAbove, остаются maxVisible самых свежих,
 * остальные не показываются (textsDropped) — текст на экране уже не к месту, когда донатов сотня в минуту.
 * Инварианты: accounted + pendingCount() === pushed; textsShown + pendingTexts() + textsDropped === texts.
 */
export class DonationQueue {
  constructor({ maxVisible = 5, ttlMs = 6000, minTtlMs = 1800, enterMs = 300, leaveMs = 350, aggregateAbove = 15 } = {}) {
    this.maxVisible = maxVisible;
    this.ttlMs = ttlMs;
    this.minTtlMs = Math.min(minTtlMs, ttlMs);
    this.enterMs = enterMs;
    this.leaveMs = leaveMs;
    this.aggregateAbove = Math.max(aggregateAbove, maxVisible + 1);
    this.visible = []; // {donation, shownAt, ttl}
    this.waiting = [];
    this.pushed = 0; // донатов пришло
    this.shown = 0; // карточек показано (сводная — одна карточка)
    this.accounted = 0; // донатов отражено на экране (поштучно или в сводке)
    this.summaries = 0;
    this.texts = 0; // текстов донатов пришло
    this.textsShown = 0;
    this.textsDropped = 0;
  }

  push(donation) {
    this.waiting.push(donation);
    if (donation.text) this.texts++;
    else this.pushed++;
  }

  /** Сколько донатов ещё ждут показа (сводная карточка считается по числу донатов в ней; тексты — не донаты). */
  pendingCount() {
    let n = 0;
    for (const d of this.waiting) if (!d.text) n += d.summary ? d.count : 1;
    return n;
  }

  /** Сколько текстов донатов ждут показа. */
  pendingTexts() {
    let n = 0;
    for (const d of this.waiting) if (d.text) n++;
    return n;
  }

  /** Продвигает время: убирает истёкшие карточки, показывает ожидающие, при перегрузке сворачивает очередь. */
  update(now) {
    for (let i = this.visible.length - 1; i >= 0; i--) {
      const item = this.visible[i];
      if (now - item.shownAt > item.ttl + this.leaveMs) this.visible.splice(i, 1);
    }
    while (this.visible.length < this.maxVisible && this.waiting.length) {
      const donation = this.waiting.shift();
      this.visible.push({ donation, shownAt: now, ttl: this.dwell() });
      this.shown++;
      if (donation.text) this.textsShown++;
      else this.accounted += donation.summary ? donation.count : 1;
    }
    const texts = this.pendingTexts();
    if (this.waiting.length - texts > this.aggregateAbove) this.aggregate();
    if (texts > this.aggregateAbove) this.trimTexts();
  }

  /** Время показа карточки: чем длиннее очередь, тем короче, но не меньше minTtlMs. */
  dwell() {
    return Math.max(this.minTtlMs, this.ttlMs / (1 + this.waiting.length / this.maxVisible));
  }

  /** Оставить maxVisible самых крупных донатов поштучно, остальное свернуть в одну сводку в начале очереди. */
  aggregate() {
    const ranked = this.waiting
      .map((d, i) => ({ d, i }))
      .filter(({ d }) => !d.summary && !d.text)
      .sort((a, b) => b.d.amount - a.d.amount || a.i - b.i)
      .slice(0, this.maxVisible);
    const keep = new Set(ranked.map((r) => r.i));
    const summary = { id: `sum:${this.summaries + 1}`, summary: true, count: 0, totals: {}, topViewer: "", topAmount: 0, topCurrency: "" };
    const kept = [];
    this.waiting.forEach((d, i) => {
      if (d.text || keep.has(i)) kept.push(d); // текст — не деньги: в сводку не сворачивается
      else mergeIntoSummary(summary, d);
    });
    this.summaries++;
    this.waiting = [summary, ...kept];
  }

  /** Перегрузка текстами: остаются maxVisible самых свежих, более старые не показываются (textsDropped). */
  trimTexts() {
    let excess = this.pendingTexts() - this.maxVisible;
    this.waiting = this.waiting.filter((d) => {
      if (!d.text || excess <= 0) return true;
      excess--;
      this.textsDropped++;
      return false;
    });
  }

  /** Состояние анимации карточки: появление (0→1), видимость, исчезновение (1→0). */
  phase(item, now) {
    const age = now - item.shownAt;
    if (age < this.enterMs) return easeOutCubic(age / this.enterMs);
    if (age > item.ttl) return 1 - easeOutCubic(Math.min(1, (age - item.ttl) / this.leaveMs));
    return 1;
  }
}

function mergeIntoSummary(summary, d) {
  if (d.summary) {
    summary.count += d.count;
    for (const [cur, amount] of Object.entries(d.totals)) summary.totals[cur] = (summary.totals[cur] ?? 0) + amount;
    if (d.topAmount > summary.topAmount) {
      summary.topViewer = d.topViewer;
      summary.topAmount = d.topAmount;
      summary.topCurrency = d.topCurrency;
    }
    return;
  }
  summary.count++;
  summary.totals[d.currency] = (summary.totals[d.currency] ?? 0) + d.amount;
  if (d.amount > summary.topAmount) {
    summary.topViewer = d.viewer;
    summary.topAmount = d.amount;
    summary.topCurrency = d.currency;
  }
}

const CURRENCY_SIGNS = { RUB: "₽", USD: "$", EUR: "€", KZT: "₸", UAH: "₴" };

/** «1 500 ₽» — сумма с разделителем разрядов и знаком валюты. */
export function formatMoney(amount, currency) {
  const n = Math.round(amount).toString().replace(/\B(?=(\d{3})+(?!\d))/g, "\u00a0");
  return `${n} ${CURRENCY_SIGNS[currency] ?? currency}`;
}

export const easeOutCubic = (t) => 1 - (1 - t) ** 3;

/**
 * Перенос текста по ширине. measure(text) → ширина в пикселях.
 * Возвращает не больше maxLines строк; последняя обрезается многоточием.
 */
export function wrapText(text, maxWidth, measure, maxLines = 3) {
  const words = String(text).split(/\s+/).filter(Boolean);
  const lines = [];
  let line = "";
  for (const w of words) {
    const candidate = line ? `${line} ${w}` : w;
    if (measure(candidate) <= maxWidth || !line) {
      line = candidate;
    } else {
      lines.push(line);
      line = w;
    }
  }
  if (line) lines.push(line);
  if (lines.length <= maxLines) return lines;
  const kept = lines.slice(0, maxLines);
  let last = kept[maxLines - 1];
  while (last.length > 1 && measure(last + "…") > maxWidth) last = last.slice(0, -1).trimEnd();
  kept[maxLines - 1] = last + "…";
  return kept;
}

/**
 * Обрезать строку многоточием по ширине. measure(text) → ширина в пикселях.
 * Длина ищется бинарным поиском: O(log n) замеров вместо O(n) при посимвольном укорачивании.
 */
export function fitText(text, maxWidth, measure) {
  const s = String(text);
  if (measure(s) <= maxWidth) return s;
  let lo = 0;
  let hi = s.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (measure(s.slice(0, mid) + "…") <= maxWidth) lo = mid;
    else hi = mid - 1;
  }
  return s.slice(0, lo).trimEnd() + "…";
}

/** Экспоненциальное сглаживание с независимостью от частоты кадров. */
export function smooth(current, target, dtMs, halfLifeMs = 120) {
  const k = 1 - Math.pow(0.5, dtMs / halfLifeMs);
  return current + (target - current) * k;
}

/** Фаза Директора по шкале угрозы (для подписи на оверлее). */
export function menacePhase(menace) {
  if (menace < 0.25) return "разведка";
  if (menace < 0.6) return "давление";
  if (menace < 0.85) return "пик ужаса";
  return "пик ужаса!";
}
