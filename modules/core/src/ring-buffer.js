/**
 * Кольцевые буферы фиксированной ёмкости: запись O(1) без аллокаций, старые элементы вытесняются.
 */

/** Дописать в обычный массив-журнал и оставить последние keep записей: журнал не растёт весь стрим. */
export function pushCapped(arr, v, keep) {
  arr.push(v);
  if (arr.length > keep) arr.splice(0, arr.length - keep);
}

export class RingBuffer {
  constructor(capacity) {
    if (!(capacity > 0)) throw new RangeError("capacity должна быть > 0");
    this.capacity = capacity;
    this.items = new Array(capacity);
    this.head = 0; // индекс следующей записи
    this.size = 0;
    this.total = 0; // сколько элементов записано за всё время (номер последовательности)
  }

  push(item) {
    this.items[this.head] = item;
    this.head = (this.head + 1) % this.capacity;
    if (this.size < this.capacity) this.size++;
    this.total++;
    return item;
  }

  /** i = 0 — самый старый из хранящихся, size-1 — самый новый. */
  at(i) {
    if (i < 0 || i >= this.size) return undefined;
    return this.items[(this.head - this.size + i + this.capacity) % this.capacity];
  }

  last(k = 0) {
    return this.at(this.size - 1 - k);
  }

  clear() {
    this.head = 0;
    this.size = 0;
  }

  toArray() {
    const out = new Array(this.size);
    for (let i = 0; i < this.size; i++) out[i] = this.at(i);
    return out;
  }

  *[Symbol.iterator]() {
    for (let i = 0; i < this.size; i++) yield this.at(i);
  }
}

/** Числовой кольцевой буфер на Float64Array: для времён кадров, тиков и т.п. */
export class NumberRing {
  constructor(capacity) {
    if (!(capacity > 0)) throw new RangeError("capacity должна быть > 0");
    this.capacity = capacity;
    this.data = new Float64Array(capacity);
    this.head = 0;
    this.size = 0;
    this.total = 0;
  }

  push(v) {
    this.data[this.head] = v;
    this.head = (this.head + 1) % this.capacity;
    if (this.size < this.capacity) this.size++;
    this.total++;
  }

  at(i) {
    return this.data[(this.head - this.size + i + this.capacity) % this.capacity];
  }

  clear() {
    this.head = 0;
    this.size = 0;
  }

  /** Копия хранящихся значений (от старых к новым) в переданный или новый массив. */
  copyTo(out = new Float64Array(this.size)) {
    for (let i = 0; i < this.size; i++) out[i] = this.at(i);
    return out;
  }
}
