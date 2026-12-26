/**
 * Мелкая арифметика, общая для модулей: одна реализация вместо копий в каждом файле.
 */

/** v в [lo, hi]; NaN проходит как есть (сравнения с NaN ложны). */
export const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

/** v в [0, 1]; NaN проходит как есть. */
export const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** v в [0, 1], а NaN — 0: для оценок, где NaN выключил бы сравнение лучших (Utility AI). ±Infinity — край. */
export const clamp01OrZero = (v) => (v < 0 ? 0 : v > 1 ? 1 : Number.isFinite(v) ? v : 0);
