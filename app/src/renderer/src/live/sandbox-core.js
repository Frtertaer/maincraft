/**
 * Ядро песочницы приложения без Worker API: кадр показа из SandboxFeed и донат вручную. Его берут Web Worker
 * (sandbox.worker.js) и Node-тесты (test/live-model.test.ts) — тесты проверяют тот же код, что работает в приложении.
 */
import { SandboxFeed, SANDBOX_KINDS } from "@modules/stream-overlay/src/sandbox-feed.js";
import { PHASE_TITLES } from "@modules/ai-director/src/menace.js";

export { SANDBOX_KINDS };

/** Список личностей — раз в столько тиков (секунда игрового времени). */
export const PERSONAS_EVERY = 20;

export function createFeed({ seed = "app", deepDarkShare = 0.5, minutes = 600 } = {}) {
  return new SandboxFeed({ seed: String(seed), minutes, drainMinutes: 2, deepDarkShare });
}

let donateSeq = 0;

/**
 * Донат вручную: в шину зрителей песочницы, той же нормализацией, что у адаптера DonationAlerts.
 * Режиссёр примет его на ближайшем обновлении (раз в 5 тиков).
 * @returns {"ok"|"duplicate"|"invalid"}
 */
export function donate(feed, { user, amount, message }, now = Date.now()) {
  const a = Number(amount);
  if (!(a > 0)) throw new Error("сумма доната должна быть больше нуля");
  return feed.cs.bus.push({
    id: `app-${now}-${++donateSeq}`,
    source: "donationalerts",
    type: "donation",
    user: String(user || "Зритель"),
    amount: a,
    currency: "RUB",
    message: String(message ?? ""),
    ts: now,
  });
}

/**
 * Кадр показа после шагов песочницы.
 * @param {SandboxFeed} feed
 * @param {object[]} events события SandboxFeed.step() за шаги этого показа
 * @param {number} simMs время шагов
 * @param {boolean} withPersonas приложить список личностей живых мобов
 */
export function frameOf(feed, events, simMs, withPersonas) {
  const cs = feed.cs;
  const s = cs.session;
  const m = s?.dir.menace;
  const director = m ? { menace: +m.menace.toFixed(3), phase: m.phase, phaseTitle: PHASE_TITLES[m.phase] ?? m.phase, risk: +cs.risk.toFixed(3), scene: cs.scene, deep: cs.cur?.deep ?? false } : null;
  let personas;
  if (withPersonas && s) {
    personas = [];
    for (const mob of s.world.mobs) {
      if (!mob.alive) continue;
      const card = feed.card(mob.id);
      if (card) personas.push({ ...card, hp: Math.round(mob.hp), maxHp: mob.maxHp ?? null, chaos: cs.host.chaosMobs.has(mob.id), nemesis: s.dir.nemesis.nemesisOf(mob.id) != null });
    }
  }
  return { tick: cs.tick, simMs, events, director, personas, counts: { ...feed.counts } };
}
