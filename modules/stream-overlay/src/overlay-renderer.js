/**
 * Рендерер стрим-оверлея на Canvas 2D (браузерный источник OBS, 1920×1080, прозрачный фон).
 *
 * Производительность:
 *  - всё рисуется в один canvas, DOM не меняется (нет layout/style на кадр);
 *  - текст и статичные панели рендерятся в кешированные слои и перерисовываются только при смене ключа;
 *  - каждый кадр: очистка + drawImage слоёв + динамика (позиции мобов, шкалы, анимации карточек);
 *  - спрайты мобов создаются один раз на тип.
 */
import { DonationQueue, wrapText, smooth, menacePhase, formatMoney } from "./widgets.js";
import { MOB_TYPES } from "./stress-sim.js";

const FONT = "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif";
const MOB_COLORS = ["#6fbf4a", "#d9d9d9", "#4caf50", "#8d5a3b", "#7b3fa0", "#9c27b0", "#0b4f6c", "#f6a821"];
const MOB_LABELS = {
  zombie: "зомби",
  skeleton: "скелет",
  creeper: "крипер",
  spider: "паук",
  enderman: "эндермен",
  witch: "ведьма",
  warden: "Варден",
  blaze: "ифрит",
};
const STRIDE = 8;
const HEADER = 2;

function makeCanvas(w, h) {
  if (typeof OffscreenCanvas !== "undefined") return new OffscreenCanvas(w, h);
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return c;
}

/** Слой, который перерисовывается только при смене ключа. */
class CachedLayer {
  constructor(w, h) {
    this.canvas = makeCanvas(w, h);
    this.ctx = this.canvas.getContext("2d");
    this.key = null;
    this.redraws = 0;
  }

  ensure(key, draw) {
    if (key === this.key) return this.canvas;
    this.key = key;
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    draw(this.ctx, this.canvas.width, this.canvas.height);
    this.redraws++;
    return this.canvas;
  }
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function panel(ctx, x, y, w, h) {
  roundRect(ctx, x, y, w, h, 14);
  ctx.fillStyle = "rgba(12, 14, 20, 0.78)";
  ctx.fill();
  ctx.strokeStyle = "rgba(255, 255, 255, 0.12)";
  ctx.lineWidth = 2;
  ctx.stroke();
}

export class OverlayRenderer {
  /**
   * @param {HTMLCanvasElement|OffscreenCanvas} canvas
   * @param {object} [opts]
   */
  constructor(canvas, { width = 1920, height = 1080, radarRange = 40 } = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d", { alpha: true });
    this.w = width;
    this.h = height;
    this.radarRange = radarRange;
    this.queue = new DonationQueue();
    this.hud = { hp: 20, food: 20, armor: 0, totems: 0, menace: 0, deaths: 0, attempts: 1 };
    this.menaceShown = 0;
    this.card = null;
    this.adaptLog = [];
    this.lastNow = 0;
    this.layers = {
      hud: new CachedLayer(520, 150),
      menaceLabel: new CachedLayer(520, 40),
      card: new CachedLayer(620, 220),
      log: new CachedLayer(560, 210),
      counter: new CachedLayer(360, 90),
      radarBg: new CachedLayer(360, 360),
    };
    this.donationCards = new Map(); // id → canvas
    this.mobSprites = MOB_TYPES.map((_, i) => this.makeMobSprite(MOB_COLORS[i % MOB_COLORS.length]));
    this.botSprite = this.makeMobSprite("#ffffff", true);
  }

  makeMobSprite(color, isBot = false) {
    const c = makeCanvas(24, 24);
    const ctx = c.getContext("2d");
    ctx.beginPath();
    ctx.arc(12, 12, isBot ? 9 : 7, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = isBot ? "#2196f3" : "rgba(0,0,0,0.6)";
    ctx.stroke();
    return c;
  }

  /** Применить события тика (из симуляции или моста). */
  applyEvent(ev) {
    switch (ev.t) {
      case "donation":
        this.queue.push(ev.donation);
        break;
      case "hud":
        this.hud = ev.hud;
        break;
      case "card":
        this.card = ev.card;
        break;
      case "adapt":
        this.adaptLog.push(ev.text);
        if (this.adaptLog.length > 5) this.adaptLog.shift();
        break;
      case "death":
        this.hud = { ...this.hud, deaths: ev.deaths, attempts: ev.attempts };
        break;
      default:
        break;
    }
  }

  /**
   * Нарисовать кадр.
   * @param {Float32Array|null} snapshot интерполированный снапшот сущностей (раскладка telemetry)
   * @param {number} now мс (performance.now)
   */
  render(snapshot, now) {
    const ctx = this.ctx;
    const dt = this.lastNow ? now - this.lastNow : 16.67;
    this.lastNow = now;
    ctx.clearRect(0, 0, this.w, this.h);
    this.drawHud(ctx);
    this.drawMenace(ctx, dt);
    this.drawRadar(ctx, snapshot);
    this.drawDonations(ctx, now, dt);
    this.drawCard(ctx);
    this.drawLog(ctx);
    this.drawCounter(ctx);
  }

  drawHud(ctx) {
    const h = this.hud;
    const layer = this.layers.hud.ensure(`${h.hp}|${h.food}|${h.armor}|${h.totems}`, (c, w, ht) => {
      panel(c, 2, 2, w - 4, ht - 4);
      c.font = `600 22px ${FONT}`;
      c.fillStyle = "#fff";
      c.fillText("Бот", 24, 40);
      const bar = (y, label, value, max, color) => {
        c.font = `500 16px ${FONT}`;
        c.fillStyle = "rgba(255,255,255,0.75)";
        c.fillText(label, 24, y + 14);
        c.fillStyle = "rgba(255,255,255,0.12)";
        c.fillRect(110, y, 300, 16);
        c.fillStyle = color;
        c.fillRect(110, y, Math.round((300 * Math.max(0, value)) / max), 16);
        c.fillStyle = "#fff";
        c.fillText(`${value}/${max}`, 420, y + 14);
      };
      bar(58, "Здоровье", h.hp, 20, "#e53935");
      bar(84, "Голод", h.food, 20, "#c68a3a");
      bar(110, "Броня", h.armor, 20, "#90a4ae");
      c.font = `600 16px ${FONT}`;
      c.fillStyle = "#ffd54f";
      c.fillText(`Тотемы: ${h.totems}`, 360, 40);
    });
    ctx.drawImage(layer, 24, 24);
  }

  drawMenace(ctx, dt) {
    this.menaceShown = smooth(this.menaceShown, this.hud.menace ?? 0, dt);
    const x = 24;
    const y = 184;
    const w = 520;
    roundRect(ctx, x, y, w, 64, 14);
    ctx.fillStyle = "rgba(12, 14, 20, 0.78)";
    ctx.fill();
    ctx.fillStyle = "rgba(255,255,255,0.1)";
    ctx.fillRect(x + 20, y + 40, w - 40, 12);
    const m = this.menaceShown;
    ctx.fillStyle = m < 0.25 ? "#43a047" : m < 0.6 ? "#fb8c00" : "#e53935";
    ctx.fillRect(x + 20, y + 40, (w - 40) * m, 12);
    const phase = menacePhase(this.hud.menace ?? 0);
    const label = this.layers.menaceLabel.ensure(phase, (c) => {
      c.font = `600 18px ${FONT}`;
      c.fillStyle = "#fff";
      c.fillText(`Директор: ${phase}`, 20, 26);
    });
    ctx.drawImage(label, x, y + 2);
  }

  drawRadar(ctx, snapshot) {
    const size = 360;
    const x0 = this.w / 2 - size / 2;
    const y0 = this.h - size - 24;
    const bg = this.layers.radarBg.ensure("bg", (c) => {
      c.beginPath();
      c.arc(size / 2, size / 2, size / 2 - 4, 0, Math.PI * 2);
      c.fillStyle = "rgba(12,14,20,0.7)";
      c.fill();
      c.strokeStyle = "rgba(255,255,255,0.15)";
      c.lineWidth = 2;
      for (const r of [0.33, 0.66, 1]) {
        c.beginPath();
        c.arc(size / 2, size / 2, (size / 2 - 4) * r, 0, Math.PI * 2);
        c.stroke();
      }
    });
    ctx.drawImage(bg, x0, y0);
    if (!snapshot || !snapshot[1]) return;
    const count = snapshot[1];
    // Бот — центр радара.
    let bx = 0;
    let bz = 0;
    for (let i = 0; i < count; i++) {
      const o = HEADER + i * STRIDE;
      if (snapshot[o] === 0) {
        bx = snapshot[o + 2];
        bz = snapshot[o + 4];
        break;
      }
    }
    const scale = (size / 2 - 16) / this.radarRange;
    const cx = x0 + size / 2;
    const cy = y0 + size / 2;
    for (let i = 0; i < count; i++) {
      const o = HEADER + i * STRIDE;
      const id = snapshot[o];
      const type = snapshot[o + 1];
      let dx = (snapshot[o + 2] - bx) * scale;
      let dz = (snapshot[o + 4] - bz) * scale;
      const d = Math.hypot(dx, dz);
      const maxR = size / 2 - 16;
      if (d > maxR) {
        dx = (dx / d) * maxR;
        dz = (dz / d) * maxR;
      }
      if (id === 0) continue; // бот рисуется последним, поверх мобов
      ctx.drawImage(this.mobSprites[(type | 0) % this.mobSprites.length], cx + dx - 12, cy + dz - 12);
      if (snapshot[o + 7] === 1) {
        ctx.strokeStyle = "#ff5252";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(cx + dx, cy + dz, 11, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
    ctx.drawImage(this.botSprite, cx - 12, cy - 12);
  }

  donationCard(d) {
    let c = this.donationCards.get(d.id);
    if (c) return c;
    c = makeCanvas(460, 96);
    const g = c.getContext("2d");
    panel(g, 2, 2, 456, 92);
    if (d.summary) {
      const totals = Object.entries(d.totals)
        .map(([cur, amount]) => formatMoney(amount, cur))
        .join(" + ");
      g.font = `700 20px ${FONT}`;
      g.fillStyle = "#ffd54f";
      g.fillText(`+${d.count} донатов • ${totals}`, 20, 34);
      g.font = `600 17px ${FONT}`;
      g.fillStyle = "#fff";
      g.fillText(`крупнейший: ${d.topViewer} — ${formatMoney(d.topAmount, d.topCurrency)}`, 20, 64);
    } else {
      g.font = `700 20px ${FONT}`;
      g.fillStyle = "#ffd54f";
      g.fillText(`${d.viewer} • ${formatMoney(d.amount, d.currency)}`, 20, 34);
      g.font = `600 18px ${FONT}`;
      g.fillStyle = "#fff";
      g.fillText(d.title, 20, 62);
      if (d.message) {
        g.font = `italic 15px ${FONT}`;
        g.fillStyle = "rgba(255,255,255,0.7)";
        g.fillText(`«${d.message}»`, 20, 84);
      }
    }
    this.donationCards.set(d.id, c);
    // Кеш карточек ограничен: старые удаляются.
    if (this.donationCards.size > 64) this.donationCards.delete(this.donationCards.keys().next().value);
    return c;
  }

  drawDonations(ctx, now, dt) {
    this.queue.update(now);
    const x = this.w - 460 - 24;
    let y = 24;
    for (const item of this.queue.visible) {
      // Позиция карточки плавно догоняет целевую: при уходе верхней остальные съезжают, а не прыгают.
      item.y = item.y === undefined ? y : smooth(item.y, y, dt, 70);
      const p = this.queue.phase(item, now);
      y += 104;
      if (p <= 0.001) continue;
      ctx.globalAlpha = p;
      ctx.drawImage(this.donationCard(item.donation), x + (1 - p) * 140, item.y);
    }
    ctx.globalAlpha = 1;
    const pending = this.queue.pendingCount();
    if (pending) {
      ctx.font = `600 16px ${FONT}`;
      ctx.fillStyle = "rgba(255,255,255,0.8)";
      ctx.fillText(`ещё в очереди: ${pending}`, x + 20, y + 20);
    }
  }

  drawCard(ctx) {
    const card = this.card;
    if (!card) return;
    const key = `${card.entityId}|${card.name}|${card.emotion}|${card.thought}`;
    const layer = this.layers.card.ensure(key, (c, w, h) => {
      panel(c, 2, 2, w - 4, h - 4);
      c.font = `700 24px ${FONT}`;
      c.fillStyle = "#fff";
      c.fillText(`${card.name}`, 22, 40);
      c.font = `600 17px ${FONT}`;
      c.fillStyle = "#ff8a65";
      c.fillText(`${MOB_LABELS[card.type] ?? card.type} • ${card.emotion}`, 22, 68);
      c.font = `500 16px ${FONT}`;
      c.fillStyle = "#a5d6a7";
      c.fillText(`Любит: ${card.loves}`, 22, 96);
      c.fillStyle = "#ef9a9a";
      c.fillText(`Ненавидит: ${card.hates}`, 22, 120);
      c.font = `italic 17px ${FONT}`;
      c.fillStyle = "rgba(255,255,255,0.9)";
      const lines = wrapText(`«${card.thought}»`, w - 44, (t) => c.measureText(t).width, 3);
      lines.forEach((line, i) => c.fillText(line, 22, 152 + i * 22));
    });
    ctx.drawImage(layer, 24, this.h - 220 - 24);
  }

  drawLog(ctx) {
    if (!this.adaptLog.length) return;
    const key = this.adaptLog.join("\n");
    const layer = this.layers.log.ensure(key, (c, w, h) => {
      panel(c, 2, 2, w - 4, h - 4);
      c.font = `700 18px ${FONT}`;
      c.fillStyle = "#fff";
      c.fillText("Контр-адаптации мобов", 20, 32);
      c.font = `500 15px ${FONT}`;
      this.adaptLog.forEach((line, i) => {
        c.fillStyle = i === this.adaptLog.length - 1 ? "#ffd54f" : "rgba(255,255,255,0.75)";
        c.fillText(`• ${line}`, 20, 62 + i * 28);
      });
    });
    ctx.drawImage(layer, this.w - 560 - 24, this.h - 210 - 24 - 100);
  }

  drawCounter(ctx) {
    const h = this.hud;
    const layer = this.layers.counter.ensure(`${h.deaths}|${h.attempts}`, (c, w, ht) => {
      panel(c, 2, 2, w - 4, ht - 4);
      c.font = `700 26px ${FONT}`;
      c.fillStyle = "#fff";
      c.fillText(`Смерти: ${h.deaths}`, 22, 40);
      c.font = `600 18px ${FONT}`;
      c.fillStyle = "rgba(255,255,255,0.75)";
      c.fillText(`Попытка №${h.attempts}`, 22, 70);
    });
    ctx.drawImage(layer, this.w - 360 - 24, this.h - 90 - 24);
  }
}
