/**
 * The one door to the outside (show, overlay, app). Read-only by design: nothing that arrives here can move the bot.
 *
 *   outlet.on(fn)       every message as {type, ts, tick, ...}
 *   outlet.status()     the snapshot; field names follow botSnapshot() / `bot.status` of the bridge in PR #8
 *
 * Types: "status" twice a second, "stage" (start, done, fail, blocked), "threat" (survival layer took over), "death", "run".
 * When the process was started with an IPC channel (as the desktop app does) messages also go to process.send().
 */
const MAP = { "stage.start": ["stage", "start"], "stage.done": ["stage", "done"], "stage.fail": ["stage", "fail"], "stage.blocked": ["stage", "blocked"], alarm: ["threat", "alarm"], survive: ["threat", "handled"], death: ["death", null], "run.end": ["run", "end"], "run.start": ["run", "start"] };

export class Outlet {
  constructor(ctx, { everyTicks = 10 } = {}) {
    this.ctx = ctx;
    this.fns = new Set();
    if (typeof process.send === "function") this.on((m) => { try { if (process.connected) process.send(m); } catch { /* the app is closing */ } });
    ctx.journal.on((ev) => {
      const m = MAP[ev.type];
      if (!m) return;
      const { type, tick, ...rest } = ev;
      this.emit(m[0], { ...(m[1] ? { event: m[1] } : {}), ...rest });
    });
    ctx.bot.on("physicsTick", () => { if (ctx.ticks % everyTicks === 0 && this.fns.size) this.emit("status", this.status()); });
  }
  on(fn) { this.fns.add(fn); return () => this.fns.delete(fn); }
  emit(type, data) {
    const msg = { type, ts: Date.now(), tick: this.ctx.ticks, ...data };
    for (const fn of this.fns) { try { fn(msg); } catch { /* a viewer never breaks the run */ } }
  }
  status() {
    const { bot, inv, stage } = this.ctx;
    const p = bot.entity?.position;
    return {
      username: bot.username, health: bot.health ?? 0, food: bot.food ?? 0, armor: inv.armorPoints(), xpLevel: bot.experience?.level ?? 0,
      position: p ? { x: Math.round(p.x), y: Math.round(p.y), z: Math.round(p.z) } : null, dimension: this.ctx.dimension,
      timeOfDay: bot.time?.timeOfDay ?? 0, mode: "clear", goal: stage, deaths: this.ctx.stats.deaths,
      inventory: Object.entries(inv.summary()).map(([name, count]) => ({ name, count })),
    };
  }
}
