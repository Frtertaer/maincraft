/**
 * Часы с фиксированным шагом: логика идёт ровно с частотой hz (20 Гц, как тики Minecraft),
 * рендер получает alpha ∈ [0, 1) для интерполяции между двумя последними тиками.
 */
export class FixedStepClock {
  constructor({ hz = 20, maxStepsPerFrame = 5 } = {}) {
    this.stepMs = 1000 / hz;
    this.maxSteps = maxStepsPerFrame;
    this.acc = 0;
    this.tick = 0;
    this.skippedMs = 0;
  }

  /**
   * Продвинуть время на dtMs и вызвать step(tick) нужное число раз.
   * Возвращает alpha для интерполяции рендера.
   */
  advance(dtMs, step) {
    this.acc += dtMs;
    let n = 0;
    while (this.acc >= this.stepMs && n < this.maxSteps) {
      step(this.tick++);
      this.acc -= this.stepMs;
      n++;
    }
    if (n === this.maxSteps && this.acc >= this.stepMs) {
      // Защита от «спирали смерти»: лишнее время отбрасываем и учитываем.
      const extra = this.acc - (this.acc % this.stepMs);
      this.skippedMs += extra;
      this.acc -= extra;
    }
    return this.acc / this.stepMs;
  }
}
