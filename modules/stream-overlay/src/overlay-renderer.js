/**
 * Рендерер стрим-оверлея на Canvas 2D (браузерный источник OBS, 1920×1080, прозрачный фон).
 *
 * Производительность:
 *  - всё рисуется в один canvas, DOM не меняется (нет layout/style на кадр);
 *  - текст и статичные панели рендерятся в кешированные слои и перерисовываются только при смене ключа;
 *  - каждый кадр: очистка + drawImage слоёв + динамика (позиции мобов, шкалы, обратные отсчёты, анимации карточек);
 *  - спрайты мобов создаются один раз на вид.
 *
 * Панели: бот (HUD), шкала угрозы Директора, риск и Варден, доска хаоса (заказы, копилки, последние срабатывания),
 * голосование, насмешка, донаты, карточка личности, контр-адаптации, радар, счётчик смертей.
 * Панели хаоса появляются, только когда источник шлёт их события (песочница или живой мост).
 */
import { DonationQueue, wrapText, fitText, smooth, menacePhase, formatMoney } from "./widgets.js";
import { ChaosBoard, VoteBoard } from "./boards.js";
import { MOB_TYPES } from "./stress-sim.js";

const FONT = "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif";
/** Подпись и цвет вида на радаре и карточке. */
const KIND_STYLE = Object.freeze({
  zombie: { label: "зомби", color: "#6fbf4a" },
  husk: { label: "кадавр", color: "#c2a35a" },
  drowned: { label: "утопленник", color: "#3fa7a0" },
  skeleton: { label: "скелет", color: "#d9d9d9" },
  creeper: { label: "крипер", color: "#4caf50" },
  spider: { label: "паук", color: "#8d5a3b" },
  enderman: { label: "эндермен", color: "#7b3fa0" },
  witch: { label: "ведьма", color: "#9c27b0" },
  vindicator: { label: "поборник", color: "#78909c" },
  pillager: { label: "разбойник", color: "#a1887f" },
  warden: { label: "Варден", color: "#0b4f6c" },
  blaze: { label: "ифрит", color: "#f6a821" },
});
const DANGER_COLORS = ["#90a4ae", "#ffd54f", "#ff9800", "#ff5252"];
/** Все начертания оверлея: прогреваются при загрузке, иначе первый текст новым шрифтом стоит кадру 3–6 мс. */
const FONT_SPECS = Object.freeze([
  "500 14px", "500 15px", "500 16px", "600 15px", "600 16px", "600 17px", "600 18px", "600 22px",
  "700 16px", "700 18px", "700 19px", "700 20px", "700 24px", "700 26px", "italic 13px", "italic 15px", "italic 17px",
]);
const WARM_TEXT = "АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯабвгдеёжзийклмнопрстуфхцчшщъыьэюя ABCXYZabcxyz 0123456789 ₽$€₸₴ «»…—•→✔!%:/+";
const WARDEN_ACTIVITY = Object.freeze({ idle: "бродит", investigate: "идёт на звук", sniff: "нюхает", fight: "охотится", roar: "ревёт", emerge: "выходит из-под земли", dig: "закапывается" });
const STRIDE = 8;
const HEADER = 2;
const FLAG_NEAR = 1;
const FLAG_CHAOS = 2;
const FLAG_NEMESIS = 4;
const FLAG_HUNTING = 8;
const FLAG_DIRECTOR = 16; // моб живого Директора (SHOW MODE)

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

/** Обрезать строку многоточием по ширине текущего шрифта контекста. */
const fit = (ctx, text, maxWidth) => fitText(text, maxWidth, (t) => ctx.measureText(t).width);

/** Значок «ИИ» (пометка площадки), правый край — right, верх — y. Возвращает левый край значка. */
function aiPill(ctx, right, y) {
  ctx.font = `700 14px ${FONT}`;
  const pw = Math.ceil(ctx.measureText("ИИ").width) + 20;
  const px = right - pw;
  roundRect(ctx, px, y, pw, 24, 12);
  ctx.fillStyle = "rgba(124, 77, 255, 0.3)";
  ctx.fill();
  ctx.fillStyle = "#b39ddb";
  ctx.fillText("ИИ", px + 10, y + 17);
  return px;
}

export class OverlayRenderer {
  /**
   * @param {HTMLCanvasElement|OffscreenCanvas} canvas
   * @param {object} [opts]
   * @param {string[]} [opts.kinds] вид сущности по типу снапшота (индекс → вид)
   * @param {number} [opts.speed] во сколько раз время источника быстрее реального (обратные отсчёты)
   */
  constructor(canvas, { width = 1920, height = 1080, radarRange = 40, kinds = MOB_TYPES, speed = 1 } = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d", { alpha: true });
    this.w = width;
    this.h = height;
    this.radarRange = radarRange;
    this.speed = speed;
    this.queue = new DonationQueue();
    this.board = new ChaosBoard();
    this.votes = new VoteBoard();
    this.hud = { hp: 20, food: 20, armor: 0, totems: 0, menace: 0, deaths: 0, attempts: 1 };
    this.menaceShown = 0;
    this.riskShown = 0;
    this.card = null;
    this.adaptLog = [];
    this.threat = null;
    this.taunt = null;
    this.tauntSeq = 0;
    this.scene = null;
    this.serverMode = null; // "clean" | "show" | null (нет живого моста): плашка CLEAN RUN / SHOW MODE
    this.labels = { ai: false }; // пометки площадки из welcome (Kick: «ИИ» — реплики мобов пишет нейросеть)
    this.lastNow = 0;
    this.counts = { taunts: 0, cards: 0, threats: 0, scenes: 0, texts: 0 };
    this.layers = {
      hud: new CachedLayer(520, 150),
      menaceLabel: new CachedLayer(520, 40),
      threat: new CachedLayer(520, 92),
      board: new CachedLayer(520, 430),
      vote: new CachedLayer(560, 200),
      taunt: new CachedLayer(820, 64),
      card: new CachedLayer(620, 220),
      log: new CachedLayer(560, 210),
      counter: new CachedLayer(360, 90),
      radarBg: new CachedLayer(360, 360),
    };
    this.boardBars = []; // [{y, row}] строки с обратным отсчётом на слое доски
    this.donationCards = new Map(); // id → canvas
    this.setKinds(kinds);
    this.botSprite = this.makeMobSprite("#ffffff", true);
    this.warmFonts();
  }

  /** Прогрев шрифтов: подбор начертаний и растр глифов — при загрузке, а не посреди стрима. */
  warmFonts() {
    const t0 = typeof performance !== "undefined" ? performance.now() : 0;
    const c = makeCanvas(64, 32);
    const g = c.getContext("2d");
    for (const spec of FONT_SPECS) {
      g.font = `${spec} ${FONT}`;
      g.fillText(WARM_TEXT, 0, 24);
      g.measureText(WARM_TEXT);
    }
    this.warmMs = typeof performance !== "undefined" ? performance.now() - t0 : 0;
  }

  /** Виды сущностей источника (индекс типа в снапшоте → вид): стресс-симуляция или песочница. */
  setKinds(kinds) {
    this.kinds = kinds;
    this.mobSprites = kinds.map((k) => this.makeMobSprite(KIND_STYLE[k]?.color ?? "#bdbdbd", false, k === "warden"));
  }

  makeMobSprite(color, isBot = false, big = false) {
    const c = makeCanvas(32, 32);
    const ctx = c.getContext("2d");
    ctx.beginPath();
    ctx.arc(16, 16, isBot ? 9 : big ? 12 : 7, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = isBot ? "#2196f3" : big ? "#4dd0e1" : "rgba(0,0,0,0.6)";
    ctx.stroke();
    return c;
  }

  /**
   * Применить событие источника (симуляция, песочница или мост).
   * @param {object} ev
   * @param {number} [now] мс кадра (обратные отсчёты и анимации)
   */
  applyEvent(ev, now = this.lastNow) {
    switch (ev.t) {
      case "donation":
        this.queue.push(ev.donation);
        break;
      case "donation_text":
        // текст доната вышел после модерации: своя карточка в той же очереди (не деньги — в сверку не входит)
        this.queue.push({ ...ev.text, text: true });
        this.counts.texts++;
        break;
      case "labels":
        this.labels = { ai: ev.labels?.ai === true };
        break;
      case "hud":
        this.hud = ev.hud;
        break;
      case "card":
        this.card = ev.card;
        this.counts.cards++;
        break;
      case "adapt":
        this.adaptLog.push(ev.text);
        if (this.adaptLog.length > 5) this.adaptLog.shift();
        break;
      case "death":
        this.hud = { ...this.hud, deaths: ev.deaths, attempts: ev.attempts };
        break;
      case "chaos":
        this.board.apply(ev.order, now, this.speed);
        break;
      case "pool":
        this.board.applyPool(ev.pool);
        break;
      case "pools":
        this.board.syncPools(ev.pools);
        break;
      case "vote":
        this.votes.apply(ev.vote, now, this.speed);
        break;
      case "taunt":
        this.taunt = { ...ev.taunt, id: ++this.tauntSeq, at: now };
        this.counts.taunts++;
        break;
      case "threat":
        this.threat = ev.threat;
        this.counts.threats++;
        break;
      case "scene":
        this.scene = { scene: ev.scene, deep: ev.deep };
        this.counts.scenes++;
        break;
      case "mode":
        this.serverMode = ev.mode === "show" || ev.mode === "clean" ? ev.mode : null;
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
    this.drawThreat(ctx, dt);
    this.drawBoard(ctx, now);
    this.drawVote(ctx, now);
    this.drawRadar(ctx, snapshot, now);
    this.drawTaunt(ctx, now);
    this.drawDonations(ctx, now, dt);
    this.drawCard(ctx);
    this.drawLog(ctx);
    this.drawCounter(ctx);
  }

  drawHud(ctx) {
    const h = this.hud;
    const layer = this.layers.hud.ensure(`${h.hp}|${h.food}|${h.armor}|${h.totems}|${h.items}`, (c, w, ht) => {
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
      if (h.items != null) {
        c.font = `500 16px ${FONT}`;
        c.fillStyle = "rgba(255,255,255,0.85)";
        c.fillText(fit(c, h.items, w - 48), 24, 124);
      } else bar(110, "Броня", h.armor, 20, "#90a4ae");
      if (h.totems != null) {
        c.font = `600 16px ${FONT}`;
        c.fillStyle = "#ffd54f";
        c.fillText(`Тотемы: ${h.totems}`, 360, 40);
      }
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
    const phase = this.hud.phase ?? menacePhase(this.hud.menace ?? 0);
    const label = this.layers.menaceLabel.ensure(phase, (c) => {
      c.font = `600 18px ${FONT}`;
      c.fillStyle = "#fff";
      c.fillText(`Директор: ${phase}`, 20, 26);
    });
    ctx.drawImage(label, x, y + 2);
  }

  /** Риск смерти бота (Hardcore Governor) и Варден: подписи в слое, полоса риска — плавно каждый кадр. */
  drawThreat(ctx, dt) {
    const th = this.threat;
    if (!th) return;
    const x = 24;
    const y = 258;
    this.riskShown = smooth(this.riskShown, th.risk, dt, 90);
    const wd = th.warden;
    const pct = Math.round(th.risk * 20) * 5; // подпись с шагом 5%: слой не перерисовывается на каждый тик
    const key = wd ? `${pct}|${wd.activity}|${wd.anger}|${wd.dist}|${wd.hunting}` : `${pct}`;
    const layer = this.layers.threat.ensure(key, (c, w, h) => {
      panel(c, 2, 2, w - 4, h - 4);
      c.font = `600 17px ${FONT}`;
      c.fillStyle = "#fff";
      c.fillText(`Риск смерти (Governor): ${pct}%`, 20, 28);
      c.font = `500 16px ${FONT}`;
      if (wd) {
        c.fillStyle = wd.hunting ? "#ff8a80" : "#80deea";
        const act = WARDEN_ACTIVITY[wd.activity] ?? wd.activity;
        c.fillText(fit(c, `Варден: ${act} • злость ${wd.anger} • ${wd.dist} бл.`, w - 40), 20, 76);
      } else {
        c.fillStyle = "rgba(255,255,255,0.55)";
        c.fillText("Вардена нет", 20, 76);
      }
    });
    ctx.drawImage(layer, x, y);
    const r = this.riskShown;
    ctx.fillStyle = "rgba(255,255,255,0.1)";
    ctx.fillRect(x + 20, y + 40, 480, 10);
    ctx.fillStyle = r < 0.3 ? "#43a047" : r < 0.65 ? "#fb8c00" : "#e53935";
    ctx.fillRect(x + 20, y + 40, 480 * Math.min(1, Math.max(0, r)), 10);
  }

  /** Доска хаоса: заказы по срочности, копилки, последние срабатывания. Обратный отсчёт — поверх слоя. */
  drawBoard(ctx, now) {
    const b = this.board;
    b.update(now);
    if (!b.active.size && !b.pools.size && !b.recent.length) return;
    const x = 24;
    const y = 360;
    const layer = this.layers.board.ensure(b.version, (c, w, h) => {
      // раскладка в высоту слоя: копилки и последнее срабатывание важнее хвоста очереди
      const ROW = 46;
      const POOL = 36;
      const DONE = 54;
      const budget = h - 14;
      const pools = [...b.pools.values()].slice(0, 2);
      let recent = b.recent.slice(0, 1);
      let { rows, hidden } = b.rows();
      const used = () => 44 + rows.length * ROW + (hidden ? 22 : 0) + pools.length * POOL + recent.length * DONE;
      while (rows.length && used() > budget) {
        rows = rows.slice(0, -1);
        hidden++;
      }
      if (used() > budget) recent = [];
      if (b.recent.length > 1 && used() + DONE <= budget) recent = b.recent.slice(0, 2);
      panel(c, 2, 2, w - 4, Math.min(used() + 10, h - 4));
      c.font = `700 18px ${FONT}`;
      c.fillStyle = "#fff";
      c.fillText("Хаос зрителей", 20, 30);
      c.font = `500 15px ${FONT}`;
      c.fillStyle = "rgba(255,255,255,0.6)";
      c.fillText(`в работе ${b.active.size}`, w - 120, 30);
      let yy = 44;
      this.boardBars.length = 0;
      for (const row of rows) {
        c.fillStyle = DANGER_COLORS[row.danger] ?? "#fff";
        c.beginPath();
        c.arc(26, yy + 13, 5, 0, Math.PI * 2);
        c.fill();
        c.font = `600 16px ${FONT}`;
        c.fillStyle = "#fff";
        const who = row.donors > 1 ? `${row.donor} +${row.donors - 1}` : row.donor;
        c.fillText(fit(c, `${row.title} — ${who}`, 300), 40, yy + 18);
        c.font = `500 14px ${FONT}`;
        c.fillStyle = row.status === "hold" ? "#ffab40" : "rgba(255,255,255,0.7)";
        const st = row.status === "downgraded" && row.from ? `${row.from} → ${row.title}` : ChaosBoard.statusText(row);
        c.textAlign = "right";
        c.fillText(fit(c, st, 170), w - 20, yy + 18);
        c.textAlign = "left";
        if (row.status === "telegraph" && row.text) {
          c.font = `italic 13px ${FONT}`;
          c.fillStyle = "rgba(255,255,255,0.65)";
          c.fillText(fit(c, row.text, w - 60), 40, yy + 38);
        }
        if (row.status === "telegraph") this.boardBars.push({ y: yy + 42, row });
        yy += 46;
      }
      if (hidden) {
        c.font = `500 14px ${FONT}`;
        c.fillStyle = "rgba(255,255,255,0.6)";
        c.fillText(`и ещё ${hidden} в очереди`, 40, yy + 12);
        yy += 22;
      }
      for (const p of pools) {
        c.font = `500 15px ${FONT}`;
        c.fillStyle = "#b39ddb";
        c.fillText(fit(c, `Копилка «${p.title}»: ${formatMoney(p.value, "RUB")} из ${formatMoney(p.price, "RUB")}`, w - 60), 40, yy + 16);
        c.fillStyle = "rgba(255,255,255,0.1)";
        c.fillRect(40, yy + 24, w - 80, 6);
        c.fillStyle = "#b39ddb";
        c.fillRect(40, yy + 24, (w - 80) * Math.min(1, p.price ? p.value / p.price : 0), 6);
        yy += 36;
      }
      for (const r of recent) {
        c.font = `600 15px ${FONT}`;
        c.fillStyle = DANGER_COLORS[r.danger] ?? "#fff";
        c.fillText(fit(c, `✔ ${r.title}: ${r.text}`, w - 60), 40, yy + 18);
        if (r.counterplay) {
          c.font = `italic 13px ${FONT}`;
          c.fillStyle = "rgba(255,255,255,0.65)";
          c.fillText(fit(c, `как выжить: ${r.counterplay}`, w - 60), 40, yy + 38);
        }
        yy += 54;
      }
    });
    ctx.drawImage(layer, x, y);
    for (const { y: by, row } of this.boardBars) {
      const left = row.telegraphMs > 0 ? Math.max(0, Math.min(1, (row.fireAt - now) / row.telegraphMs)) : 0;
      ctx.fillStyle = "rgba(255,255,255,0.1)";
      ctx.fillRect(x + 40, y + by, 440, 4);
      ctx.fillStyle = DANGER_COLORS[row.danger] ?? "#fff";
      ctx.fillRect(x + 40, y + by, 440 * left, 4);
    }
  }

  /** Голосование «выбери пытку»: варианты с весом голосов, обратный отсчёт; победитель держится несколько секунд. */
  drawVote(ctx, now) {
    const v = this.votes;
    v.update(now);
    const cur = v.cur;
    if (!cur) return;
    const x = this.w / 2 - 280;
    const y = 24;
    const layer = this.layers.vote.ensure(v.version, (c, w) => {
      const total = cur.tally.reduce((a, b) => a + b, 0);
      const h = 52 + cur.options.length * 40 + 16;
      panel(c, 2, 2, w - 4, h);
      c.font = `700 19px ${FONT}`;
      c.fillStyle = "#fff";
      c.fillText(cur.winner != null ? "Голосование: выбрано" : "Выбери пытку: !1 / !2 / !3", 20, 32);
      c.font = `500 14px ${FONT}`;
      c.fillStyle = "rgba(255,255,255,0.6)";
      c.textAlign = "right";
      c.fillText(`голосов ${cur.voters}`, w - 20, 32);
      c.textAlign = "left";
      cur.options.forEach((o, i) => {
        const yy = 52 + i * 40;
        const share = total > 0 ? cur.tally[i] / total : 0;
        const win = cur.winner === o.n;
        c.fillStyle = "rgba(255,255,255,0.08)";
        c.fillRect(20, yy, w - 40, 30);
        c.fillStyle = win ? "rgba(255,213,79,0.55)" : "rgba(124,77,255,0.45)";
        c.fillRect(20, yy, (w - 40) * share, 30);
        c.font = `${win ? 700 : 600} 16px ${FONT}`;
        c.fillStyle = "#fff";
        c.fillText(`!${o.n}  ${o.title}`, 30, yy + 21);
        c.textAlign = "right";
        c.fillText(`${Math.round(share * 100)}%`, w - 30, yy + 21);
        c.textAlign = "left";
      });
    });
    ctx.drawImage(layer, x, y);
    if (cur.winner == null) {
      const left = v.left(now);
      ctx.fillStyle = "rgba(255,255,255,0.1)";
      ctx.fillRect(x + 20, y + 40, 520, 4);
      ctx.fillStyle = "#7c4dff";
      ctx.fillRect(x + 20, y + 40, 520 * left, 4);
    }
  }

  /** Насмешка зрителя голосом моба: 6 с с плавным исчезновением. */
  drawTaunt(ctx, now) {
    const tn = this.taunt;
    if (!tn) return;
    const age = now - tn.at;
    if (age > 6000) {
      this.taunt = null;
      return;
    }
    const layer = this.layers.taunt.ensure(tn.id, (c, w, h) => {
      panel(c, 2, 2, w - 4, h - 4);
      c.font = `600 18px ${FONT}`;
      c.fillStyle = "#ffd54f";
      const who = tn.name ? `${tn.name} (от ${tn.donor})` : `${tn.donor} в чат`;
      const text = tn.text ? `«${tn.text}»` : "…";
      c.fillText(fit(c, `${who}: ${text}`, w - 40), 20, 39);
    });
    ctx.globalAlpha = age < 5000 ? 1 : 1 - (age - 5000) / 1000;
    ctx.drawImage(layer, this.w / 2 - 410, this.h - 360 - 24 - 80);
    ctx.globalAlpha = 1;
  }

  drawRadar(ctx, snapshot, now) {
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
    const pulse = 0.5 + 0.5 * Math.sin(now / 160);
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
      const sprite = this.mobSprites[(type | 0) % this.mobSprites.length];
      ctx.drawImage(sprite, cx + dx - 16, cy + dz - 16);
      const flags = snapshot[o + 7] | 0;
      if (flags & FLAG_CHAOS) this.ring(ctx, cx + dx, cy + dz, 11, "#ffd54f");
      else if (flags & FLAG_NEMESIS) this.ring(ctx, cx + dx, cy + dz, 11, "#ce93d8");
      else if (flags & FLAG_DIRECTOR) this.ring(ctx, cx + dx, cy + dz, 10, "#4fc3f7");
      if (flags & FLAG_HUNTING) this.ring(ctx, cx + dx, cy + dz, 15 + 3 * pulse, "#ff1744");
      if (flags & FLAG_NEAR) this.ring(ctx, cx + dx, cy + dz, 13, "#ff5252");
    }
    ctx.drawImage(this.botSprite, cx - 16, cy - 16);
  }

  ring(ctx, x, y, r, color) {
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.stroke();
  }

  donationCard(d) {
    let c = this.donationCards.get(d.id);
    if (c) return c;
    // Кеш карточек ограничен: самая старая карточка (давно ушла с экрана — на экране не больше 5 последних)
    // отдаёт свой canvas новой. Новых canvas под поток донатов не создаётся — нечего собирать сборщику мусора.
    if (this.donationCards.size >= 64) {
      const [oldId, old] = this.donationCards.entries().next().value;
      this.donationCards.delete(oldId);
      c = old;
      c.getContext("2d").clearRect(0, 0, c.width, c.height);
    } else c = makeCanvas(460, 96);
    const g = c.getContext("2d");
    panel(g, 2, 2, 456, 92);
    if (d.text) {
      // текст доната после модерации: кто и сколько, сам текст — до трёх строк, лишнее — многоточием
      g.font = `700 17px ${FONT}`;
      g.fillStyle = "#ffd54f";
      const money = d.amount != null ? ` • ${formatMoney(d.amount, d.currency)}` : "";
      g.fillText(fit(g, `${d.viewer}${money} пишет:`, 420), 20, 26);
      g.font = `italic 15px ${FONT}`;
      g.fillStyle = "#fff";
      const lines = wrapText(d.message, 420, (t) => g.measureText(t).width, 3);
      lines.forEach((line, i) => g.fillText(fit(g, line, 420), 20, 48 + i * 19));
    } else if (d.summary) {
      const totals = Object.entries(d.totals)
        .map(([cur, amount]) => formatMoney(amount, cur))
        .join(" + ");
      g.font = `700 20px ${FONT}`;
      g.fillStyle = "#ffd54f";
      g.fillText(fit(g, `+${d.count} донатов • ${totals}`, 420), 20, 34);
      g.font = `600 17px ${FONT}`;
      g.fillStyle = "#fff";
      g.fillText(fit(g, `крупнейший: ${d.topViewer} — ${formatMoney(d.topAmount, d.topCurrency)}`, 420), 20, 64);
    } else {
      g.font = `700 20px ${FONT}`;
      g.fillStyle = "#ffd54f";
      g.fillText(fit(g, `${d.viewer} • ${formatMoney(d.amount, d.currency)}`, 420), 20, 34);
      g.font = `600 18px ${FONT}`;
      g.fillStyle = "#fff";
      g.fillText(fit(g, d.title ?? "", 420), 20, 62);
      if (d.message) {
        g.font = `italic 15px ${FONT}`;
        g.fillStyle = "rgba(255,255,255,0.7)";
        g.fillText(fit(g, `«${d.message}»`, 420), 20, 84);
      } else if (d.pending) {
        // текст ещё на проверке (задержка для озвучки, модератор): придёт отдельной карточкой, если выйдет
        g.font = `italic 14px ${FONT}`;
        g.fillStyle = "rgba(255,255,255,0.45)";
        g.fillText("сообщение — после проверки", 20, 84);
      }
    }
    this.donationCards.set(d.id, c);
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
    const ai = this.labels.ai;
    const key = `${card.entityId}|${card.name}|${card.emotion}|${card.thought}|${card.badge}|${ai}`;
    const layer = this.layers.card.ensure(key, (c, w, h) => {
      panel(c, 2, 2, w - 4, h - 4);
      let room = w - 44;
      // мысль моба пишет нейросеть: на площадках, где это надо помечать (Kick), — значок «ИИ» на карточке
      if (ai) room = aiPill(c, w - 14, 16) - 30;
      c.font = `700 24px ${FONT}`;
      c.fillStyle = "#fff";
      c.fillText(fit(c, card.name, room), 22, 40);
      c.font = `600 17px ${FONT}`;
      c.fillStyle = "#ff8a65";
      const kind = KIND_STYLE[card.type]?.label ?? card.type;
      c.fillText(fit(c, card.badge ? `${kind} • ${card.badge} • ${card.emotion}` : `${kind} • ${card.emotion}`, w - 44), 22, 68);
      c.font = `500 16px ${FONT}`;
      c.fillStyle = "#a5d6a7";
      c.fillText(fit(c, `Любит: ${card.loves}`, w - 44), 22, 96);
      c.fillStyle = "#ef9a9a";
      c.fillText(fit(c, `Ненавидит: ${card.hates}`, w - 44), 22, 120);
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
        c.fillText(fit(c, `• ${line}`, w - 40), 20, 62 + i * 28);
      });
    });
    ctx.drawImage(layer, this.w - 560 - 24, this.h - 210 - 24 - 100);
  }

  drawCounter(ctx) {
    const h = this.hud;
    const sc = this.scene;
    const mode = this.serverMode;
    const ai = this.labels.ai;
    const layer = this.layers.counter.ensure(`${h.deaths}|${h.attempts}|${sc?.scene}|${sc?.deep}|${mode}|${ai}`, (c, w, ht) => {
      panel(c, 2, 2, w - 4, ht - 4);
      let room = w - 44;
      let right = w - 14;
      if (ai) {
        right = aiPill(c, right, 14) - 8;
        room = right - 30;
      }
      if (mode) {
        // режим сервера: честный забег или шоу — зритель видит, вмешиваются ли в игру
        const label = mode === "show" ? "SHOW MODE" : "CLEAN RUN";
        c.font = `700 14px ${FONT}`;
        const pw = Math.ceil(c.measureText(label).width) + 20;
        const px = right - pw;
        roundRect(c, px, 14, pw, 24, 12);
        c.fillStyle = mode === "show" ? "rgba(242, 165, 58, 0.25)" : "rgba(62, 207, 142, 0.22)";
        c.fill();
        c.fillStyle = mode === "show" ? "#ffc46e" : "#3ecf8e";
        c.fillText(label, px + 10, 31);
        room = px - 30;
      }
      c.font = `700 26px ${FONT}`;
      c.fillStyle = "#fff";
      c.fillText(fit(c, `Смерти: ${h.deaths}`, room), 22, 40);
      c.font = `600 18px ${FONT}`;
      c.fillStyle = "rgba(255,255,255,0.75)";
      const scene = sc ? ` • сцена ${sc.scene}${sc.deep ? " • тьма" : ""}` : "";
      c.fillText(fit(c, `Попытка №${h.attempts}${scene}`, w - 44), 22, 70);
    });
    ctx.drawImage(layer, this.w - 360 - 24, this.h - 90 - 24);
  }
}
