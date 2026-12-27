/**
 * The context `c` that every stage gets:
 *   c.bot      mineflayer bot           c.cells    fast world reads, find(), digTicks()
 *   c.nav      go(goal, {mode})         c.sight    what was honestly seen: scan(), known()
 *   c.act      dig place craft smelt    c.inv      counts, best tool, food, armour
 *   c.survive  the layer on top         c.journal  events
 *   c.memory   plain JSON facts (portal position, ...), saved to disk
 *   c.mine     ore(kind, n): seen ore first, then a strip mine
 *   c.tick(n)  the ONLY way to wait: counts game ticks and lets the survival layer interrupt
 */
import "./warp.js"; // first: the clock
import { createRequire } from "node:module";
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import mineflayer from "mineflayer";
import { watchLandmarks } from "./landmarks.js";
import { followServer, watchStalls, getSpeed, wall } from "./warp.js";
import { Journal } from "./journal.js";
import { Alarm, Dead, Fail } from "./errors.js";
import { Cells } from "./cells.js";
import { Nav } from "./nav.js";
import { Act } from "./act.js";
import { Inv } from "./inv.js";
import { Sight } from "./sight.js";
import { Survive } from "./survive.js";
import { Mine } from "./mine.js";
import { fixData } from "./versions.js";

const require = createRequire(import.meta.url);

export async function connect({ host = "127.0.0.1", port = 25565, username = "Mole", version = false, journal = new Journal(), memoryFile = null, fair = true, hardcore = false } = {}) {
  if (version) fixData(require("minecraft-data"), version);
  const bot = mineflayer.createBot({ host, port, username, version, auth: "offline", hideErrors: true, checkTimeoutInterval: 3_600_000, viewDistance: 12, maxCatchupTicks: 2 });
  followServer(bot._client);
  const c = new Agent(bot, { journal, memoryFile, fair, hardcore });
  await new Promise((res, rej) => {
    bot.once("spawn", res);
    bot.once("kicked", (r) => rej(new Error(`kicked: ${JSON.stringify(r).slice(0, 300)}`)));
    bot.once("error", rej);
    bot.once("end", (r) => rej(new Error(`end: ${r}`)));
  });
  c.init();
  watchLandmarks(c);
  c.survive.enabled = false; // nobody to handle an alarm yet, even when the bot joins under water
  try { await c.chunksLoaded(); } catch (e) { if (!(e instanceof Dead)) throw e; } finally { c.survive.enabled = true; }
  return c;
}

/**
 * The server moves only the vehicle, the library leaves its rider where it mounted. A baby zombie on a chicken killed a bot
 * in full iron that saw nothing but the chicken: riders go where their mount is.
 */
export function carryRiders(bot) {
  for (const id in bot.entities) {
    const e = bot.entities[id], v = e.vehicle;
    if (!v?.position || e === bot.entity || bot.entities[v.id] !== v) continue;
    e.position.set(v.position.x, v.position.y + (v.height ?? 1) * 0.75, v.position.z);
  }
}

export class Agent {
  constructor(bot, { journal, memoryFile, fair, hardcore }) {
    this.bot = bot;
    this.journal = journal;
    this.hardcore = hardcore;
    this.fair = fair;
    this.ticks = 0;
    this.stage = null;
    this.deadline = Infinity;
    this.stats = { dug: 0, placed: 0, deaths: 0 };
    this.killer = null;
    this.gone = null;
    this.waiters = [];
    this.tape = [];
    this.spent = {};
    this.memoryFile = memoryFile;
    this.memory = memoryFile && existsSync(memoryFile) ? JSON.parse(readFileSync(memoryFile, "utf8")) : {};
    journal.tick = () => this.ticks;
  }

  init() {
    const { bot } = this;
    this.cells = new Cells(bot);
    this.inv = new Inv(this);
    this.act = new Act(this);
    this.nav = new Nav(this);
    this.sight = new Sight(this, { fair: this.fair });
    this.survive = new Survive(this);
    this.mine = new Mine(this);
    bot.on("physicsTick", () => {
      this.ticks++;
      carryRiders(bot);
      this.watchFall();
      this.watchBlows();
      if (this.ticks % 1200 === 0) this.journal.log("status", { stage: this.stage, pos: this.where(), hp: bot.health, food: bot.food, time: bot.time?.timeOfDay, spent: this.spent, bag: this.inv.summary() });
      if (this.sight.fair && this.survive.enabled && this.ticks - this.sight.lastScan >= 20) this.sight.scan();
      if (this.ticks % 5 === 0) this.record();
      const w = this.waiters;
      this.waiters = [];
      for (const f of w) f();
    });
    watchStalls((ms) => this.journal.log("stall", { ms, ticks: Math.round((ms / 50) * getSpeed()), during: this._spending ?? this.stage }));
    bot.on("death", () => {
      this.stats.deaths++;
      this.dead = true;
      for (const l of this.tape) this.journal.log("tape", { text: l });
      this.tape = [];
      this.journal.log("death", { pos: this.where(), stage: this.stage, by: this.killer, deaths: this.stats.deaths, trail: (this.trail ?? []).slice(-12), blows: this.blows ?? [] });
      this.wake();
    });
    bot.on("respawn", () => { this.groundY = undefined; this.sight.forgetWorld(); });
    bot.on("messagestr", (m, pos) => { if (m.startsWith(`${bot.username} `)) { this.killer = m; this.journal.log("chat", { text: m }); } });
    bot.on("end", (r) => { this.gone = `end: ${r}`; this.wake(); });
    bot.on("kicked", (r) => { this.gone = `kicked: ${JSON.stringify(r).slice(0, 200)}`; this.wake(); });
  }
  /** The last ten seconds, kept to be printed when the bot dies: without them a death in a long series explains nothing. */
  record() {
    const { bot } = this;
    const p = bot.entity?.position;
    if (!p) return;
    const near = Object.values(bot.entities).filter((e) => e !== bot.entity && e.type !== "player" && !/^(item|experience_orb)$/.test(e.name ?? "") && e.position.distanceTo(p) < 12)
      .sort((a, b) => a.position.distanceTo(p) - b.position.distanceTo(p)).slice(0, 4).map((e) => `${e.name}@${e.position.minus(p).toArray().map((v) => v.toFixed(1))}`);
    const keys = ["forward", "back", "left", "right", "jump", "sprint", "sneak"].filter((k) => bot.controlState?.[k]).join("+");
    this.tape.push(`${this.ticks} ${p.toArray().map((v) => v.toFixed(1))} hp=${bot.health?.toFixed(1)} air=${bot.oxygenLevel ?? 20} ${bot.entity.onGround ? "ground" : "air"}${bot.entity.isInWater ? " water" : ""}${bot.entity.isInLava ? " lava" : ""} ${keys || "-"} ${bot.heldItem?.name ?? "hand"} | ${near.join(" ")}`);
    if (this.tape.length > 40) this.tape.shift();
  }
  /** The last steps and digs, printed when something goes wrong. */
  track(text) { (this.trail ??= []).push(`${this.ticks} ${text}`); if (this.trail.length > 24) this.trail.shift(); }
  /** Every loss of health with what was being done and who stood where: the alarms are off inside a fight, so this is the only trace. */
  watchBlows() {
    const hp = this.bot.health;
    if (hp < (this.hpWas ?? 20) - 0.4 && this.bot.entity) {
      const near = this.survive.hostiles().slice(0, 5).map((x) => `${x.e.name}@${x.d.toFixed(1)}`).join(" ");
      const held = this.bot.heldItem?.name ?? "";
      (this.blows ??= []).push(`${this.ticks} ${this.hpWas?.toFixed(1)}>${hp.toFixed(1)} ${this.survive.step ?? this._spending ?? ""} ${held} ${this.where().join(",")} | ${near}`);
      if (this.blows.length > 12) this.blows.shift();
    }
    this.hpWas = hp;
  }
  /** A fall deeper than any planned step is written down with what led to it. */
  watchFall() {
    const e = this.bot.entity;
    if (!e) return;
    if (e.onGround || e.isInWater || e.isInLava || !(this.groundY > -1e8)) { this.groundY = e.position.y; this.falling = false; this.edge = this.where(); return; }
    if (e.position.y > this.groundY) this.groundY = e.position.y;
    if (!this.falling && this.groundY - e.position.y > 3.6) {
      this.falling = true;
      this.journal.log("fall", { from: this.edge, at: this.where(), stage: this.stage, doing: this._spending, alarms: this.survive.enabled, trail: (this.trail ?? []).slice(-10) });
    }
  }
  wake() { const w = this.waiters; this.waiters = []; for (const f of w) f(); }

  /** Wait n game ticks. Throws Alarm / Dead / Fail("budget"); real-time guard against a frozen server. */
  async tick(n = 1) {
    for (let i = 0; i < n; i++) {
      if (this.gone) throw new Error(this.gone);
      if (this.dead) throw new Dead();
      await new Promise((res, rej) => {
        const t = wall.setTimeout(() => rej(new Error("server frozen for 120 s")), 120_000);
        this.waiters.push(() => { clearTimeout(t); res(); });
      });
      if (this.gone) throw new Error(this.gone);
      if (this.dead) throw new Dead();
      const threat = this.survive.check();
      if (threat) throw new Alarm(threat);
      if (this.ticks > this.deadline && this.survive.enabled) { this.deadline = Infinity; throw new Fail("budget"); }
    }
  }

  /** Where the time goes: ticks per kind of work, printed at the end of the run. Nested work counts in the outer kind. */
  async spend(kind, fn) {
    if (this._spending) return fn();
    this._spending = kind;
    const t0 = this.ticks;
    try { return await fn(); } finally { this._spending = null; this.spent[kind] = (this.spent[kind] ?? 0) + this.ticks - t0; }
  }

  /** Library calls that may hang or reject: bounded, logged, never fatal. Returns their value or null. */
  async quietly(what, fn, ticks = 100) {
    const ms = ticks * 50;
    let timer;
    try {
      return await Promise.race([Promise.resolve().then(fn).then((v) => v ?? true), new Promise((_, rej) => { timer = setTimeout(() => rej(new Error("timeout")), ms); })]);
    } catch (e) {
      if (e instanceof Alarm || e instanceof Dead) throw e;
      this.journal.log("lib", { what, error: String(e.message).slice(0, 160) });
      return null;
    } finally { clearTimeout(timer); }
  }

  /** After a join or a change of world: wait until chunks stop arriving. */
  async chunksLoaded() {
    this.survive.enabled = false;
    try { await this._chunksLoaded(); } finally { this.survive.enabled = true; }
  }
  async _chunksLoaded() {
    let n = -1, same = 0;
    const hp = this.bot.health;
    for (let i = 0; i < 300 && same < 3; i += 10) {
      await this.tick(10);
      if (this.bot.entity.isInLava || this.bot.health < hp) break; // born next to a lava lake: no time to look at the map
      const k = this.bot.world.getColumns().length;
      same = k === n && k > 8 && this.bot.entity.onGround ? same + 1 : 0;
      n = k;
    }
  }

  remember(facts) {
    Object.assign(this.memory, facts);
    if (this.memoryFile) { mkdirSync(dirname(this.memoryFile), { recursive: true }); writeFileSync(this.memoryFile, JSON.stringify(this.memory, null, 1)); }
  }
  where() { const p = this.bot.entity?.position; return p ? [Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)] : null; }
  get dimension() { return String(this.bot.game?.dimension ?? "").replace("minecraft:", "").replace(/^the_/, ""); }
  speed() { return getSpeed(); }
}
