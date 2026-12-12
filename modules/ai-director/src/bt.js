/**
 * Деревья поведения (BT) для исполнения выбранного Utility AI действия по тикам.
 *
 * Узлы не хранят состояния: деревья общие для всех мобов, а всё, что действие помнит между тиками
 * (точка засады, укрытие, фаза), лежит в доске конкретного мозга (ctx.bb). Последовательность и выбор —
 * реактивные: каждый тик условия перепроверяются с начала, поэтому мозг сразу замечает, что цель
 * подошла в зону удара или ушла.
 */
export const SUCCESS = 1;
export const FAILURE = 2;
export const RUNNING = 3;

let nextId = 0;

class Node {
  constructor(name) {
    this.id = nextId++;
    this.name = name;
  }
}

/** Последовательность: все дети по порядку, до первого FAILURE или RUNNING. */
export class Sequence extends Node {
  constructor(name, children) {
    super(name);
    this.children = children;
  }

  tick(ctx) {
    for (const c of this.children) {
      const s = c.tick(ctx);
      if (s !== SUCCESS) return s;
    }
    return SUCCESS;
  }
}

/** Выбор: первый ребёнок, который не провалился. */
export class Selector extends Node {
  constructor(name, children) {
    super(name);
    this.children = children;
  }

  tick(ctx) {
    for (const c of this.children) {
      const s = c.tick(ctx);
      if (s !== FAILURE) return s;
    }
    return FAILURE;
  }
}

/** Условие: предикат ctx → bool. */
export class Condition extends Node {
  constructor(name, fn) {
    super(name);
    this.fn = fn;
  }

  tick(ctx) {
    return this.fn(ctx) ? SUCCESS : FAILURE;
  }
}

/** Действие: функция ctx → статус (заполняет приказ ctx.order). */
export class Action extends Node {
  constructor(name, fn) {
    super(name);
    this.fn = fn;
  }

  tick(ctx) {
    const s = this.fn(ctx);
    if (ctx.trace) ctx.trace.push(this.name);
    return s;
  }
}

/** Инвертор: SUCCESS ↔ FAILURE, RUNNING без изменений. */
export class Inverter extends Node {
  constructor(name, child) {
    super(name);
    this.child = child;
  }

  tick(ctx) {
    const s = this.child.tick(ctx);
    return s === SUCCESS ? FAILURE : s === FAILURE ? SUCCESS : s;
  }
}

/** Переключатель по ключу: key(ctx) → ветка; без ветки — FAILURE или fallback. */
export class Switch extends Node {
  constructor(name, key, branches, fallback = null) {
    super(name);
    this.key = key;
    this.branches = branches;
    this.fallback = fallback;
  }

  tick(ctx) {
    const b = this.branches[this.key(ctx)] ?? this.fallback;
    return b ? b.tick(ctx) : FAILURE;
  }
}

export const seq = (name, ...children) => new Sequence(name, children);
export const sel = (name, ...children) => new Selector(name, children);
export const cond = (name, fn) => new Condition(name, fn);
export const act = (name, fn) => new Action(name, fn);
export const not = (name, child) => new Inverter(name, child);
export const sw = (name, key, branches, fallback) => new Switch(name, key, branches, fallback);
