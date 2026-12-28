/**
 * The stage contract and the runner.
 *
 * A stage is a plain object:
 *
 *   name      short id, used in the journal and in the run table
 *   done(c)   true when the RESULT is there: read it from the inventory, the world or c.memory facts that were checked.
 *             Never "I ran it". Called before every attempt, so a lost item simply brings its stage back.
 *   ready(c)  optional: true, or a string with the reason why the stage cannot start (missing item, wrong dimension)
 *   run(c)    one attempt. Must be restartable: look at what is already there and do the next thing.
 *             Return true when a part of the work is done and run() should be called again ("one more tree").
 *             Throw new Fail("reason") when this attempt is lost. Do not catch Alarm or Dead.
 *   attempts  optional: how many Fails in a row before the runner gives up (default 6)
 *   budget    optional: ticks for one attempt (default 24000, one Minecraft day)
 *
 * The runner always works on the first stage that is not done. Everything a stage needs is in `c` (see agent.js).
 */
import { Alarm, Dead, Fail } from "./errors.js";

export function checkStage(s) {
  if (!s || typeof s.name !== "string" || typeof s.done !== "function" || typeof s.run !== "function") throw new Error(`bad stage: ${s?.name ?? s}`);
  return s;
}

export class Runner {
  constructor(ctx, stages, { until = null } = {}) {
    this.ctx = ctx;
    this.stages = stages.map(checkStage);
    this.until = until; // stop after this stage
    this.table = {}; // name -> {attempts, fails: {reason: n}, ticks, doneAt}
  }

  row(name) { return (this.table[name] ??= { attempts: 0, fails: {}, ticks: 0, doneAt: null }); }

  async run() {
    const c = this.ctx;
    const last = this.until ? this.stages.findIndex((s) => s.name === this.until) : this.stages.length - 1;
    if (last < 0) throw new Error(`unknown stage ${this.until}`);
    let streak = { name: null, n: 0 };
    for (;;) {
      const s = this.stages.find((x) => !x.done(c));
      for (const x of this.stages) if (x !== s && x.done(c) && this.table[x.name]?.attempts && this.row(x.name).doneAt === null) { this.row(x.name).doneAt = c.ticks; c.journal.log("stage.done", { stage: x.name, hp: c.bot.health, food: c.bot.food }); }
      const idx = s ? this.stages.indexOf(s) : this.stages.length;
      if (idx > last) return { ok: true, stage: this.stages[last].name };
      const why = s.ready ? s.ready(c) : true;
      if (why !== true) { c.journal.log("stage.blocked", { stage: s.name, reason: why }); return { ok: false, stage: s.name, reason: `not_ready:${why}` }; }
      if (streak.name !== s.name) streak = { name: s.name, n: 0 };
      const r = this.row(s.name);
      r.attempts++;
      r.doneAt = null;
      const t0 = c.ticks;
      c.stage = s.name;
      c.journal.log("stage.start", { stage: s.name, attempt: r.attempts, pos: c.where(), hp: c.bot.health, food: c.bot.food });
      const res = await this.attempt(s);
      r.ticks += c.ticks - t0;
      if (res.dead) return { ok: false, stage: s.name, reason: "dead", killer: c.killer };
      if (res.fail) {
        r.fails[res.fail] = (r.fails[res.fail] ?? 0) + 1;
        c.journal.log("stage.fail", { stage: s.name, reason: res.fail, detail: res.detail, pos: c.where() });
        if (++streak.n >= (s.attempts ?? 6)) return { ok: false, stage: s.name, reason: res.fail };
        await this.breathe();
      } else if (res.more && !s.done(c)) {
        streak.n = 0;
        if (c.ticks === t0) await this.breathe(); // an attempt that took no time at all must not spin for ever
      } else if (!s.done(c)) {
        // run() came back without its result: a silent failure is still a failure
        r.fails.no_result = (r.fails.no_result ?? 0) + 1;
        if (++streak.n >= (s.attempts ?? 6) * 4) return { ok: false, stage: s.name, reason: "no_result" };
        await this.breathe();
      } else streak.n = 0;
    }
  }
  async breathe() { try { await this.ctx.tick(10); } catch (e) { if (e instanceof Alarm) await this.ctx.survive.handle(e.threat); else if (!(e instanceof Dead)) throw e; } }

  async attempt(s) {
    const c = this.ctx;
    let deadline = c.ticks + (s.budget ?? 24000);
    const seen = {};
    for (;;) {
      try {
        c.deadline = deadline;
        if (c.inv?.freeSlots?.() < 4) await c.inv.tidy();
        return { more: (await s.run(c)) === true };
      } catch (e) {
        c.nav.halt();
        if (e instanceof Alarm) {
          c.journal.log("alarm", { ...e.threat, stage: s.name, hp: c.bot.health });
          // the same trouble again and again: the step itself leads into it, let the stage choose another way
          if (e.threat.kind !== "fire" && (seen[e.threat.kind] = (seen[e.threat.kind] ?? 0) + 1) > 15) return { fail: `alarms_${e.threat.kind}`, detail: `${seen[e.threat.kind]} times` };
          const t0 = c.ticks;
          try { await c.survive.handle(e.threat); } catch (x) { if (x instanceof Dead) return { dead: true }; if (!(x instanceof Fail)) throw x; }
          if (e.threat.kind === "night") deadline += c.ticks - t0; // sitting out the night is not work
          // the fight may have cost something an earlier stage has to bring back first
          if (this.stages.find((x) => !x.done(c)) !== s) return { more: true };
          continue;
        }
        if (e instanceof Dead) return { dead: true };
        if (e instanceof Fail) return { fail: e.reason, detail: e.message };
        throw e; // a bug: loud
      } finally { c.deadline = Infinity; }
    }
  }
}
