/**
 * CharacterEngine — Система A целиком: личности, эмоции, память обид, намерения и реплики мобов и боссов.
 *
 * Контракт с Системой B (CLOUD_ARCHITECTURE.md, раздел 3):
 * - тик (20 Гц) только читает snapshot(): замороженный объект {version, t, states}, где states[id] —
 *   числовой PersonaState; новый снимок собирается в update() и подменяется одной ссылкой, старый не меняется;
 * - тик сообщает о событиях через observe() и context(): запись в очередь сущности, O(1), без ожидания;
 * - update(dt) вызывает хозяин вне тика (таймер 4–10 Гц или простой воркера): события → эмоции и память →
 *   намерение → PersonaState → реплики;
 * - LLM вызывается только из update() асинхронно (не чаще раза в llmIntervalMs на сущность, по готовности
 *   клиента); пока ответа нет, тик и update() работают дальше. Ответ не меняет числа напрямую: намерение из
 *   ответа — ограниченная подсказка (SUGGESTION_BONUS) на suggestionSec.
 * Без LLM (llm = null, нет ключа, предохранитель открыт) всё работает на детерминированном фолбэке:
 * одна и та же история observe/update даёт одни и те же состояния и реплики.
 */
import { Rng, hashSeed } from "../../core/src/rng.js";
import { percentile } from "../../core/src/stats.js";
import { makePersona, mutateTraits, withTraits, cleanTraits, MUTATION_PRESETS, ARCHETYPE_TITLES, toAppCharacterFields } from "./persona.js";
import { EmotionState, EMOTION_TITLES } from "./emotion.js";
import { GrudgeMemory } from "./memory.js";
import { chooseIntent, INTENT_TITLES } from "./intent.js";
import { personaState, NEUTRAL_STATE } from "./modulate.js";
import { fallbackLine, sanitizeName } from "./lines.js";
import { SYSTEM_PROMPT, buildUserPrompt, parseReply } from "./prompt.js";

/** Приоритет ситуации для реплики и базовая вероятность заговорить. */
export const SPEAK = Object.freeze({
  player_died: [10, 1],
  promoted: [9, 1],
  mutation: [9, 1],
  cheese_detected: [8, 0.9],
  counter_worked: [8, 0.9],
  ally_died: [7, 0.8],
  taunted: [6, 0.8],
  player_low_hp: [6, 0.7],
  revenge: [5, 0.8],
  hurt: [5, 0.5],
  player_fled: [4, 0.5],
  player_hidden: [3, 0.4],
  target_unreachable: [3, 0.4],
  hit_target: [3, 0.35],
  spawn: [2, 0.6],
  topic_like: [2, 0.5],
  topic_hate: [2, 0.5],
  topic_fear: [2, 0.6],
  noise: [1, 0.25],
  missed: [1, 0.2],
  idle: [0, 1],
});

const EVENT_TEXT = Object.freeze({
  spawn: "появился",
  hurt: "ранен",
  ally_died: "погиб союзник",
  hit_target: "попал по игроку",
  missed: "промах",
  target_unreachable: "не достать игрока",
  cheese_detected: "игрок хитрит",
  counter_worked: "контрмера сработала",
  player_low_hp: "игрок слабеет",
  player_fled: "игрок убегает",
  player_hidden: "игрок спрятался",
  player_died: "игрок погиб",
  noise: "шум",
  promoted: "стал немезидой",
  taunted: "насмешка",
  topic_seen: "что-то знакомое",
});

const MAX_OUTBOX = 1024;

export class CharacterEngine {
  /**
   * @param {object} o
   * @param {string|number} o.seed seed мира
   * @param {object|null} [o.llm] клиент с complete({system, user}) и ready() (LlmClient) или null
   * @param {Function} [o.now] часы для лимита LLM, мс
   * @param {number} [o.llmIntervalMs] не чаще одного запроса LLM на сущность за это время
   * @param {number} [o.llmDeadlineMs] сколько ждать реплику LLM; потом звучит фолбэк, а поздний ответ идёт в мысль
   * @param {number} [o.lineCooldownSec] пауза между репликами одной сущности (игровое время)
   * @param {number} [o.globalLineGapSec] пауза между любыми двумя репликами (читаемость на стриме)
   * @param {number} [o.idleSec] через сколько молчания сущность, знающая о цели, говорит фразу архетипа
   * @param {number} [o.suggestionSec] сколько действует намерение, предложенное LLM
   * @param {string} [o.player] имя игрока для реплик
   */
  constructor({
    seed,
    llm = null,
    now = () => Date.now(),
    llmIntervalMs = 10_000,
    llmDeadlineMs = 6000,
    lineCooldownSec = 5,
    globalLineGapSec = 0.75,
    idleSec = 45,
    suggestionSec = 20,
    player = "игрок",
    maxEntities = 512,
  } = {}) {
    if (seed == null) throw new Error("CharacterEngine: нужен seed");
    this.seed = String(seed);
    this.llm = llm;
    this.now = now;
    Object.assign(this, { llmIntervalMs, llmDeadlineMs, lineCooldownSec, globalLineGapSec, idleSec, suggestionSec, maxEntities });
    this.player = sanitizeName(player) ?? "игрок";
    /** @type {Map<string, object>} */
    this.entities = new Map();
    this.t = 0;
    this.lastAnyLineT = -Infinity;
    this.version = 0;
    this.snap = Object.freeze({ version: 0, t: 0, states: Object.freeze({}) });
    this.outbox = [];
    this.updateMs = [];
    this.counters = { lines: 0, fallback: 0, llmLines: 0, llmThoughts: 0, llmRequests: 0, llmRejected: 0, llmInvalid: 0, llmLate: 0, cards: 0, dropped: 0 };
  }

  // ------------------------------------------------------------------ сущности

  /**
   * @param {object} e
   * @param {string|number} e.id
   * @param {string} [e.kind]
   * @param {string} [e.name]
   * @param {object} [e.traits] переопределение черт (немезида от зрителя: черта из доната), см. withTraits
   * @param {{by: string, level: number}} [e.grudge] обида с рождения на by (уровень 0..1)
   * @returns {object} личность
   */
  register({ id, kind = "zombie", name, traits = null, grudge = null } = {}) {
    const key = String(id);
    const old = this.entities.get(key);
    if (old) return old.persona;
    if (this.entities.size >= this.maxEntities) throw new Error(`CharacterEngine: больше ${this.maxEntities} сущностей`);
    const overrides = cleanTraits(traits);
    const persona = withTraits(makePersona({ seed: this.seed, entityId: key, kind }), overrides);
    const ent = {
      id: key,
      persona,
      overrides,
      name: sanitizeName(name) ?? persona.name,
      traits: persona.traits,
      archetype: persona.archetype,
      mutation: null,
      emotions: new EmotionState(persona.traits, persona),
      memory: new GrudgeMemory(),
      intent: "none",
      suggested: null,
      suggestedUntil: -Infinity,
      ctx: { targetKnown: false, targetVisible: false, allies: 0, hpFrac: 1, phase: "scout", cheese: null, playerEating: false, targetId: null },
      inbox: [],
      recent: [],
      events: 0,
      n: 0,
      lastLine: null,
      lastThought: null,
      lastLineT: -Infinity,
      bornT: this.t,
      lastCardT: -Infinity,
      lastDominant: "calm",
      lastIntent: "none",
      llmPending: false,
      llmLastAt: -Infinity,
      llmFallback: null,
      llmLate: false,
      pendingSpeak: null,
      dirty: false,
      gone: false,
    };
    ent.lastThought = fallbackLine({ persona, situation: "idle", player: this.player, n: 0 }).thought;
    if (grudge) ent.memory.seed(grudge.by, grudge.level, this.t, persona.traits.vengefulness);
    this.entities.set(key, ent);
    this.observe(key, "spawn");
    return persona;
  }

  unregister(id) {
    const ent = this.entities.get(String(id));
    if (!ent) return false;
    ent.gone = true;
    this.entities.delete(String(id));
    return true;
  }

  has(id) {
    return this.entities.has(String(id));
  }

  /** Событие от Системы B или моста. O(1), безопасно вызывать из тика. */
  observe(id, type, e = {}) {
    const ent = this.entities.get(String(id));
    if (!ent) return false;
    ent.inbox.push({ type, e });
    return true;
  }

  /** Обстановка сущности (видна ли цель, союзники, здоровье, фаза Директора). O(1). */
  context(id, ctx) {
    const ent = this.entities.get(String(id));
    if (!ent) return false;
    Object.assign(ent.ctx, ctx);
    return true;
  }

  /** Имя от донатера; false, если имя не прошло фильтр. */
  rename(id, name) {
    const ent = this.entities.get(String(id));
    const s = sanitizeName(name);
    if (!ent || !s) return false;
    ent.name = s;
    ent.lastCardT = -Infinity;
    ent.dirty = true;
    return true;
  }

  setPlayer(name) {
    const s = sanitizeName(name);
    if (s) this.player = s;
    return !!s;
  }

  /** Мутация характера (берсерк / сталкер / охотник за едой) на durationSec игровых секунд. */
  mutate(id, archetype, { durationSec = 120, strength = 0.8 } = {}) {
    const ent = this.entities.get(String(id));
    if (!ent || !MUTATION_PRESETS[archetype]) return false;
    ent.traits = mutateTraits(ent.persona.traits, archetype, strength);
    ent.archetype = archetype;
    ent.mutation = { archetype, until: this.t + durationSec, strength };
    ent.emotions.setTraits(ent.traits);
    ent.pendingSpeak = this.better(ent.pendingSpeak, { situation: "mutation", force: true, at: this.t });
    ent.dirty = true;
    return true;
  }

  // ------------------------------------------------------------------ шаг

  /** Шаг Системы A на dt игровых секунд (вне тика). */
  update(dt) {
    const t0 = performance.now();
    this.t += dt;
    const states = {};
    for (const ent of this.entities.values()) {
      this.step(ent, dt);
      states[ent.id] = ent.state;
    }
    this.snap = Object.freeze({ version: ++this.version, t: this.t, states: Object.freeze(states) });
    this.updateMs.push(performance.now() - t0);
    if (this.updateMs.length > 2048) this.updateMs.splice(0, 1024);
    return this.snap;
  }

  step(ent, dt) {
    if (ent.llmPending && !ent.llmLate && this.now() - ent.llmLastAt >= this.llmDeadlineMs) {
      ent.llmLate = true;
      this.counters.llmLate++;
      this.emit(ent, ent.llmFallback, "fallback");
    }
    if (ent.mutation && this.t >= ent.mutation.until) {
      ent.mutation = null;
      ent.traits = ent.persona.traits;
      ent.archetype = ent.persona.archetype;
      ent.emotions.setTraits(ent.traits);
      ent.lastCardT = -Infinity;
      ent.dirty = true;
    }
    let speak = ent.pendingSpeak && this.t - ent.pendingSpeak.at <= 3 ? ent.pendingSpeak : null;
    ent.pendingSpeak = null;
    for (const ev of ent.inbox) {
      ent.events++;
      ent.emotions.apply(ev.type, ev.e);
      ent.memory.record(ev.type, ev.e, this.t);
      this.applyContext(ent, ev);
      const text = EVENT_TEXT[ev.type];
      if (text) {
        ent.recent.push(text);
        if (ent.recent.length > 3) ent.recent.shift();
      }
      const situation = this.situationOf(ent, ev);
      if (situation && this.wantsToSpeak(ent, situation)) speak = this.better(speak, { situation, tactic: ev.e?.tactic ?? null, at: this.t });
    }
    ent.inbox.length = 0;
    ent.emotions.decay(dt);
    if (ent.ctx.cheeseUntil != null && this.t >= ent.ctx.cheeseUntil) {
      ent.ctx.cheese = null;
      ent.ctx.cheeseUntil = null;
    }
    const v = ent.traits.vengefulness;
    const top = ent.memory.top(this.t, v);
    const grudge = top?.level ?? 0;
    const suggested = ent.suggestedUntil > this.t ? ent.suggested : null;
    const prevIntent = ent.intent;
    ent.intent = chooseIntent(ent.traits, ent.emotions, { ...ent.ctx, grudge, archetype: ent.archetype }, ent.intent, suggested);
    if (ent.intent === "revenge" && prevIntent !== "revenge" && ent.ctx.targetKnown) speak = this.better(speak, { situation: "revenge", at: this.t });
    ent.grudge = top;
    ent.state = personaState(ent.traits, ent.emotions, { intent: ent.intent, grudge });

    const quiet = this.t - ent.lastLineT;
    const silent = this.t - Math.max(ent.lastLineT, ent.bornT);
    if (!speak && ent.ctx.targetKnown && silent >= this.idleSec * (1.3 - 0.6 * this.talk(ent))) speak = { situation: "idle", at: this.t };
    if (speak && (speak.force || quiet >= this.lineCooldownSec) && this.t - this.lastAnyLineT >= this.globalLineGapSec) {
      this.speak(ent, speak);
      return;
    }
    if (speak && speak.situation !== "idle" && SPEAK[speak.situation][0] >= 6) ent.pendingSpeak = speak;
    const dom = ent.emotions.dominant();
    if ((ent.dirty || dom !== ent.lastDominant || ent.intent !== ent.lastIntent) && this.t - ent.lastCardT >= 1) this.emit(ent, null, "card");
  }

  applyContext(ent, ev) {
    const e = ev.e ?? {};
    switch (ev.type) {
      case "hurt":
        if (typeof e.hpFrac === "number") ent.ctx.hpFrac = e.hpFrac;
        break;
      case "cheese_detected":
        ent.ctx.cheese = e.tactic ?? "unknown";
        ent.ctx.cheeseUntil = this.t + 15;
        break;
      case "counter_worked":
        ent.ctx.cheese = null;
        ent.ctx.cheeseUntil = null;
        break;
      case "player_hidden":
        ent.ctx.targetVisible = false;
        break;
      default:
        break;
    }
  }

  situationOf(ent, ev) {
    if (ev.type === "topic_seen") {
      const topic = ev.e?.topic;
      const p = ent.persona;
      if (p.fears.includes(topic)) return "topic_fear";
      if (p.hates.includes(topic)) return "topic_hate";
      if (p.likes.includes(topic)) return "topic_like";
      return null;
    }
    return SPEAK[ev.type] ? ev.type : null;
  }

  /** Разговорчивость 0..1: азарт и командность. */
  talk(ent) {
    return 0.5 * ent.traits.thrill + 0.5 * ent.traits.teamwork;
  }

  /** Детерминированное решение «заговорить» с вероятностью SPEAK × разговорчивость. */
  wantsToSpeak(ent, situation) {
    if (SPEAK[situation][0] >= 8) return true;
    const p = SPEAK[situation][1] * (0.6 + 0.8 * this.talk(ent));
    if (p >= 1) return true;
    return new Rng(hashSeed("speak", this.seed, ent.id, ent.events)).float() < p;
  }

  better(a, b) {
    if (!a) return b;
    return SPEAK[b.situation][0] > SPEAK[a.situation][0] ? b : a;
  }

  // ------------------------------------------------------------------ реплики

  speak(ent, s) {
    ent.n++;
    ent.lastLineT = this.t;
    this.lastAnyLineT = this.t;
    const dom = ent.emotions.dominant();
    const fb = fallbackLine({
      persona: ent.name === ent.persona.name ? ent.persona : { ...ent.persona, name: ent.name },
      situation: s.situation,
      emotion: dom,
      intent: ent.intent,
      tactic: s.tactic ?? ent.ctx.cheese,
      player: this.player,
      archetypeTitle: ARCHETYPE_TITLES[ent.archetype],
      n: ent.n,
      lastLine: ent.lastLine,
      lastThought: ent.lastThought,
    });
    const nowMs = this.now();
    const llm = this.llm;
    const can = llm && !ent.llmPending && nowMs - ent.llmLastAt >= this.llmIntervalMs && (typeof llm.ready !== "function" || llm.ready());
    if (!can) {
      if (llm && !ent.llmPending) this.counters.llmRejected++;
      this.emit(ent, fb, "fallback");
      return;
    }
    ent.llmPending = true;
    ent.llmLastAt = nowMs;
    ent.llmFallback = fb;
    ent.llmLate = false;
    this.counters.llmRequests++;
    const user = buildUserPrompt({
      persona: { ...ent.persona, name: ent.name },
      traits: ent.traits,
      archetype: ent.archetype,
      emotions: ent.emotions.values(),
      intent: ent.intent,
      situation: s.situation,
      tactic: s.tactic ?? ent.ctx.cheese,
      player: this.player,
      grudge: ent.grudge ? { level: ent.grudge.level, tactic: ent.memory.favoriteTactic(ent.grudge.id) } : null,
      recent: ent.recent,
      lastLine: ent.lastLine,
    });
    const done = (r) => {
      ent.llmPending = false;
      if (ent.gone) return;
      const late = ent.llmLate;
      const parsed = r?.ok ? parseReply(r.text, { lastLine: ent.lastLine }) : null;
      if (!parsed) {
        if (r?.ok) this.counters.llmInvalid++;
        if (!late) this.emit(ent, fb, "fallback");
        return;
      }
      if (parsed.intent) {
        ent.suggested = parsed.intent;
        ent.suggestedUntil = this.t + this.suggestionSec;
      }
      if (late) {
        // реплика уже прозвучала (фолбэк); поздний ответ — только мысль на карточке
        if (parsed.thought) {
          ent.lastThought = parsed.thought;
          this.counters.llmThoughts++;
          this.emit(ent, null, "card");
        }
        return;
      }
      this.emit(ent, { line: parsed.line, thought: parsed.thought ?? fb.thought }, "llm");
    };
    let pending;
    try {
      pending = Promise.resolve(llm.complete({ system: SYSTEM_PROMPT, user }));
    } catch {
      pending = Promise.resolve(null);
    }
    pending.then(done, () => done(null));
  }

  emit(ent, said, source) {
    const dom = ent.emotions.dominant();
    ent.lastDominant = dom;
    ent.lastIntent = ent.intent;
    ent.lastCardT = this.t;
    ent.dirty = false;
    if (said) {
      ent.lastLine = said.line;
      ent.lastThought = said.thought;
      this.counters.lines++;
      this.counters[source === "llm" ? "llmLines" : "fallback"]++;
    } else this.counters.cards++;
    const app = toAppCharacterFields({ ...ent.persona, name: ent.name }, ent.traits);
    this.outbox.push({
      entityId: ent.id,
      name: ent.name,
      kind: ent.persona.kind,
      archetype: ent.archetype,
      archetypeTitle: ARCHETYPE_TITLES[ent.archetype],
      traits: { ...ent.traits },
      appTraits: app.traits,
      likes: [...ent.persona.likes],
      hates: [...ent.persona.hates],
      fears: [...ent.persona.fears],
      emotion: dom,
      emotionTitle: EMOTION_TITLES[dom],
      emotions: ent.emotions.values(),
      intent: ent.intent,
      intentTitle: INTENT_TITLES[ent.intent],
      thought: ent.lastThought,
      line: said ? said.line : null,
      source: said ? source : "card",
      t: +this.t.toFixed(3),
    });
    if (this.outbox.length > MAX_OUTBOX) {
      this.counters.dropped += this.outbox.length - MAX_OUTBOX;
      this.outbox.splice(0, this.outbox.length - MAX_OUTBOX);
    }
  }

  // ------------------------------------------------------------------ чтение

  /** Текущий снимок для тика: {version, t, states}; states[id] — PersonaState. */
  snapshot() {
    return this.snap;
  }

  /** PersonaState сущности из текущего снимка или нейтральный. */
  stateOf(id) {
    return this.snap.states[String(id)] ?? NEUTRAL_STATE;
  }

  /** Сообщения persona.update (Bridge Protocol v1) с прошлого вызова. */
  drainUpdates() {
    const out = this.outbox;
    this.outbox = [];
    return out;
  }

  /** Карточка для оверлея: «Имя • Эмоция • Любит/Ненавидит • Текущая мысль». */
  card(id) {
    const ent = this.entities.get(String(id));
    if (!ent) return null;
    const dom = ent.emotions.dominant();
    return {
      entityId: ent.id,
      name: ent.name,
      kind: ent.persona.kind,
      archetypeTitle: ARCHETYPE_TITLES[ent.archetype],
      emotion: dom,
      emotionTitle: EMOTION_TITLES[dom],
      likes: [...ent.persona.likes],
      hates: [...ent.persona.hates],
      thought: ent.lastThought,
      line: ent.lastLine,
      intentTitle: INTENT_TITLES[ent.intent],
    };
  }

  stats() {
    const u = this.updateMs;
    return {
      entities: this.entities.size,
      t: +this.t.toFixed(3),
      ...this.counters,
      updateMs: u.length ? { p50: +percentile(u, 50).toFixed(4), p99: +percentile(u, 99).toFixed(4), max: +Math.max(...u).toFixed(4), n: u.length } : null,
      llm: typeof this.llm?.stats === "function" ? this.llm.stats() : null,
    };
  }

  // ------------------------------------------------------------------ сохранение (немезиды, перезапуск)

  exportEntity(id) {
    const ent = this.entities.get(String(id));
    if (!ent) return null;
    return {
      id: ent.id,
      kind: ent.persona.kind,
      name: ent.name,
      emotions: ent.emotions.values(),
      memory: ent.memory.toJSON(),
      intent: ent.intent,
      n: ent.n,
      lastLine: ent.lastLine,
      mutation: ent.mutation ? { archetype: ent.mutation.archetype, left: Math.max(0, ent.mutation.until - this.t), strength: ent.mutation.strength } : null,
      ...(ent.overrides ? { traits: { ...ent.overrides } } : {}),
    };
  }

  /** Восстанавливает сущность (личность заново из seed + id и переопределений черт, остальное из записи). */
  importEntity(rec) {
    this.unregister(rec.id);
    this.register({ id: rec.id, kind: rec.kind, name: rec.name, traits: rec.traits ?? null });
    const ent = this.entities.get(String(rec.id));
    ent.inbox.length = 0;
    ent.emotions.restore(rec.emotions);
    ent.memory = GrudgeMemory.fromJSON(rec.memory);
    ent.intent = rec.intent ?? "none";
    ent.n = rec.n ?? 0;
    ent.lastLine = rec.lastLine ?? null;
    if (rec.mutation && rec.mutation.left > 0) this.mutate(rec.id, rec.mutation.archetype, { durationSec: rec.mutation.left, strength: rec.mutation.strength });
    ent.pendingSpeak = null;
    return ent.persona;
  }

  toJSON() {
    return { v: 1, seed: this.seed, t: this.t, player: this.player, entities: [...this.entities.keys()].map((id) => this.exportEntity(id)) };
  }

  static fromJSON(json, opts = {}) {
    if (json?.v !== 1) throw new Error("CharacterEngine.fromJSON: неизвестная версия");
    const e = new CharacterEngine({ ...opts, seed: json.seed, player: json.player });
    e.t = json.t ?? 0;
    for (const rec of json.entities ?? []) e.importEntity(rec);
    return e;
  }
}
