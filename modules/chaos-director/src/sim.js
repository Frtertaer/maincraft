/**
 * Оффлайн-симулятор потока зрителей: чат, донаты DonationAlerts, битсы и подписки Twitch, суперчаты YouTube.
 * Детерминирован от сида: один сид — один и тот же поток событий.
 *
 * Модель:
 * - события — пуассоновские потоки; рейды (каждые raidEveryMin минут, raidSec секунд) умножают интенсивность
 *   донатов и чата на raidMul;
 * - активность зрителей неравномерна: вес зрителя ~ 1 / ранг (закон Ципфа), есть постоянные донатеры;
 * - сумма доната — логнормальная (медиана 150 ₽, σ = 0.9), округлённая до «круглых» сумм;
 * - доля донатов с командой (commandShare): «!немезида агрессия», «!угроза», «!приманка», «!проклятие»,
 *   «!мутация берсерк», «!голосование»; остальные — просто текст;
 * - во время голосования (voting = число вариантов) часть чата голосует: «!1», «!2»…;
 * - повтор доставки (dupShare): событие с тем же id приходит ещё раз, как при переподключении — шина должна
 *   отсеять дубль.
 */
import { Rng } from "../../core/src/rng.js";
import { normalize, TWITCH_SUB_USD } from "./events.js";

const NAME_A = ["Тёмный", "Злой", "Хитрый", "Добрый", "Ночной", "Лавовый", "Ледяной", "Пиксельный", "Голодный", "Сонный", "Mega", "Dark", "Pro", "Lil", "Big"];
const NAME_B = ["Крипер", "Стив", "Варден", "Паук", "Кот", "Дракон", "Шахтёр", "Енот", "Зомби", "Скелет", "Gamer", "Wolf", "Fox", "Bob", "Miner"];

export const SIM_COMMANDS = Object.freeze([
  ["!немезида агрессия", 3],
  ["!немезида хитрость", 2],
  ["!немезида садизм", 1],
  ["!угроза", 4],
  ["!приманка", 2],
  ["!проклятие", 2],
  ["!мутация берсерк", 1],
  ["!мутация сталкер", 1],
  ["!мутация охотник", 1],
  ["!голосование", 1],
]);

const FLAVOR = ["держись, бот!", "вот тебе сюрприз", "привет из чата", "гоу хардкор", "за Стива!", "мобы, вперёд", "ну давай, давай", "это за вчерашнее", ""];
const CHAT = ["ахах", "бот красавчик", "сейчас умрёт", "лол", "GG", "давай давай", "кто-нибудь видел варден?", "F", "это сыр!", "мобы тупые", "мобы умнеют"];
const ROUND = [20, 30, 50, 69, 77, 100, 150, 200, 250, 300, 350, 500, 666, 777, 1000, 1500, 2000, 3000, 5000, 10000];

/** Пуассон с малым λ (метод Кнута). */
function poisson(rng, lambda) {
  if (lambda <= 0) return 0;
  const L = Math.exp(-lambda);
  let k = 0;
  let p = 1;
  do {
    k++;
    p *= rng.float();
  } while (p > L);
  return k - 1;
}

export class StreamSimulator {
  /**
   * @param {object} [o]
   * @param {string|number} [o.seed]
   * @param {number} [o.startTs] время начала, мс Unix
   * @param {number} [o.viewers] зрителей в чате
   * @param {number} [o.chatPerSec] сообщений чата в секунду вне рейда
   * @param {number} [o.donationsPerMin] платных событий в минуту вне рейда
   * @param {number} [o.raidEveryMin]
   * @param {number} [o.raidSec]
   * @param {number} [o.raidMul]
   * @param {number} [o.commandShare] доля донатов с командой
   * @param {number} [o.dupShare] доля повторных доставок
   * @param {object} [o.sourceShare] доли источников платных событий
   */
  constructor({
    seed = 1,
    startTs = Date.UTC(2026, 11, 7, 18, 0, 0),
    viewers = 400,
    chatPerSec = 2,
    donationsPerMin = 3,
    raidEveryMin = 20,
    raidSec = 45,
    raidMul = 8,
    commandShare = 0.6,
    dupShare = 0.02,
    sourceShare = { donationalerts: 0.6, twitch: 0.25, youtube: 0.15 },
  } = {}) {
    this.rng = new Rng(`stream:${seed}`);
    Object.assign(this, { startTs, chatPerSec, donationsPerMin, raidEveryMin, raidSec, raidMul, commandShare, dupShare, sourceShare });
    this.t = 0; // мс от начала
    this.n = 0;
    this.voting = 0;
    this.users = Array.from({ length: viewers }, (_, i) => `${this.rng.pick(NAME_A)}${this.rng.pick(NAME_B)}${i % 7 === 0 ? this.rng.int(1, 99) : ""}`);
    // вес зрителя ~ 1 / ранг
    this.userWeights = this.users.map((_, i) => 1 / (i + 1));
    this.recentPaid = [];
    this.stats = { chat: 0, paid: 0, dup: 0, commands: 0, votes: 0, value: 0 };
  }

  raidAt(tMs) {
    const period = this.raidEveryMin * 60000;
    return this.raidEveryMin > 0 && tMs >= period && tMs % period < this.raidSec * 1000;
  }

  user() {
    return this.users[this.rng.weighted(this.userWeights)];
  }

  amountRub() {
    const v = 150 * Math.exp(this.rng.gaussian(0, 0.9));
    let best = ROUND[0];
    for (const r of ROUND) if (Math.abs(r - v) < Math.abs(best - v)) best = r;
    return best;
  }

  message() {
    if (this.rng.chance(this.commandShare)) {
      this.stats.commands++;
      return SIM_COMMANDS[this.rng.weighted(SIM_COMMANDS.map((c) => c[1]))][0];
    }
    return this.rng.pick(FLAVOR);
  }

  paid(ts) {
    const r = this.rng.float();
    const s = this.sourceShare;
    const id = `${++this.n}`;
    const user = this.user();
    let e;
    if (r < s.donationalerts) {
      const cur = this.rng.weighted([85, 10, 5]);
      const rub = this.amountRub();
      const amount = cur === 0 ? rub : cur === 1 ? +(rub / 90).toFixed(2) : +(rub / 98).toFixed(2);
      e = { id: `da${id}`, source: "donationalerts", type: "donation", user, amount: Math.max(cur === 0 ? 10 : 1, amount), currency: ["RUB", "USD", "EUR"][cur], message: this.message(), ts };
    } else if (r < s.donationalerts + s.twitch) {
      if (this.rng.chance(0.7)) {
        const bits = Math.max(100, Math.round(this.amountRub() / 0.9 / 100) * 100);
        e = { id: `tw${id}`, source: "twitch", type: "cheer", user, amount: bits, currency: "BITS", message: this.message(), ts };
      } else {
        const tier = this.rng.weighted([85, 10, 5]);
        e = { id: `tw${id}`, source: "twitch", type: "sub", user, amount: TWITCH_SUB_USD[[1000, 2000, 3000][tier]], currency: "USD", message: "", ts };
      }
    } else {
      const usd = Math.max(1, Math.round(this.amountRub() / 90));
      e = { id: `yt${id}`, source: "youtube", type: "superchat", user, amount: usd, currency: "USD", message: this.message(), ts };
    }
    const ev = normalize(e);
    this.stats.paid++;
    this.stats.value += ev.value;
    this.recentPaid.push(ev);
    if (this.recentPaid.length > 50) this.recentPaid.shift();
    return ev;
  }

  chat(ts) {
    let message = this.rng.pick(CHAT);
    if (this.voting > 0 && this.rng.chance(0.5)) {
      message = `!${this.rng.int(1, this.voting)}`;
      this.stats.votes++;
    }
    this.stats.chat++;
    const src = this.rng.chance(0.7) ? "twitch" : "youtube";
    return normalize({ id: `c${++this.n}`, source: src, type: "chat", user: this.user(), message, ts });
  }

  /**
   * События за следующие ms миллисекунд (по порядку времени).
   * @param {number} ms
   * @returns {object[]} ViewerEvent[]
   */
  advance(ms) {
    const out = [];
    const step = 100;
    for (let k = 0; k < ms; k += step) {
      const t = this.t + k;
      const mul = this.raidAt(t) ? this.raidMul : 1;
      const ts = this.startTs + t;
      const nPaid = poisson(this.rng, (this.donationsPerMin / 60) * (step / 1000) * mul);
      for (let i = 0; i < nPaid; i++) out.push(this.paid(ts + this.rng.int(0, step - 1)));
      const nChat = poisson(this.rng, this.chatPerSec * (step / 1000) * mul);
      for (let i = 0; i < nChat; i++) out.push(this.chat(ts + this.rng.int(0, step - 1)));
      if (this.recentPaid.length && this.rng.chance(this.dupShare * (this.donationsPerMin / 60) * (step / 1000) * mul)) {
        out.push(this.rng.pick(this.recentPaid));
        this.stats.dup++;
      }
    }
    this.t += ms;
    return out.sort((a, b) => a.ts - b.ts);
  }
}
