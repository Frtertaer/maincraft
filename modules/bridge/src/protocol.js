/**
 * Bridge Protocol v1 (docs/CLOUD_ARCHITECTURE.md, раздел 5): конверт, каналы, роли, пределы, сущности мира.
 * Модуль без зависимостей от Node: работает и в браузере (оверлей, приложение), и на сервере.
 *
 * Конверт: { v: 1, t: "канал.событие", seq, tick, ts, d }. batch: { v: 1, t: "batch", seq, tick, ts, d: [конверты] }.
 * seq — монотонный номер сообщения сервера; у batch — seq его последнего сообщения.
 */

export const PROTO = "mc-bridge/1";
export const VERSION = 1;

export const LIMITS = Object.freeze({
  maxFrameBytes: 64 * 1024, // один кадр WebSocket (UTF-8), keyframe режется на части
  resumeWindow: 2048, // сообщений на канал хранится для resume
  keyframeEveryTicks: 100, // 5 с при 20 TPS
  backpressureBytes: 256 * 1024, // неотправленных байт у клиента: выше — без world.delta до keyframe
  pingEveryMs: 5000,
  timeoutMs: 15000, // нет ни одного сообщения столько — разрыв
  helloTimeoutMs: 5000,
  connectTimeoutMs: 10000, // клиент: сокет не открылся за столько — разрыв и переподключение
  backoffMinMs: 500,
  backoffMaxMs: 8000,
  tokenMaxTtlSec: 24 * 3600,
  longTokenMaxTtlSec: 366 * 24 * 3600, // долгий токен оверлея show-сервиса (с jti, отзывается); плагин его не принимает
  controlPerSec: 2, // control.chaos от одного клиента
  controlTimeoutMs: 5000, // хост не ответил — ack {ok:false, reason:"timeout"}
  requestIdMax: 64,
  recentRequests: 256, // повтор requestId из последних N — тот же ack без повторного исполнения
  maxErrors: 10, // испорченных сообщений до разрыва
});

/** Коды закрытия соединения (диапазон приложения 4000–4999). */
export const CLOSE = Object.freeze({
  normal: 1000,
  goingAway: 1001,
  protocol: 4400, // нет hello, испорченный hello, слишком много испорченных сообщений
  unauthorized: 4401, // токен не прошёл
  timeout: 4408, // нет hello вовремя или клиент замолчал
});

export const CHANNELS = Object.freeze(["world", "bot", "warden", "director", "persona", "chaos", "telemetry", "mode", "donation", "control"]);

/** Режимы сервера: clean — честный забег (только телеметрия и оверлей), show — шоу (Директор, воздействия, донаты). */
export const MODES = Object.freeze(["clean", "show"]);
/** По умолчанию clean: после перезапуска сервер ничего не меняет в мире, пока владелец не включит show. */
export const MODE_DEFAULT = "clean";
/** Команды, которые в clean отклоняются (clean_mode) до любого обработчика. */
export const GATED = Object.freeze(["control.chaos", "control.director"]);

/** Подпись режима для индикатора. */
export function modeLabel(mode) {
  return mode === "show" ? "SHOW MODE" : "CLEAN RUN";
}

/** Тип сообщения сервера → канал. Сообщения сессии (welcome, pong, error) приходят всем. */
export const SERVER_TYPES = Object.freeze({
  "world.keyframe": "world",
  "world.delta": "world",
  "bot.status": "bot",
  "warden.state": "warden",
  "director.state": "director",
  "persona.update": "persona",
  "chaos.event": "chaos",
  "telemetry.server": "telemetry",
  "mode.state": "mode",
  "donation.event": "donation", // донаты публикует show-сервис (очередь донатов), не плагин
  "donation.text": "donation", // текст доната после модерации (M15): позже карточки, после задержки озвучки
  "control.ack": "control",
});
export const SESSION_TYPES = Object.freeze(["welcome", "pong", "error"]);
export const CLIENT_TYPES = Object.freeze(["hello", "ping", "control.chaos", "control.director", "control.bot", "control.mode"]);

/**
 * Роли: что можно читать и какие control.* отправлять. overlay только читает; app управляет шоу (воздействия,
 * Директор, бот) — такой токен получает сайт; operator — то же и смена режима clean ↔ show: только консоль владельца
 * (приложение, show-сервис наверх к плагину). tool читает всё (диагностика, бенчмарки), ничего не отправляет.
 * Токен сайта (app) не включает SHOW MODE: режим меняет только владелец.
 * moderator — модератор текстов зрителей (M15): только show-сервис, REST /api/v1/moderation (очередь, выпустить,
 * снять, стоп-лист); по мосту видит лишь донаты, ничего не отправляет. Плагин этой роли не знает: такой токен мост
 * плагина отклонит (bad_role), даже подписанный его секретом.
 */
const APP_WRITE = Object.freeze(["control.chaos", "control.director", "control.bot"]);
export const ROLES = Object.freeze({
  overlay: Object.freeze({ read: Object.freeze(["world", "bot", "warden", "director", "persona", "chaos", "mode", "donation"]), write: Object.freeze([]) }),
  app: Object.freeze({ read: CHANNELS, write: APP_WRITE }),
  operator: Object.freeze({ read: CHANNELS, write: Object.freeze([...APP_WRITE, "control.mode"]) }),
  tool: Object.freeze({ read: CHANNELS, write: Object.freeze([]) }),
  moderator: Object.freeze({ read: Object.freeze(["mode", "donation"]), write: Object.freeze([]) }),
});

/**
 * Роль протокола? Только собственные ключи ROLES: «toString» и «__proto__» есть у любого объекта через прототип, но
 * ролями не являются (так же проверяют мост на Rust и плагин).
 */
export function isRole(role) {
  return typeof role === "string" && Object.hasOwn(ROLES, role);
}

export class ProtocolError extends Error {
  constructor(code, message) {
    super(message ?? code);
    this.code = code;
  }
}

const TYPE_RE = /^[a-z]+(\.[a-z]+)?$/;

/** Канал типа сообщения сервера; null для сообщений сессии и batch. */
export function channelOf(t) {
  return SERVER_TYPES[t] ?? null;
}

/** Каналы, которые клиент получит: пересечение want с правом роли (control.ack — только тем, кто пишет). */
export function grantedChannels(role, want) {
  if (!isRole(role)) return [];
  const r = ROLES[role];
  const asked = Array.isArray(want) && want.length ? want : r.read;
  const out = [];
  for (const ch of CHANNELS) {
    if (!asked.includes(ch) || !r.read.includes(ch)) continue;
    if (ch === "control" && !r.write.length) continue;
    out.push(ch);
  }
  return out;
}

export function canWrite(role, t) {
  return isRole(role) && ROLES[role].write.includes(t);
}

/** Конверт сообщения сервера. */
export function envelope(t, d, seq, tick, ts) {
  return { v: VERSION, t, seq, tick, ts, d };
}

export function encode(msg) {
  return JSON.stringify(msg);
}

/** Батч из уже закодированных сообщений: строки склеиваются без повторного JSON.stringify. */
export function encodeBatch(encoded, seq, tick, ts) {
  return `{"v":${VERSION},"t":"batch","seq":${seq},"tick":${tick},"ts":${ts},"d":[${encoded.join(",")}]}`;
}

/** Байт в UTF-8 (для предела кадра) без TextEncoder-аллокаций на ASCII. */
export function utf8Length(s) {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
      n += 4;
      i++;
    } else n += 3;
  }
  return n;
}

/**
 * Разбор входящего текста. Бросает ProtocolError: bad_json, bad_envelope, bad_version, bad_type.
 * batch разворачивать вызывающему (только сервер шлёт batch).
 */
export function decode(text) {
  let m;
  try {
    m = JSON.parse(text);
  } catch {
    throw new ProtocolError("bad_json");
  }
  if (!m || typeof m !== "object" || Array.isArray(m)) throw new ProtocolError("bad_envelope");
  if (m.v !== VERSION) throw new ProtocolError("bad_version", `версия ${m.v}, ожидалась ${VERSION}`);
  if (typeof m.t !== "string" || !TYPE_RE.test(m.t)) throw new ProtocolError("bad_type");
  if (m.t === "batch") {
    if (!Array.isArray(m.d)) throw new ProtocolError("bad_envelope", "batch.d должен быть массивом");
  } else if (m.d === undefined || m.d === null || typeof m.d !== "object" || Array.isArray(m.d)) {
    throw new ProtocolError("bad_envelope", "d должен быть объектом");
  }
  return m;
}

/** Батч → сообщения по порядку (одиночное сообщение — массив из него самого). */
export function unpack(m) {
  return m.t === "batch" ? m.d : [m];
}

// ---------------------------------------------------------------------------------------------------------------
// Сущности мира: {id, type, x, y, z, yaw, hp, maxHp, flags}. Координаты в блоках с 2 знаками, угол в градусах.

export const ENTITY_FIELDS = Object.freeze(["type", "x", "y", "z", "yaw", "hp", "maxHp", "flags"]);
/** Пометки сущности (как в снапшоте оверлея); director — моб живого Директора (control.director, M10). */
export const FLAGS = Object.freeze({ near: 1, chaos: 2, nemesis: 4, hunting: 8, director: 16 });

// + 0 превращает -0 в 0: JSON всё равно отдаёт 0, и состояние сервера должно совпадать с клиентским
const q2 = (v) => Math.round(v * 100) / 100 + 0;
const q1 = (v) => Math.round(v * 10) / 10 + 0;

/** Сущность в виде протокола: округление координат, угла и здоровья. */
export function quantizeEntity(e) {
  return {
    id: e.id,
    type: String(e.type),
    x: q2(e.x),
    y: q2(e.y),
    z: q2(e.z),
    yaw: q1(e.yaw ?? 0),
    hp: q1(e.hp ?? 0),
    maxHp: q1(e.maxHp ?? e.hp ?? 0),
    flags: (e.flags ?? 0) | 0,
  };
}

/** Изменившиеся поля (абсолютные значения: повторное применение безопасно) или null. */
export function entityDelta(prev, next) {
  if (!prev) return { ...next };
  let out = null;
  for (const f of ENTITY_FIELDS) {
    if (prev[f] !== next[f]) {
      out ??= { id: next.id };
      out[f] = next[f];
    }
  }
  return out;
}

/**
 * Следит за миром на стороне сервера: из полного списка сущностей тика делает delta (изменившиеся поля и gone)
 * и хранит текущее состояние для keyframe.
 */
export class WorldTracker {
  constructor() {
    this.entities = new Map();
  }

  /** @returns {{entities: object[], gone: number[]} | null} null — ничего не изменилось */
  update(list) {
    const seen = new Set();
    const changed = [];
    for (const raw of list) {
      const e = quantizeEntity(raw);
      seen.add(e.id);
      const d = entityDelta(this.entities.get(e.id), e);
      if (d) changed.push(d);
      this.entities.set(e.id, e);
    }
    const gone = [];
    for (const id of this.entities.keys()) {
      if (!seen.has(id)) gone.push(id);
    }
    for (const id of gone) this.entities.delete(id);
    if (!changed.length && !gone.length) return null;
    return { entities: changed, gone };
  }

  list() {
    return [...this.entities.values()];
  }
}

/**
 * keyframe → части, каждая с конвертом не больше maxBytes. d части: {kf, part, parts, entities}.
 * overhead — запас на конверт (v, t, seq, tick, ts и поля части).
 */
export function splitKeyframe(entities, kf, maxBytes = LIMITS.maxFrameBytes, overhead = 256) {
  const budget = maxBytes - overhead;
  const parts = [];
  let cur = [];
  let size = 2;
  for (const e of entities) {
    const n = utf8Length(JSON.stringify(e)) + 1;
    if (n > budget) throw new ProtocolError("entity_too_big", `сущность ${e.id}: ${n} байт`);
    if (cur.length && size + n > budget) {
      parts.push(cur);
      cur = [];
      size = 2;
    }
    cur.push(e);
    size += n;
  }
  parts.push(cur);
  return parts.map((list, part) => ({ kf, part, parts: parts.length, entities: list }));
}

/**
 * Состояние мира на стороне клиента: keyframe по частям, затем delta.
 * Части keyframe копятся отдельно и подменяют мир, когда пришла последняя.
 */
export class WorldState {
  constructor() {
    this.entities = new Map();
    this.tick = 0;
    this.pending = null; // {kf, next: Map, got}
    this.keyframes = 0;
    this.deltas = 0;
    this.ready = false; // был хотя бы один полный keyframe
  }

  applyKeyframe(d, tick) {
    if (d.part === 0 || !this.pending || this.pending.kf !== d.kf) this.pending = { kf: d.kf, next: new Map(), got: 0 };
    if (this.pending.got !== d.part) {
      // часть потерялась — ждём следующий keyframe
      this.pending = null;
      return false;
    }
    for (const e of d.entities) this.pending.next.set(e.id, { ...e });
    this.pending.got++;
    if (this.pending.got === d.parts) {
      this.entities = this.pending.next;
      this.pending = null;
      this.keyframes++;
      this.ready = true;
      if (tick !== undefined) this.tick = tick;
      return true;
    }
    return false;
  }

  applyDelta(d, tick) {
    if (!this.ready) return false; // до первого keyframe delta не к чему применять
    for (const e of d.entities ?? []) {
      const cur = this.entities.get(e.id);
      if (cur) Object.assign(cur, e);
      else this.entities.set(e.id, { ...e });
    }
    for (const id of d.gone ?? []) this.entities.delete(id);
    this.deltas++;
    if (tick !== undefined) this.tick = tick;
    return true;
  }

  list() {
    return [...this.entities.values()];
  }
}
