/**
 * Virtual clock. Lets the whole process (mineflayer included) live in SERVER time instead of wall time.
 *
 * Why: test worlds run at `/tick rate 60..100`, and even a 20 TPS server slows down under load. Every timer in the bot
 * is written in milliseconds of normal game time; this module divides them by the measured server speed.
 * With speed 1 nothing changes. Import it BEFORE mineflayer.
 */
const real = {
  setTimeout: globalThis.setTimeout,
  setInterval: globalThis.setInterval,
  now: performance.now.bind(performance),
  date: Date.now.bind(Date),
};

let speed = 1;
let realBase = real.now();
let virtBase = realBase;
const dateOffset = real.date() - realBase;

const virtual = () => virtBase + (real.now() - realBase) * speed;

performance.now = virtual;
Date.now = () => Math.floor(virtual() + dateOffset);
globalThis.setTimeout = (fn, ms = 0, ...a) => real.setTimeout(fn, ms / speed, ...a);
// mineflayer runs physics from a 50 ms interval and catches up several ticks at once when the timer is late. A controller
// needs to act between two ticks, so that interval is polled every few real milliseconds: its own accumulator keeps the rate.
globalThis.setInterval = (fn, ms = 0, ...a) => real.setInterval(fn, ms === 50 ? 4 : ms / speed, ...a);
Object.assign(globalThis.setTimeout, real.setTimeout);

export function setSpeed(s) {
  const v = virtual();
  realBase = real.now();
  virtBase = v;
  speed = Math.min(20, Math.max(0.05, s));
}
export const getSpeed = () => speed;
export const wall = real;

/** Follow the server: every `update_time` packet carries the world age, so age/real time is the true tick rate. */
export function followServer(client, { onTps } = {}) {
  let last = null;
  client.on("update_time", (p) => {
    const age = Number(p.age);
    const t = real.now();
    if (last && age > last.age) {
      const ticks = age - last.age;
      const tps = (ticks * 1000) / Math.max(1, t - last.t);
      // one packet can be late: move half way, never jump
      const target = tps / 20;
      if (ticks <= 400) setSpeed(speed + (target - speed) * 0.4);
      onTps?.(tps);
    }
    last = { age, t };
  });
}
