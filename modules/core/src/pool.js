/**
 * Пул объектов для горячих циклов: повторное использование вместо new, чтобы не провоцировать GC-паузы.
 */
export class ObjectPool {
  /**
   * @param {() => T} create фабрика нового объекта
   * @param {(obj: T) => void} [reset] сброс состояния при возврате в пул
   * @param {number} [prealloc] сколько объектов создать заранее
   * @template T
   */
  constructor(create, reset = null, prealloc = 0) {
    this.create = create;
    this.reset = reset;
    this.free = [];
    this.created = 0;
    this.inUse = 0;
    for (let i = 0; i < prealloc; i++) {
      this.free.push(create());
      this.created++;
    }
  }

  acquire() {
    this.inUse++;
    if (this.free.length) return this.free.pop();
    this.created++;
    return this.create();
  }

  release(obj) {
    if (this.reset) this.reset(obj);
    this.inUse--;
    this.free.push(obj);
  }

  /** Вернуть сразу массив объектов (например, все временные векторы кадра). */
  releaseAll(list) {
    for (let i = 0; i < list.length; i++) this.release(list[i]);
    list.length = 0;
  }
}
