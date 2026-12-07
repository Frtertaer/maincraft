/**
 * Вибрации для слушателя-Вардена (VibrationSystem 1.21.1).
 *
 * 1. Событие (тип, позиция, источник, затронутый блок) проходит фильтр isValidVibration:
 *    подкрадывание глушит события из ignore_vibrations_sneaking, блок из dampens_vibrations (шерсть) глушит всё,
 *    что его затрагивает (шаг и приземление на шерсть, установка и ломание шерсти).
 * 2. Слушатель слышит в радиусе 16 от глаз; Warden.canReceiveVibration: нет кулдауна (40 тиков после
 *    принятой вибрации), Варден не появляется и не закапывается, источник-сущность можно атаковать.
 * 3. Перекрытие: отрезок между центрами клеток источника и слушателя проходит через шерсть.
 * 4. Пока одна вибрация «летит», новые не принимаются. Из событий одного тика выбирается ближайшее
 *    (при равенстве — с большей частотой). Выбор происходит в следующем тике, полёт floor(расстояние) тиков,
 *    приём на тике T + max(1, floor(d)).
 */
import { WARDEN, IGNORED_WHEN_SNEAKING } from "./mechanics.js";
import { BLOCKS } from "./voxel.js";

/** VibrationSystem.getGameEventFrequency — для разрешения равных расстояний. */
export const EVENT_FREQUENCY = Object.freeze({
  step: 1,
  swim: 1,
  projectile_land: 2,
  hit_ground: 2,
  item_interact_finish: 3,
  projectile_shoot: 3,
  equip: 5,
  entity_damage: 7,
  drink: 8,
  eat: 8,
  block_destroy: 12,
  block_place: 13,
});

export class VibrationListener {
  constructor() {
    this.candidate = null; // {event, distance, tick}
    this.current = null; // летящая вибрация
    this.travel = 0;
    this.cooldownUntil = -1; // VIBRATION_COOLDOWN
    this.heard = 0;
    this.filtered = { sneaking: 0, dampened: 0, occluded: 0, range: 0, busy: 0 };
  }

  /**
   * Попытка услышать событие. event: {type, x, y, z, source: 'player'|'projectile'|null, sneaking, affectedBlock, owner}.
   * listener: {x, y, z} (глаза Вардена), canHear: bool (не появляется, не закапывается, жив).
   */
  offer(world, event, ex, ey, ez, canHear, tick) {
    if (!canHear) return false;
    if (event.sneaking && IGNORED_WHEN_SNEAKING.has(event.type)) {
      this.filtered.sneaking++;
      return false;
    }
    if (event.affectedBlock !== undefined && event.affectedBlock !== null && BLOCKS[event.affectedBlock].dampens) {
      this.filtered.dampened++;
      return false;
    }
    const dx = event.x - ex;
    const dy = event.y - ey;
    const dz = event.z - ez;
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 > WARDEN.listenerRadius * WARDEN.listenerRadius) {
      this.filtered.range++;
      return false;
    }
    if (this.current !== null || tick < this.cooldownUntil) {
      this.filtered.busy++;
      return false;
    }
    if (world.vibrationOccluded(event.x, event.y, event.z, ex, ey, ez)) {
      this.filtered.occluded++;
      return false;
    }
    const distance = Math.sqrt(d2);
    const c = this.candidate;
    let replace = c === null;
    if (c !== null && c.tick === tick) {
      if (distance < c.distance) replace = true;
      else if (distance === c.distance) replace = (EVENT_FREQUENCY[event.type] ?? 0) > (EVENT_FREQUENCY[c.event.type] ?? 0);
    }
    if (replace) this.candidate = { event, distance, tick };
    return replace;
  }

  /**
   * VibrationSystem.Ticker.tick. Возвращает принятую вибрацию {event, distance} или null.
   * При приёме Warden.onReceiveVibration проверяет только, что Варден жив (alive).
   */
  tick(tick, alive) {
    if (this.current === null && this.candidate !== null && this.candidate.tick < tick) {
      this.current = this.candidate;
      this.travel = Math.floor(this.candidate.distance);
      this.candidate = null;
    }
    if (this.current === null) return null;
    this.travel--;
    if (this.travel > 0) return null;
    const v = this.current;
    this.current = null;
    if (!alive) return null;
    this.cooldownUntil = tick + WARDEN.vibrationCooldown;
    this.heard++;
    return v;
  }

  clear() {
    this.candidate = null;
    this.current = null;
    this.travel = 0;
  }
}
