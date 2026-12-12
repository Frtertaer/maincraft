/**
 * Хост песочницы хаоса: исполняет действия ChaosDirector в мире охотника (ИИ-Директор + Система A + Варден M2)
 * и честно отвечает, получилось ли. Неудача — повод для повтора и мягкой замены у режиссёра (director.ack).
 *
 * - nemesis {kind, trait, name, donor, hpMul, grudge}: моб через AIDirector.forceSpawn в точке, которую выбрал хост:
 *   кольцо 14–24 блока вокруг настоящей позиции бота (сервер её знает, в отличие от разведки Директора), вне
 *   взгляда — за препятствием или за краем обзора камеры (±60° от взгляда бота; горизонталь FOV 70 при 16:9 —
 *   ±51°). Здоровье × hpMul, личность Системы A с именем от зрителя, чертой 0.9 и обидой на бота с рождения.
 *   Отказ: capacity (на сцене предел мобов), no_spot (нет свободной точки вне взгляда).
 * - menace_surge {amount}: AIDirector.surge — шкала угрозы растёт, разведка переходит в давление.
 * - warden_lure {distance}: WardenBridge.lure — вибрация projectile_land без источника на прямой бот → Варден, не
 *   ближе distance к боту и не дальше 16 (иначе Варден не услышит или приманка уже не «к боту»).
 *   Отказ: no_warden, warden_far, warden_busy, no_spot, not_heard.
 * - inventory_curse {variant, duration, protect}: rotten_food — еда в слоте становится гнилой плотью (мир охотника
 *   считает питательность 4, насыщение 0.8 и Голод), shuffle_hotbar — хотбар перемешивается каждые 5 с (политика
 *   StreamerPolicy платит 3 тика за поиск предмета). Блоки бота — булыжник, он в protect: столб не страдает.
 * - boss_mutation {archetype, duration}: CharacterEngine.mutate у «босса» — ближайшей живой немезиды от зрителей,
 *   иначе самого крепкого моба в 32 блоках. Отказ: no_boss.
 * - taunt {text, donor}: насмешку передаёт ближайший моб с личностью в 16 блоках (реплика для оверлея). Отказ:
 *   no_mob (режиссёр после повторов оставит насмешку только на оверлее).
 * Исключение внутри хоста — отказ error и счётчик errors (в бенчмарке их должно быть 0).
 */
import { Rng } from "../../core/src/rng.js";
import { MOBS } from "../../ai-director/src/mobs.js";
import { BOT } from "../../ai-director/sim/world.js";

export const HOST = Object.freeze({
  nemesisTrait: 0.9,
  nemesisRing: Object.freeze([14, 24]),
  nemesisPrefer: 18,
  nemesisTries: 32,
  /** Половина горизонтального обзора камеры с запасом (рад): FOV 70 при 16:9 — ±51°, берём ±60°. */
  viewHalf: (60 * Math.PI) / 180,
  bossRange: 32,
  tauntRange: 16,
});

/** Видит ли бот точку (x, y над полом, z): прямая видимость от глаз и угол от взгляда в пределах обзора камеры. */
export function inView(world, x, y, z) {
  const b = world.bot;
  const dx = x - b.x;
  const dz = z - b.z;
  const d = Math.hypot(dx, dz);
  if (d > 1e-6 && (Math.cos(b.facing) * dx + Math.sin(b.facing) * dz) / d < Math.cos(HOST.viewHalf)) return false;
  return world.grid.los(b.x, b.y + BOT.eye, b.z, x, y, z);
}

export class ChaosHost {
  /** @param {{seed?: string}} [o] сид выбора точек (немезиды) */
  constructor({ seed = "host" } = {}) {
    this.rng = new Rng(`chaos-host:${seed}`);
    this.scene = null;
    this.chaosMobs = new Map(); // id моба мира → {order, kind, name, donor}
    this.curse = null; // {variant, until}
    this.lines = []; // насмешки для оверлея: {t, name, kind, text, donor}
    this.stats = { executed: {}, failed: {}, reasons: {}, errors: 0, nemesisInSight: 0, nemesisSpawned: 0, mutations: 0, lures: 0, lureFromBot: [], curses: {}, surgePhase: {} };
  }

  /** Новая сцена (жизнь бота): мир, Варден, политика. Проклятия и мобы прошлой сцены остаются в прошлом. */
  attach(scene) {
    this.scene = scene;
    this.chaosMobs.clear();
    this.curse = null;
  }

  /** Живых мобов от зрителей (для лимита немезид у лимитера). */
  chaosAlive() {
    if (!this.scene) return 0;
    const byId = this.scene.session.world.byId;
    let n = 0;
    for (const id of this.chaosMobs.keys()) if (byId.has(id)) n++;
    return n;
  }

  /** Убил ли бота моб от зрителей. */
  isChaosMob(id) {
    return id != null && this.chaosMobs.has(id);
  }

  /** Каждый тик мира: срок проклятия. */
  tick() {
    const c = this.curse;
    if (!c || !this.scene) return;
    const world = this.scene.session.world;
    if (world.tick < c.until) return;
    if (c.variant === "rotten_food") world.bot.foodKind = "steak";
    this.curse = null;
  }

  /**
   * Исполнить действие режиссёра.
   * @param {{id, effect, args, donor}} a
   * @param {number} t секунды режиссёра
   * @returns {{ok: boolean, reason?: string, target?: string}}
   */
  execute(a, t) {
    let r;
    try {
      r = this.scene ? this.run(a, t) : { ok: false, reason: "no_scene" };
    } catch (err) {
      this.stats.errors++;
      r = { ok: false, reason: "error", error: String(err?.message ?? err) };
    }
    const bucket = r.ok ? this.stats.executed : this.stats.failed;
    bucket[a.effect] = (bucket[a.effect] ?? 0) + 1;
    if (!r.ok) {
      const key = `${a.effect}:${r.reason}`;
      this.stats.reasons[key] = (this.stats.reasons[key] ?? 0) + 1;
    }
    return r;
  }

  run(a, t) {
    switch (a.effect) {
      case "nemesis":
        return this.nemesis(a);
      case "menace_surge": {
        const s = this.scene.session.dir.surge(a.args.amount);
        this.stats.surgePhase[s.phase] = (this.stats.surgePhase[s.phase] ?? 0) + 1;
        return { ok: true, target: s.phase };
      }
      case "warden_lure": {
        const bridge = this.scene.bridge;
        if (!bridge) return { ok: false, reason: "no_warden" };
        const r = bridge.lure(a.args.distance);
        if (!r.ok) return { ok: false, reason: r.reason };
        this.stats.lures++;
        this.stats.lureFromBot.push(r.fromBot);
        return { ok: true, target: `варден, ${r.fromBot} бл.` };
      }
      case "inventory_curse":
        return this.inventoryCurse(a);
      case "boss_mutation":
        return this.mutation(a);
      case "taunt":
        return this.taunt(a, t);
      default:
        return { ok: false, reason: "unknown" };
    }
  }

  nemesis(a) {
    const { session } = this.scene;
    const { dir, world } = session;
    const args = a.args;
    if (!MOBS[args.kind]) return { ok: false, reason: "unknown_kind" };
    if (dir.mobs.size >= dir.maxAlive) return { ok: false, reason: "capacity" };
    const spot = this.nemesisSpot(args.kind);
    if (!spot) return { ok: false, reason: "no_spot" };
    const persona = { name: args.name, traits: { [args.trait]: HOST.nemesisTrait }, grudge: { by: "player", level: args.grudge } };
    const brain = dir.forceSpawn(args.kind, { plan: "assault", opts: { hpMul: args.hpMul, tag: "chaos", persona }, at: spot });
    if (!brain) return { ok: false, reason: "no_spot" };
    const m = world.byId.get(brain.id);
    this.chaosMobs.set(m.id, { order: a.id, kind: m.kind, name: args.name, donor: args.donor });
    this.stats.nemesisSpawned++;
    // проверка после появления: точка могла сдвинуться (занятая клетка) — считаем честно по месту моба
    const h = MOBS[m.kind].height;
    if (inView(world, m.x, m.y + h * 0.85, m.z) || inView(world, m.x, m.y + h * 0.4, m.z)) this.stats.nemesisInSight++;
    return { ok: true, target: args.name };
  }

  /**
   * Точка немезиды: свободная клетка пола в кольце nemesisRing вокруг бота, которую бот не видит (ни голову, ни
   * середину моба). Из подходящих — ближе к nemesisPrefer блокам. Нет такой — null.
   */
  nemesisSpot(kind) {
    const { dir, world } = this.scene.session;
    const g = world.grid;
    const b = world.bot;
    const h = MOBS[kind].height;
    const [r0, r1] = HOST.nemesisRing;
    let best = null;
    let bv = -Infinity;
    for (let k = 0; k < HOST.nemesisTries; k++) {
      const a = this.rng.range(0, 2 * Math.PI);
      const r = this.rng.range(r0, r1);
      const j = g.cellAt(b.x + Math.cos(a) * r, b.z + Math.sin(a) * r);
      if (!dir.standable(j) || (MOBS[kind].climber && g.narrow(j))) continue;
      const x = (j % g.w) + 0.5;
      const z = Math.floor(j / g.w) + 0.5;
      if (world.mobs.some((m) => m.alive && g.cellAt(m.x, m.z) === j)) continue;
      if (inView(world, x, h * 0.85, z) || inView(world, x, h * 0.4, z)) continue;
      const v = -Math.abs(Math.hypot(x - b.x, z - b.z) - HOST.nemesisPrefer);
      if (v > bv) {
        bv = v;
        best = { x, z };
      }
    }
    return best;
  }

  inventoryCurse(a) {
    const { session, policy } = this.scene;
    const world = session.world;
    const { variant, duration, protect } = a.args;
    // блоки бота (булыжник) обязаны быть под защитой: иначе проклятие задело бы столб спасения
    if (!protect.includes("cobblestone")) return { ok: false, reason: "protect" };
    const until = world.tick + Math.round(duration * 20);
    if (variant === "rotten_food") {
      world.bot.foodKind = "rotten_flesh";
      this.curse = { variant, until: Math.max(until, this.curse?.variant === variant ? this.curse.until : 0) };
    } else if (variant === "shuffle_hotbar") {
      policy.shuffle(world.tick, until);
    } else return { ok: false, reason: "unknown_variant" };
    this.stats.curses[variant] = (this.stats.curses[variant] ?? 0) + 1;
    return { ok: true, target: variant };
  }

  /** «Босс»: ближайшая живая немезида от зрителей, иначе самый крепкий моб с личностью в 32 блоках. */
  boss() {
    const { session } = this.scene;
    const world = session.world;
    const b = world.bot;
    let best = null;
    let bs = -Infinity;
    for (const m of world.mobs) {
      if (!m.alive || !session.personaKey(m.id)) continue;
      const d = Math.hypot(m.x - b.x, m.z - b.z);
      const chaos = this.chaosMobs.has(m.id);
      if (!chaos && d > HOST.bossRange) continue;
      const score = (chaos ? 1e6 : 0) + m.maxHp * 100 - d;
      if (score > bs) {
        bs = score;
        best = m;
      }
    }
    return best;
  }

  mutation(a) {
    const { session } = this.scene;
    const m = this.boss();
    if (!m) return { ok: false, reason: "no_boss" };
    const key = session.personaKey(m.id);
    if (!session.engine.mutate(key, a.args.archetype, { durationSec: a.args.duration })) return { ok: false, reason: "no_boss" };
    this.stats.mutations++;
    return { ok: true, target: session.engine.card(key)?.name ?? m.kind };
  }

  taunt(a, t) {
    const { session } = this.scene;
    const world = session.world;
    const b = world.bot;
    let best = null;
    let bd = HOST.tauntRange;
    for (const m of world.mobs) {
      if (!m.alive || !session.personaKey(m.id)) continue;
      const d = Math.hypot(m.x - b.x, m.z - b.z);
      if (d < bd) {
        bd = d;
        best = m;
      }
    }
    if (!best) return { ok: false, reason: "no_mob" };
    const name = session.engine.card(session.personaKey(best.id))?.name ?? best.kind;
    this.lines.push({ t: +t.toFixed(2), name, kind: best.kind, text: a.args.text, donor: a.args.donor });
    if (this.lines.length > 200) this.lines.splice(0, 100);
    return { ok: true, target: name };
  }
}
