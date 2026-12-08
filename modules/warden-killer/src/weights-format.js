/**
 * Формат весов тактики без Node: разбор и сборка. Его берут и Node (weights.js — загрузка файла), и браузер
 * (Web Worker тренера в приложении).
 */
import { PARAM_SPACE, DEFAULT_PARAMS } from "./controller.js";
import { clampParams } from "./learn.js";

export const WEIGHTS_FORMAT = "warden-tactics/1";

/**
 * Разобрать объект весов → параметры контроллера.
 * @returns {{params: object, ignored: string[]}} ignored — ключи, которых нет в PARAM_SPACE
 */
export function parseWeights(obj) {
  if (!obj || typeof obj !== "object" || obj.format !== WEIGHTS_FORMAT) throw new Error(`веса: ожидается format "${WEIGHTS_FORMAT}"`);
  if (!obj.params || typeof obj.params !== "object") throw new Error("веса: нет объекта params");
  const ignored = [];
  for (const [k, v] of Object.entries(obj.params)) {
    if (!(k in PARAM_SPACE)) {
      ignored.push(k);
      continue;
    }
    if (typeof v !== "number" || !Number.isFinite(v)) throw new Error(`веса: ${k} — не конечное число`);
  }
  return { params: clampParams({ ...DEFAULT_PARAMS, ...obj.params }), ignored };
}

/** Собрать объект весов для записи. */
export function makeWeights(params, meta = {}) {
  return { format: WEIGHTS_FORMAT, ...meta, params: clampParams(params) };
}
