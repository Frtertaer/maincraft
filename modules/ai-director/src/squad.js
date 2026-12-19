/**
 * Squad Tactics: отряды мобов Директора (Система B).
 *
 * Отряд — волна появления или отряд контрмеры. Общая память отряда получает донесения участников
 * с задержкой 10 тиков (зов стаи — мгновенно), поэтому моб, который сам игрока не видит, идёт на
 * последнюю точку, о которой ему сообщили. План отряда:
 * - assault — каждый сам за себя по своему Utility AI;
 * - surround — места вокруг цели на радиусе удара, равномерно по кругу от направления подхода;
 * - flank — места по дуге ±70° от направления подхода;
 * - sync — синхронный удар: сбор на кольце радиуса 6, по готовности (70% на местах или 100 тиков)
 *   все атакуют вместе 80 тиков, потом снова сбор.
 * Места раздаются по углу участника вокруг цели (без пересечения путей).
 */
import { SensoryMemory, SENSE } from "./memory.js";

export const SQUAD = Object.freeze({
  strikeRadius: 1.3,
  flankRadius: 2.5,
  stageRadius: 6,
  stageReady: 0.7,
  stageTimeout: 100,
  goTicks: 80,
});

export class Squad {
  constructor(id, now, plan = "assault") {
    this.id = id;
    this.born = now;
    this.members = new Set();
    this.intel = new SensoryMemory();
    this.pending = [];
    this.plan = plan;
    this.tactic = null;
    this.counter = null;
    this.slots = new Map(); // mobId → {x, z}
    this.sync = { state: "stage", since: now, until: 0 };
  }

  /** Донесение участника: дойдёт до отряда через shareDelay тиков. */
  report(mem, now) {
    if (this.pending.length && this.pending[this.pending.length - 1].tick >= mem.tick) return;
    this.pending.push({ at: now + SENSE.shareDelay, tick: mem.tick, level: mem.level, x: mem.x, y: mem.y, z: mem.z, vx: mem.vx, vz: mem.vz, facing: mem.facing, tau: mem.tau, lastSeenTick: mem.lastSeenTick });
  }

  /** Мгновенное донесение (зов стаи). */
  broadcast(mem) {
    this.intel.adopt(mem, mem.tick, SENSE.sharedTau, 1);
  }

  /**
   * @param {number} now
   * @param {Map<number, object>} mobs мобы мира по id
   */
  update(now, mobs) {
    while (this.pending.length && this.pending[0].at <= now) {
      const r = this.pending.shift();
      this.intel.adopt(r, now, SENSE.sharedTau, 1); // общая память отряда — канал: доля «чужих глаз» — у участника
    }
    if (!this.members.size || !this.intel.known(now)) {
      this.slots.clear();
      return;
    }
    const tx = this.intel.x;
    const tz = this.intel.z;
    const ids = [...this.members].filter((id) => mobs.has(id));
    if (!ids.length) return;
    let cx = 0;
    let cz = 0;
    for (const id of ids) {
      cx += mobs.get(id).x;
      cz += mobs.get(id).z;
    }
    const base = Math.atan2(cz / ids.length - tz, cx / ids.length - tx);
    const ang = (id) => {
      const m = mobs.get(id);
      let a = Math.atan2(m.z - tz, m.x - tx) - base;
      while (a > Math.PI) a -= 2 * Math.PI;
      while (a < -Math.PI) a += 2 * Math.PI;
      return a;
    };
    ids.sort((a, b) => ang(a) - ang(b) || a - b);
    const n = ids.length;
    this.slots.clear();
    let radius = SQUAD.flankRadius;
    let spread;
    if (this.plan === "surround") {
      radius = SQUAD.strikeRadius;
      spread = (2 * Math.PI) / n;
    } else if (this.plan === "sync") {
      radius = this.sync.state === "go" ? SQUAD.strikeRadius : SQUAD.stageRadius;
      spread = (2 * Math.PI) / n;
    } else spread = n > 1 ? (140 / 180) * Math.PI * (1 / (n - 1)) : 0;
    ids.forEach((id, k) => {
      const a = base + (k - (n - 1) / 2) * spread;
      this.slots.set(id, { x: tx + Math.cos(a) * radius, z: tz + Math.sin(a) * radius });
    });
    if (this.plan === "sync") this.updateSync(now, ids, mobs);
  }

  updateSync(now, ids, mobs) {
    const s = this.sync;
    if (s.state === "go") {
      if (now >= s.until) {
        s.state = "stage";
        s.since = now;
      }
      return;
    }
    let ready = 0;
    for (const id of ids) {
      const m = mobs.get(id);
      const slot = this.slots.get(id);
      if (slot && Math.hypot(m.x - slot.x, m.z - slot.z) <= 2) ready++;
    }
    if (ready >= Math.max(1, Math.ceil(SQUAD.stageReady * ids.length)) || now - s.since >= SQUAD.stageTimeout) {
      s.state = "go";
      s.until = now + SQUAD.goTicks;
    }
  }

  staging() {
    return this.plan === "sync" && this.sync.state === "stage";
  }
}

export class SquadManager {
  constructor() {
    this.squads = new Map();
    this.byMob = new Map();
    this.nextId = 1;
  }

  create(now, plan = "assault") {
    const s = new Squad(this.nextId++, now, plan);
    this.squads.set(s.id, s);
    return s;
  }

  join(mobId, squad) {
    this.leave(mobId);
    squad.members.add(mobId);
    this.byMob.set(mobId, squad.id);
  }

  leave(mobId) {
    const sid = this.byMob.get(mobId);
    if (sid == null) return;
    const s = this.squads.get(sid);
    this.byMob.delete(mobId);
    if (s) {
      s.members.delete(mobId);
      s.slots.delete(mobId);
      if (!s.members.size) this.squads.delete(sid);
    }
  }

  of(mobId) {
    const sid = this.byMob.get(mobId);
    return sid == null ? null : this.squads.get(sid) ?? null;
  }

  update(now, mobs) {
    for (const s of this.squads.values()) {
      // отряд, в который так никто и не вступил (появление не удалось), забывается
      if (!s.members.size && now - s.born > 200) {
        this.squads.delete(s.id);
        continue;
      }
      s.update(now, mobs);
    }
  }
}
