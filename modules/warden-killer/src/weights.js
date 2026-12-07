/**
 * Веса тактики — обученные параметры контроллера (PARAM_SPACE) в JSON. Формат:
 *   { "format": "warden-tactics/1", "params": { имя: число, ... }, ...метаданные обучения }
 * Загрузка проверяет формат и числа; отсутствующие параметры берутся по умолчанию (пространство могло
 * вырасти), неизвестные отбрасываются, значения приводятся к диапазонам (clampParams).
 */
import { readFileSync } from "node:fs";
import { PARAM_SPACE, DEFAULT_PARAMS } from "./controller.js";
import { clampParams } from "./learn.js";

export const WEIGHTS_FORMAT = "warden-tactics/1";
/** Файл весов модуля (пишет scripts/bench/warden-train.mjs). */
export const DEFAULT_WEIGHTS_URL = new URL("../weights/warden-tactics.json", import.meta.url);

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

/**
 * Загрузить веса из файла (по умолчанию — веса модуля). Нет файла — null: вызывающий берёт DEFAULT_PARAMS.
 * @returns {{params: object, ignored: string[], meta: object} | null}
 */
export function loadWeights(path = DEFAULT_WEIGHTS_URL) {
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch (e) {
    if (e && e.code === "ENOENT") return null;
    throw e;
  }
  const obj = JSON.parse(text);
  const { params, ignored } = parseWeights(obj);
  const { format, params: _p, ...meta } = obj;
  void format;
  void _p;
  return { params, ignored, meta };
}
