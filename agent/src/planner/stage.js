/**
 * Stage-module contract for the utility planner.
 *
 * A stage is a plain object with:
 *   id: string
 *   goals: string[]
 *   canRun(ctx): boolean
 *   step(bot, ctx): Promise<StageResult>
 *   isDone(ctx): boolean
 *
 * step() never returns bare legacy progress booleans directly; it returns one
 * of the explicit statuses below. `acted` means real work was issued,
 * `waiting` means the stage correctly holds for a world event, `yielded`
 * means another reflex/owner temporarily has the body, `blocked` means the
 * stage cannot make progress inside its own contract, and `done` means its
 * terminal goal is satisfied.
 */
export const STAGE_STATUS = Object.freeze({
  ACTED: "acted",
  WAITING: "waiting",
  YIELDED: "yielded",
  BLOCKED: "blocked",
  DONE: "done",
});

const STATUS_SET = new Set(Object.values(STAGE_STATUS));

export function isStageStatus(value) {
  return STATUS_SET.has(value);
}

export function stageResult(status, message = "", extra = {}) {
  if (!isStageStatus(status)) throw new Error(`unknown stage status ${status}`);
  return { status, message: String(message || status), ...extra };
}

export function acted(message, extra = {}) {
  return stageResult(STAGE_STATUS.ACTED, message, extra);
}

export function waiting(message, extra = {}) {
  return stageResult(STAGE_STATUS.WAITING, message, extra);
}

export function yielded(message, extra = {}) {
  return stageResult(STAGE_STATUS.YIELDED, message, extra);
}

export function blocked(message, extra = {}) {
  return stageResult(STAGE_STATUS.BLOCKED, message, extra);
}

export function done(message, extra = {}) {
  return stageResult(STAGE_STATUS.DONE, message, extra);
}

export function isTerminalStatus(status) {
  return status === STAGE_STATUS.BLOCKED || status === STAGE_STATUS.DONE;
}

/**
 * Accepts a stage result and tolerates the legacy `{ ok, message }` shape at
 * module boundaries. Internally produced statuses always win; the fallback is
 * only an adapter convenience, never a second planning layer.
 */
export function normalizeStageResult(result, fallbackMessage = "empty stage result") {
  if (result && isStageStatus(result.status)) return result;
  if (result?.done === true) return done(result.message || fallbackMessage, result);
  if (result?.ok === false) return blocked(result.message || fallbackMessage, result);
  if (result && typeof result === "object") return acted(result.message || fallbackMessage, result);
  return blocked(fallbackMessage);
}

/**
 * Validates the small contract once at composition time. The returned object
 * is the same object (this is intentionally not a class hierarchy — stages
 * stay plain and testable).
 */
export function defineStage(module) {
  if (!module || typeof module !== "object") throw new Error("stage module must be an object");
  if (!module.id || typeof module.id !== "string") throw new Error("stage module needs an id");
  if (!Array.isArray(module.goals)) module.goals = [];
  for (const key of ["canRun", "step", "isDone"]) {
    if (typeof module[key] !== "function") throw new Error(`stage ${module.id} missing ${key}()`);
  }
  return module;
}

export function isStageModule(value) {
  try {
    defineStage(value);
    return true;
  } catch {
    return false;
  }
}

/** Convert a stage result to the shape the existing run loop logs. */
export function toProgressionResult(result, phase = "nether") {
  const r = normalizeStageResult(result);
  const out = {
    ok: r.status !== STAGE_STATUS.BLOCKED,
    phase: r.phase || phase,
    message: r.message || r.status,
    status: r.status,
  };
  if (r.milestone != null) out.milestone = r.milestone;
  if (r.telemetry != null) out.telemetry = r.telemetry;
  return out;
}

export const stageFactories = Object.freeze({
  acted,
  waiting,
  yielded,
  blocked,
  done,
  result: stageResult,
});
