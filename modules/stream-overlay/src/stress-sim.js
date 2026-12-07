/**
 * Генератор нагрузки для стресс-бенчмарка оверлея: N мобов, поток донатов, HUD бота, лог адаптаций.
 * Детерминирован (seed), не зависит от DOM: работает в Node-тестах и в Web Worker.
 * Шаг 50 мс (20 Гц) — частота игровой логики.
 */
import { Rng } from "../../core/src/rng.js";

export const MOB_TYPES = ["zombie", "skeleton", "creeper", "spider", "enderman", "witch", "warden", "blaze"];
const DONOR_NAMES = ["Kirill", "Аня_ттв", "xXSlayerXx", "Морковка", "dedinside", "Pavel77", "Ника", "GG_WP", "Лис", "Toxa"];
const EFFECTS = [
  { id: "nemesis", title: "Немезида", minAmount: 300 },
  { id: "menace_spike", title: "Всплеск ужаса", minAmount: 100 },
  { id: "warden_lure", title: "Приманка для Вардена", minAmount: 500 },
  { id: "curse_inventory", title: "Проклятие инвентаря", minAmount: 200 },
  { id: "berserk", title: "Берсерк босса", minAmount: 400 },
  { id: "vote", title: "Голосование: пытка", minAmount: 50 },
];
const EMOTIONS = ["спокойствие", "интерес", "раздражение", "ярость", "страх", "триумф", "паранойя"];
const ADAPTATIONS = [
  "столб 3 блока → обход и подкоп",
  "кайтинг с луком → сближение зигзагом",
  "спам щитом → удар по флангу",
  "заливка водой → ожидание в засаде",
  "застройка проёма → поджог",
];

export class StressSim {
  /**
   * @param {object} opts
   * @param {string|number} [opts.seed]
   * @param {number} [opts.mobs] число активных мобов
   * @param {number} [opts.donationsPerSec] средняя частота донатов (пуассоновский поток)
   * @param {number} [opts.burstEverySec] каждые N секунд — всплеск из 8 донатов разом
   */
  constructor({ seed = 1, mobs = 20, donationsPerSec = 4, burstEverySec = 10 } = {}) {
    this.rng = new Rng(`stress:${seed}`);
    this.tick = 0;
    this.donationsPerSec = donationsPerSec;
    this.burstEveryTicks = Math.round(burstEverySec * 20);
    this.bot = { x: 0, z: 0, hp: 20, food: 20, armor: 15, totems: 2 };
    this.menace = 0.2;
    this.deaths = 0;
    this.attempts = 1;
    this.donationSeq = 0;
    this.mobs = Array.from({ length: mobs }, (_, i) => this.spawnMob(i + 1));
  }

  spawnMob(id) {
    const r = this.rng;
    const a = r.range(0, Math.PI * 2);
    const d = r.range(8, 40);
    return {
      id,
      type: r.int(0, MOB_TYPES.length - 1),
      x: Math.cos(a) * d,
      y: 64,
      z: Math.sin(a) * d,
      yaw: a,
      hp: 20,
      maxHp: 20,
      speed: r.range(0.08, 0.2), // блоков за тик
      orbit: r.chance(0.5) ? 1 : -1,
      flags: 0,
    };
  }

  /** Один тик 50 мс. Возвращает события тика (донаты, смена HUD, лог адаптаций, карточка моба). */
  step() {
    const r = this.rng;
    this.tick++;
    const events = [];
    // Бот медленно бродит по кругу.
    this.bot.x = Math.cos(this.tick / 200) * 6;
    this.bot.z = Math.sin(this.tick / 200) * 6;
    // Мобы: преследование по спирали + шум, удар при сближении.
    for (const m of this.mobs) {
      const dx = this.bot.x - m.x;
      const dz = this.bot.z - m.z;
      const dist = Math.hypot(dx, dz) || 1;
      const tx = dx / dist;
      const tz = dz / dist;
      const side = m.orbit * (dist < 6 ? 1.2 : 0.4);
      const vx = (tx - tz * side + r.gaussian(0, 0.15)) * m.speed;
      const vz = (tz + tx * side + r.gaussian(0, 0.15)) * m.speed;
      m.x += vx;
      m.z += vz;
      m.yaw = Math.atan2(vz, vx);
      m.flags = dist < 3 ? 1 : 0;
      if (dist < 2 && r.chance(0.02)) {
        this.bot.hp = Math.max(0, this.bot.hp - r.int(1, 4));
        m.hp = Math.max(0, m.hp - r.int(2, 7));
      }
      if (m.hp <= 0) Object.assign(m, this.spawnMob(m.id));
    }
    if (this.bot.hp <= 0) {
      this.deaths++;
      this.attempts++;
      this.bot.hp = 20;
      events.push({ t: "death", deaths: this.deaths, attempts: this.attempts });
    }
    if (this.tick % 20 === 0 && this.bot.hp < 20) this.bot.hp++;
    this.bot.food = 14 + ((this.tick / 40) | 0) % 7;
    // Шкала угрозы Директора.
    this.menace = Math.max(0, Math.min(1, this.menace + r.gaussian(0, 0.02) + (this.tick % 600 < 300 ? 0.002 : -0.003)));
    // Донаты: пуассоновский поток + периодические всплески.
    let n = poisson(r, this.donationsPerSec / 20);
    if (this.tick % this.burstEveryTicks === 0) n += 8;
    for (let i = 0; i < n; i++) events.push(this.makeDonation());
    if (this.tick % 60 === 0) events.push({ t: "adapt", text: r.pick(ADAPTATIONS), tick: this.tick });
    if (this.tick % 60 === 30) {
      const m = r.pick(this.mobs);
      events.push({
        t: "card",
        card: {
          entityId: m.id,
          name: `${r.pick(DONOR_NAMES)} Немезида`,
          type: MOB_TYPES[m.type],
          emotion: r.pick(EMOTIONS),
          loves: "темноту, засады",
          hates: "яркий свет, выстрелы в спину",
          thought: `Я помню, как ты ударил меня ${r.pick(["мечом", "стрелой", "лавой"])}. Теперь моя очередь.`,
        },
      });
    }
    events.push({
      t: "hud",
      hud: { hp: this.bot.hp, food: this.bot.food, armor: this.bot.armor, totems: this.bot.totems, menace: this.menace, deaths: this.deaths, attempts: this.attempts },
    });
    return events;
  }

  makeDonation() {
    const r = this.rng;
    const effect = r.pick(EFFECTS);
    return {
      t: "donation",
      donation: {
        id: ++this.donationSeq,
        viewer: r.pick(DONOR_NAMES),
        amount: effect.minAmount * r.int(1, 4),
        currency: "RUB",
        effect: effect.id,
        title: effect.title,
        message: r.chance(0.5) ? "давай, страдай!" : "",
      },
    };
  }

  /** Сущности для снапшота: бот (id 0, type −1) + мобы. */
  entities() {
    const list = [{ id: 0, type: -1, x: this.bot.x, y: 64, z: this.bot.z, yaw: 0, hp: this.bot.hp, flags: 0 }];
    for (const m of this.mobs) list.push({ id: m.id, type: m.type, x: m.x, y: m.y, z: m.z, yaw: m.yaw, hp: m.hp, flags: m.flags });
    return list;
  }
}

/** Пуассоновская случайная величина (алгоритм Кнута, малые λ). */
export function poisson(rng, lambda) {
  const L = Math.exp(-lambda);
  let k = 0;
  let p = 1;
  do {
    k++;
    p *= rng.float();
  } while (p > L);
  return k - 1;
}
