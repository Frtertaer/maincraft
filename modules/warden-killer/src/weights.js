/**
 * Веса тактики — обученные параметры контроллера (PARAM_SPACE) в JSON. Формат:
 *   { "format": "warden-tactics/1", "params": { имя: число, ... }, ...метаданные обучения }
 * Загрузка проверяет формат и числа; отсутствующие параметры берутся по умолчанию (пространство могло
 * вырасти), неизвестные отбрасываются, значения приводятся к диапазонам (clampParams).
 */
import { readFileSync } from "node:fs";
import { parseWeights } from "./weights-format.js";

export { WEIGHTS_FORMAT, parseWeights, makeWeights } from "./weights-format.js";

/** Файл весов модуля (пишет scripts/bench/warden-train.mjs). */
export const DEFAULT_WEIGHTS_URL = new URL("../weights/warden-tactics.json", import.meta.url);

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
