/**
 * HardcoreGovernor — автономный слой безопасности между планировщиком бота и игрой (Система B, < 2 мс на тик).
 *
 * review(предложение, снимок) раз в тик:
 * 1. assess(снимок) → риск смерти и уровень (safe/caution/danger/critical);
 * 2. спасения, заменяющие предложение целиком, по приоритету (OVERRIDES): клатч водой → выход из лавы → крипер
 *    (бегство, блок на линию видимости или столб выше) → начатый план (столб, бункер, выход из бункера) → выход из
 *    бункера после затишья → бункер при осаде (стрелок видит бота + ближний бой в 16 блоках), если успевает до
 *    подхода толпы → иначе отрыв бегом прочь от преследователей → столб заранее (толпа на подходе) →
 *    отступление (или столб, если зажат) → укрытие от стрелков (уйти от края, затем блок на линию огня);
 * 3. иначе вето на компоненты предложения: движение (проба кинематики: лава, огонь, пустота, высота, край при
 *    угрозе отбрасывания, прыжок в толпу), бег и прыжок у опасности, ломание (лава рядом, провал под ногами),
 *    удар (горящий крипер, Варден, толпа на critical), еда под ударом, снятие тотема при риске;
 * 4. добавки (MERGES): подруливание в полёте прочь от лавы и пустоты, сбитым со столба — назад к колонне, тушение,
 *    отход от края при угрозе отбрасывания, лечение (золотое яблоко), плановая еда (начатая не бросается в
 *    подскоке), возврат ведра, тотем во вторую руку. Добавки видят уже принятые (ctx.merged).
 * Предложение и действие — в формате песочницы/адаптера:
 *   {move: {x, z}, sprint, sneak, jump, attack: id, dig: {x, y, z}, place: {x, y, z},
 *    use: {item, x, y, z}, eat: item, equip: {offhand: item}}
 */
import { assess, GOV, THREATS, fallBudget } from "./risk.js";
import { LocalMap, clearLine } from "./terrain.js";
import { probeMove, safeDirection, knockSources, digVeto, attackVeto } from "./veto.js";
import * as R from "./rescue.js";

export const OVERRIDES = Object.freeze(["clutch", "escapeLava", "creeper", "plan", "leaveShelter", "shelter", "breakaway", "fortify", "retreat", "cover"]);
export const MERGES = Object.freeze(["airSteer", "holdFort", "extinguish", "leaveEdge", "heal", "routineEat", "reclaim", "totem"]);

const fl = Math.floor;

/** Многотиковые планы: шаг по виду плана. */
const PLAN_STEPS = Object.freeze({ pillar: R.stepPillar, bunker: R.stepBunker, unbunker: R.stepUnbunker });

export class HardcoreGovernor {
  /**
   * @param {object} [o]
   * @param {string[]} [o.disabled] отключённые правила (для абляций в бенчмарке)
   */
  constructor({ disabled = [] } = {}) {
    this.disabled = new Set(disabled);
    this.side = 1;
    this.plan = null;
    this.fort = null;
    this.shelter = null;
    this.water = [];
    this.cache = null;
    this.stats = { reviews: 0, overrides: 0, rescues: {}, vetoes: {}, levels: { safe: 0, caution: 0, danger: 0, critical: 0 }, maxRisk: 0 };
  }

  /** Риск для внешних потребителей (лимитер хаоса): число 0..1. */
  static risk(snap) {
    return assess(snap).risk;
  }

  rememberWater(w) {
    if (!this.water.some((o) => o.x === w.x && o.y === w.y && o.z === w.z)) this.water.push({ ...w });
  }

  count(table, key) {
    this.stats[table][key] = (this.stats[table][key] ?? 0) + 1;
  }

  /**
   * @param {object} proposal действие, которое хочет сделать бот
   * @param {object} snap RiskSnapshot
   * @returns {{action: object, assessment: object, override: boolean, rescue: string|null, merged: string[], vetoes: string[]}}
   */
  review(proposal, snap) {
    const p = snap.player;
    const a = assess(snap);
    const budget = fallBudget(a.ehp);
    const ver = snap.terrain.version;
    if (ver === undefined) this.cache = null;
    else if (!this.cache || this.cache.version !== ver) this.cache = { version: ver, cols: new Map() };
    const map = new LocalMap(snap.terrain, p.x, p.y, p.z, { fallDistance: p.onGround ? 0 : p.fallDistance ?? 0, budget, cache: this.cache?.cols ?? null });
    const knock = knockSources(snap);
    // занятая позиция (вершина достроенного столба): бот стоит на ней или уже ушёл
    const fort = this.fort;
    if (fort && Math.hypot(p.x - fort.X - 0.5, p.z - fort.Z - 0.5) > 3) this.fort = null;
    const atFort = !!this.fort && p.onGround && fl(p.x) === fort.X && fl(p.z) === fort.Z && Math.abs(p.y - fort.y) < 0.6;
    // бункер: бот на дне шахты под целым навесом
    const sh = this.shelter;
    const inShelter = !!sh && fl(p.x) === sh.X && fl(p.z) === sh.Z && p.y < sh.Y - 1 && snap.terrain.blockAt(sh.X, sh.Y - 1, sh.Z) === "solid";
    if (sh && !inShelter) this.shelter = null;
    const ctx = {
      gov: this,
      atFort,
      inShelter,
      snap,
      a,
      p,
      inv: snap.inventory ?? {},
      map,
      budget,
      knock: knock.length ? knock : null,
      proposal,
      falling: !p.onGround && !p.inWater && (p.vy ?? 0) < -0.1,
    };
    const out = { action: null, assessment: a, override: false, rescue: null, merged: [], vetoes: [] };
    this.stats.reviews++;
    this.stats.levels[a.level]++;
    if (a.risk > this.stats.maxRisk) this.stats.maxRisk = a.risk;

    // 1. спасения, заменяющие предложение
    let over = null;
    let fromPlan = false;
    const planBefore = this.plan;
    for (const name of OVERRIDES) {
      if (this.disabled.has(name)) continue;
      if (name === "plan") {
        if (this.plan) {
          over = PLAN_STEPS[this.plan.kind](this.plan, ctx);
          if (!over) this.plan = null;
          fromPlan = !!over;
        }
      } else over = R[name](ctx, this);
      if (over) break;
    }
    // другое спасение важнее начатого плана (крипер, клатч, лава) — план снят; новый план правило ставит само
    if (over && !fromPlan && this.plan === planBefore) this.plan = null;
    const claimed = new Set();
    let action;
    if (over) {
      action = { ...over.action };
      for (const k of Object.keys(action)) claimed.add(k);
      out.override = true;
      out.rescue = over.kind;
      this.stats.overrides++;
      this.count("rescues", over.kind);
      if (over.water) this.rememberWater(over.water);
    } else {
      action = { ...proposal };
      this.vetoProposal(action, ctx, out);
    }

    // 2. добавки (при замене целиком — только тотем); уже принятые видны следующим (ctx.merged)
    ctx.merged = out.merged;
    for (const name of MERGES) {
      if (this.disabled.has(name) || (over && name !== "totem")) continue;
      const r = R[name](ctx, this);
      if (!r) continue;
      const keys = Object.keys(r.set);
      if (keys.some((k) => claimed.has(k))) continue;
      for (const k of r.drop) if (!claimed.has(k)) delete action[k];
      Object.assign(action, r.set);
      for (const k of keys) claimed.add(k);
      // необязательные компоненты (например, движение прочь при лечении) — только если их ещё никто не задал
      for (const [k, v] of Object.entries(r.soft ?? {})) {
        if (claimed.has(k)) continue;
        action[k] = v;
        claimed.add(k);
      }
      for (const k of r.drop) claimed.add(k);
      out.merged.push(r.kind);
      this.count("rescues", r.kind);
      if (r.water) this.rememberWater(r.water);
    }
    // движение, заданное добавкой (отход от края, лечение), уже выбрано безопасным; у самого края — подкрадывание
    if (action.move && p.onGround && !p.inWater && !over && Math.hypot(action.move.x, action.move.z) > 1e-6 && map.hazardDist(p.x, p.z) < 0.45) {
      action.sneak = true;
      action.sprint = false;
    }
    out.action = action;
    return out;
  }

  veto(out, reason) {
    out.vetoes.push(reason);
    this.count("vetoes", reason);
  }

  /** Вето на компоненты предложения бота (на месте, в action). */
  vetoProposal(action, ctx, out) {
    const { snap, a, p, map, budget } = ctx;
    // движение
    if (p.onGround && !p.inWater && !p.inLava) {
      let dir = action.move ?? { x: 0, z: 0 };
      let moving = Math.hypot(dir.x, dir.z) > 1e-6;
      // в бункере сидеть, пока не затихнет (выход — leaveShelter)
      if (ctx.inShelter && (moving || action.jump || action.dig || action.place)) {
        this.veto(out, "shelter_hold");
        action.move = { x: 0, z: 0 };
        action.sprint = false;
        action.jump = false;
        delete action.dig;
        delete action.place;
        dir = action.move;
        moving = false;
      }
      // держать позицию на столбе, пока рядом ближний бой или стрелок
      if (moving && ctx.atFort && (R.meleeThreats({ player: { ...p, y: p.y - 3 }, threats: snap.threats ?? [] }, 10).length || R.archers(snap).length)) {
        this.veto(out, "move_hold");
        action.move = { x: 0, z: 0 };
        action.sprint = false;
        action.jump = false;
        action.sneak = true;
        dir = action.move;
        moving = false;
      }
      // раненым не лезть к ближнему бою: курс к ближайшему врагу заменяется на «прочь»
      if (moving && (p.hp < 12 || (p.hp < 16 && a.level !== "safe"))) {
        const melee = R.meleeThreats(snap, 10);
        if (melee.length) {
          let n = melee[0];
          for (const m of melee) if (m.d < n.d) n = m;
          const tx = n.t.x - p.x;
          const tz = n.t.z - p.z;
          const dot = (dir.x * tx + dir.z * tz) / (Math.hypot(dir.x, dir.z) * Math.max(1e-6, Math.hypot(tx, tz)));
          if (dot > 0.3) {
            this.veto(out, "approach_hurt");
            dir = R.awayFrom(p, melee.map((m) => m.t));
            action.move = dir;
            moving = true;
          }
        }
      }
      // раненый за укрытием от стрелков: не высовываться (прыжок над стенкой, шаг из-за неё) — сначала лечение
      if (p.hp < 16 && (moving || action.jump)) this.vetoExposure(action, ctx, out);
      dir = action.move ?? { x: 0, z: 0 };
      moving = Math.hypot(dir.x, dir.z) > 1e-6;
      const opts = { sprint: !!action.sprint, sneak: !!action.sneak, jump: !!action.jump, knock: ctx.knock };
      const check = (o) => {
        const pr = probeMove(map, snap, moving ? dir : { x: 0, z: 0 }, o);
        if (pr.safe && pr.fall && this.crowdBelow(ctx, pr)) return { ...pr, safe: false, reason: "drop_into_crowd" };
        return pr;
      };
      let pr = check(opts);
      if (!pr.safe && opts.sprint) {
        const pw = check({ ...opts, sprint: false });
        if (pw.safe) {
          action.sprint = false;
          this.veto(out, `sprint_${pr.reason}`);
          pr = pw;
        }
      }
      if (!pr.safe && opts.jump) {
        const pj = check({ ...opts, sprint: false, jump: false });
        if (pj.safe) {
          action.sprint = false;
          action.jump = false;
          this.veto(out, `jump_${pr.reason}`);
          pr = pj;
        }
      }
      if (!pr.safe) {
        this.veto(out, `move_${pr.reason}`);
        action.sprint = false;
        action.jump = false;
        const alt = moving ? safeDirection(map, snap, dir, { sneak: !!action.sneak, knock: ctx.knock }, this.side) : null;
        if (alt && alt.score >= 0 && !(alt.probe.fall && this.crowdBelow(ctx, alt.probe))) {
          action.move = alt.dir;
          if (alt.deg !== 0) this.side = Math.sign(alt.deg);
        } else {
          action.move = { x: 0, z: 0 };
          action.sneak = true;
        }
      }
    }
    // ломание
    if (action.dig) {
      const r = digVeto(snap, action.dig, budget);
      if (r) {
        delete action.dig;
        this.veto(out, r);
      }
    }
    // удар
    if (action.attack != null) {
      const r = attackVeto(snap, a, action.attack);
      if (r) {
        delete action.attack;
        this.veto(out, r);
      }
    }
    // еда под ударом, в лаве или при горящем крипере
    if (action.eat && (p.inLava || a.flags.creeper || R.meleeThreats(snap, 2.5).length)) {
      delete action.eat;
      this.veto(out, "eat_exposed");
    }
    // снятие тотема при риске
    if (action.equip?.offhand && action.equip.offhand !== "totem_of_undying" && p.offhand === "totem_of_undying" && a.risk >= GOV.totemRisk) {
      delete action.equip;
      this.veto(out, "equip_totem");
    }
  }

  /**
   * Вето «высунуться»: сейчас ни один стрелок в пределах дальности не видит глаз бота, а после прыжка (вершина
   * +1.25) или шага (конец пробы) увидит — прыжок/шаг снимаются.
   */
  vetoExposure(action, ctx, out) {
    const { snap, p, map } = ctx;
    const shooters = (snap.threats ?? []).filter((t) => THREATS[t.kind]?.ranged != null && Math.hypot(t.x - p.x, t.y - p.y, t.z - p.z) <= THREATS[t.kind].range + 2);
    if (!shooters.length || shooters.some((t) => t.los !== false)) return;
    const t = snap.terrain;
    const seen = (x, y, z) => shooters.some((s) => clearLine(t, s.x, s.y + R.eyeOf(s), s.z, x, y, z));
    const ey = p.y + GOV.eyeHeight;
    if (action.jump && seen(p.x, ey + 1.25, p.z)) {
      action.jump = false;
      this.veto(out, "jump_exposed");
    }
    const dir = action.move ?? { x: 0, z: 0 };
    if (Math.hypot(dir.x, dir.z) > 1e-6) {
      const pr = probeMove(map, snap, dir, { sprint: !!action.sprint, sneak: !!action.sneak });
      if (seen(pr.x, ey, pr.z)) {
        action.move = { x: 0, z: 0 };
        action.sprint = false;
        this.veto(out, "move_exposed");
      }
    }
  }

  /**
   * Спрыгнуть туда, где внизу толпа ближнего боя: с высоты ≥ 1.5, когда у точки приземления двое и больше в
   * пределах 8 (подойдут за пару секунд) или один в пределах 4 при здоровье < 14.
   */
  crowdBelow(ctx, pr) {
    const c = ctx.map.at(pr.x, pr.z);
    if (!c || (c.depth ?? 0) < 1.5) return false;
    const land = { player: { x: pr.x, y: fl(ctx.p.y + 1e-6) - c.depth, z: pr.z }, threats: ctx.snap.threats ?? [] };
    const near = R.meleeThreats(land, 8);
    return near.length >= 2 || (ctx.p.hp < 14 && near.some((m) => m.d <= 4));
  }
}
