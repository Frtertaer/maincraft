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

/** Follow the server: every `update_time` packet carries the world age, so age / real time is the true tick rate. */
export function followServer(client) {
  const seen = [];
  client.on("update_time", (p) => {
    const age = Number(p.age);
    const t = real.now();
    if (seen.length && age <= seen.at(-1).age) seen.length = 0; // another world
    seen.push({ age, t });
    if (seen.length > 8) seen.shift();
    const a = seen[0];
    // packets that waited in the queue arrive together: only a window of real time says anything
    if (age - a.age >= 40 && t - a.t >= 100) setSpeed(speed + ((((age - a.age) * 1000) / (t - a.t)) / 20 - speed) * 0.4);
  });
}
/** Report every freeze of the event loop: while it lasts the game goes on without the bot. */
export function watchStalls(report, limitMs = 250) {
  let last = real.now();
  real.setInterval(() => {
    const t = real.now();
    if (t - last > limitMs) report(Math.round(t - last));
    last = t;
  }, 20).unref();
}
