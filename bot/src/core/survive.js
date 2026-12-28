/**
 * Survival layer. Runs on top of any stage: check() is called on every awaited tick, and when something needs the
 * controls right now the current step is interrupted (Alarm), handle() deals with it, then the stage step starts again.
 * Stages therefore never fight, eat or flee on their own; they only have to be restartable.
 */
import vec3 from "vec3";
import { F } from "./cells.js";
import { goal } from "./nav.js";
import { isNight, nightCamp, openSky, hole, morning, dusk, climb, descend, loose } from "./camp.js";
const { Vec3 } = vec3;

/** reach: how close it must be to matter; blast: never melee next to it; shoots: needs cover. */
export const MOBS = {
  zombie: { near: 6 }, husk: { near: 6 }, zombie_villager: { near: 6 }, drowned: { near: 7 }, spider: { near: 6 }, cave_spider: { near: 7 }, silverfish: { near: 4 }, endermite: { near: 4 }, slime: { near: 4 }, magma_cube: { near: 5 },
  skeleton: { near: 14, shoots: true }, stray: { near: 14, shoots: true }, bogged: { near: 14, shoots: true }, pillager: { near: 16, shoots: true }, witch: { near: 9, shoots: true }, blaze: { near: 14, shoots: true },
  creeper: { near: 6, blast: true }, wolf: { near: 9, wild: true }, vindicator: { near: 10 }, ravager: { near: 14, flee: true }, warden: { near: 30, flee: true }, wither_skeleton: { near: 6 }, hoglin: { near: 9 }, zoglin: { near: 9 }, piglin_brute: { near: 12 }, phantom: { near: 8 }, enderman: { near: 24, tall: true }, polar_bear: { near: 9, flee: true }, vex: { near: 6 }, breeze: { near: 10, flee: true },
};

/** Metadata "creepy" flag of an enderman: the angry face. Found by name, the index differs between versions. */
export function screams(c, e) {
  const keys = c.bot.registry.entitiesByName.enderman?.metadataKeys;
  const i = keys ? keys.findIndex((k) => /creepy/.test(k)) : -1;
  const v = e.metadata?.[i < 0 ? 17 : i];
  return v === true || v === 1;
}

/** A wolf is a dog until somebody hits one of the pack: then all of them come, six hearts' halves a bite, and two runs never noticed. */
export function raging(c, e) {
  const i = c.bot.registry.entitiesByName[e.name]?.metadataKeys?.findIndex((k) => /anger/.test(k)) ?? -1;
  return Number(e.metadata?.[i < 0 ? 21 : i] ?? 0) > 0;
}

/** A drowned with a trident is an archer: from eighteen blocks away he took a full set of iron apart in two throws. */
const TRIDENT = { near: 18, shoots: true };
const kind = (e) => (e.name === "drowned" && /trident/.test(e.heldItem?.name ?? e.equipment?.[0]?.name ?? "") ? TRIDENT : MOBS[e.name]);

/** Near the surface: whoever waits outside in the dark will meet the sun in the morning. */
const openAbove = (c) => c.dimension === "overworld" && c.nav.feet().y >= 58;

export class Survive {
  constructor(ctx) {
    this.ctx = ctx;
    this.enabled = true;
    this.hurtAt = -1e9;
    this.lastHp = 20;
    this.ignore = new Map(); // mob id -> tick until which it is let be: out of reach, or already walled off
    this.cool = new Map(); // kind -> tick until which the alarm is muted (it was handled and nothing better can be done)
  }

  hostiles(range = 16) {
    const { bot } = this.ctx;
    const me = bot.entity.position;
    const out = [];
    for (const e of Object.values(bot.entities)) {
      const k = kind(e);
      if (!k || e === bot.entity || !e.isValid || (k.tall && (this.ctx.dimension === "end" || !screams(this.ctx, e))) || (k.wild && !raging(this.ctx, e))) continue; // an enderman nobody has stared at is a neighbour
      if (/^(magma_cube|slime)$/.test(e.name)) e.width = e.height = 0.52 * Math.max(1, Number(e.metadata?.[16] ?? 1)); // the data know only the smallest one
      const d = e.position.distanceTo(me);
      if (d <= Math.min(range, k.near)) out.push({ e, d, k });
    }
    return out.sort((a, b) => a.d - b.d);
  }
  /** A melee mob on another floor of the cave is no business of ours until it finds the way. */
  matters({ e, k, d }) {
    if ((this.ignore.get(e.id) ?? -1) >= this.ctx.ticks && d >= 4) return false;
    return k.shoots || k.blast || k.flee || k.tall || Math.abs(e.position.y - this.ctx.bot.entity.position.y) < 2.3;
  }
  canSee(e) {
    const { act } = this.ctx;
    const h = e.height ?? 1.8;
    return act.clearLine(act.eye(), e.position.offset(0, h * 0.85, 0)) || act.clearLine(act.eye(), e.position.offset(0, h * 0.4, 0));
  }

  /** No iron on yet, in the overworld. */
  bare() { return this.ctx.dimension === "overworld" && this.ctx.inv.armorPoints() < 10; }

  /** Places the navigator should stay away from: mobs around now and spots where one was walled off. */
  zones() {
    const now = this.ctx.ticks;
    this.spots = (this.spots ?? []).filter((s) => s.until > now);
    return [...this.spots, ...this.hostiles(16).map(({ e, k }) => ({ x: e.position.x, y: e.position.y, z: e.position.z, r: k.shoots ? 10 : 6, cost: 60 }))];
  }

  /** Returns a threat or null. Must stay cheap: runs every tick. */
  check() {
    const c = this.ctx;
    const b = c.bot;
    if (!this.enabled || !b.entity) return null;
    if (b.health < this.lastHp - 0.01) {
      this.hurtAt = c.ticks;
      c.journal.log("hurt", { from: +this.lastHp.toFixed(1), to: +b.health.toFixed(1), air: b.oxygenLevel ?? 20, food: b.food, pos: c.where(), near: this.hostiles().slice(0, 3).map((x) => `${x.e.name}@${x.d.toFixed(1)}`) });
    }
    this.lastHp = b.health;
    if ((c.ticks & 3) === 0 && (b.oxygenLevel ?? 20) >= 20 && !this.headWet()) { const p = c.nav.feet(); this.dryAt = { x: p.x, y: p.y, z: p.z }; }
    const muted = (kind) => (this.cool.get(kind) ?? -1) > c.ticks;
    const f = c.nav.feet();
    const C = c.cells;
    C.refresh();
    if (!muted("lava") && (C.at(f.x, f.y, f.z) & F.LAVA || C.at(f.x, f.y + 1, f.z) & F.LAVA)) return { kind: "lava" };
    // everything went dark: a shrieker has heard the bot, and at the fourth cry the warden comes. Three of seventy runs ended so without a single alarm
    if (c.dimension === "overworld" && !muted("dark") && this.dark()) return { kind: "dark" };
    // one stood in the flames for twenty seconds and went on building
    if (c.ticks - this.hurtAt < 25 && !muted("fire") && c.act.flames().length) return { kind: "fire" };
    // magma under the feet; at the bottom of a flooded cave it also pulls down harder than anyone can swim
    if (c.dimension !== "nether" && c.ticks - this.hurtAt < 25 && !muted("magma") && C.name(f.x, f.y - 1, f.z) === "magma_block") return { kind: "magma" };
    // sand or gravel came down on the head (or a wall was put there): out of it before anything else
    if (c.ticks - this.hurtAt < 25 && !muted("buried") && this.buried(f)) return { kind: "buried" };
    // in a tunnel water over the head is an accident: back to the air while it is still close
    if (!muted("drown") && (b.oxygenLevel ?? 20) < (c.nav.mode === "mole" ? 16 : 9) && (C.at(f.x, f.y, f.z) | C.at(f.x, f.y + 1, f.z)) & F.WATER) return { kind: "drown" };
    if (!muted("mob")) {
      const t = this.hostiles().find((x) => this.matters(x) && this.canSee(x.e));
      if (t) return { kind: "mob", name: t.e.name, id: t.e.id, d: +t.d.toFixed(1) };
    }
    // a cooked steak at 14 wastes nothing and keeps the health coming back; raw meat waits for real hunger
    // in the Nether every heart counts: two runs went about with fourteen and a half and seventeen in the stomach for thousands of ticks, food in the bag, and died of the next two blows
    const low = c.dimension === "nether" ? 18 : 14;
    const bite = (b.food <= 14 || (b.food <= 17 && b.health <= low)) && !muted("eat") ? c.inv.food({ safe: b.food > 2 }) : null;
    if (bite && (b.food <= 6 || c.inv.foodPoints(bite) >= 5 || b.health <= low)) return { kind: "eat" };
    // nothing left to eat: whatever is being done now, food comes first (stages/meals.js)
    if (c.ticks % 40 === 0 && !muted("hungry") && c.memory.kit && !c.memory.netherDone && c.dimension === "overworld" && b.food < 18 && b.entity.onGround && c.inv.foodBank() < 6) return { kind: "hungry" };
    // the last pickaxe is about to break: with bare hands a block of stone takes seven seconds, and there is no way out of a tunnel
    if (c.ticks % 20 === 7 && !muted("tool") && b.entity.onGround && !b.entity.isInWater && this.toolless()) return { kind: "tool" };
    if (b.health <= 8 && b.food >= 17 && !muted("rest") && !b.entity.isInWater) return { kind: "rest" };
    // without iron the surface at night is where hardcore runs end: under the ground until the morning
    if (c.ticks % 20 === 0 && !muted("night") && (isNight(c) || (dusk(c) && !c.inv.has(/_pickaxe$/) && c.inv.countBlocks() < 16)) && b.entity.onGround && !b.entity.isInWater && c.inv.armorPoints() < 10 && openSky(c)) return { kind: "night" };
    return null;
  }

  dark() {
    const id = (this.darkId ??= this.ctx.bot.registry.effectsByName?.Darkness?.id ?? -1);
    return id >= 0 && !!this.ctx.bot.entity.effects?.[id];
  }
  /** Away from the sculk for good: the lake and the frame site there are given up, fifty blocks on through the rock the work starts anew. */
  async hush() {
    this.step = "hush";
    const c = this.ctx, p = c.nav.feet();
    this.mute("dark", 700);
    this.spots = [...(this.spots ?? []), { x: p.x, y: p.y, z: p.z, r: 40, cost: 60, until: c.ticks + 48000 }];
    for (const dx of [-24, 0, 24]) for (const dz of [-24, 0, 24]) (c.badLakes ??= []).push([p.x + dx, p.y, p.z + dz]);
    if (!c.memory.netherPortal) c.remember({ lake: null, site: null });
    c.mine.dir = (c.mine.dir + 2) % 4;
    const ok = await c.nav.go(goal.away([{ x: p.x, z: p.z }], 50), { mode: "mole", timeout: 2500, stall: 600, soft: true, plan: { maxNodes: 60000, waterCell: 40 } });
    c.journal.log("survive", { what: "hush", ok, from: [p.x, p.y, p.z], at: c.where(), hp: +c.bot.health.toFixed(1) });
  }

  buried(f) { const h = this.ctx.cells.at(f.x, f.y + 1, f.z); return !!(h & F.DIG) && !(h & (F.PASS | F.LOW | F.WATER | F.LAVA)); }
  /** In water with no ground under the feet. */
  afloat() { const f = this.ctx.nav.feet(); return !!this.ctx.bot.entity.isInWater && !(this.ctx.cells.refresh().at(f.x, f.y - 1, f.z) & F.STAND); }
  /** Under water nobody rests or walls himself in: that is how one drowns. */
  headWet() { const e = this.ctx.act.eye(); return !!(this.ctx.cells.at(Math.floor(e.x), Math.floor(e.y), Math.floor(e.z)) & F.WATER); }

  mute(kind, ticks) { this.cool.set(kind, this.ctx.ticks + ticks); }

  handle(threat) { return this.ctx.spend(`survive.${threat.kind}`, () => this._handle(threat)); }
  async _handle(threat) {
    const c = this.ctx;
    const was = this.enabled;
    this.enabled = false; // no alarms inside the handler
    try {
      if (threat.kind === "eat") { if (!(await c.act.eat({ safe: c.bot.food > 2 }))) this.mute("eat", 400); return; }
      if (threat.kind === "lava") return await this.outOfLava();
      if (threat.kind === "dark") return await this.hush();
      if (threat.kind !== "drown") await c.act.douse();
      if (threat.kind === "fire") return this.mute("fire", 6);
      if (threat.kind === "magma") { const f = c.nav.feet(); if (!(await c.act.dig(f.offset(0, -1, 0)))) { this.mute("magma", 60); await c.nav.go({ done: (x, y, z) => c.cells.name(x, y - 1, z) !== "magma_block" && Math.abs(x - f.x) + Math.abs(z - f.z) > 0, h: () => 0 }, { timeout: 200, soft: true, plan: { maxNodes: 3000 } }); } return; }
      if (threat.kind === "buried") { for (let i = 0; i < 6 && this.buried(c.nav.feet()); i++) if (!(await c.act.dig(c.nav.feet().offset(0, 1, 0)))) { this.mute("buried", 40); break; } return; }
      if (threat.kind === "drown") return await this.surface();
      if (threat.kind === "hungry") return this.mute("hungry", 2400); // the runner looks at the route again after every alarm
      if (threat.kind === "tool") return await this.tool();
      if (threat.kind === "rest") return await this.rest();
      if (threat.kind === "night") { if (!(await nightCamp(c))) this.mute("night", 600); return; }
      if (threat.kind === "mob") return await this.mob(threat);
    } finally { this.enabled = was; this.step = null; c.nav.halt(); }
  }

  /** How many melee mobs at once are worth fighting with what is worn and held; more than that get a wall. */
  courage() {
    const { bot, inv } = this.ctx;
    const w = inv.weapon();
    if (!w || /pickaxe/.test(w.name) || bot.health < 10) return 0;
    const worn = [5, 6, 7, 8].filter((i) => /iron|diamond|netherite/.test(bot.inventory.slots[i]?.name ?? "")).length;
    const shield = bot.inventory.slots[45]?.name === "shield";
    return 1 + (worn >= 3 ? 2 : 0) + (shield && worn ? 1 : 0);
  }
  async mob({ id }) {
    const c = this.ctx;
    const e = c.bot.entities[id];
    if (!e) return;
    const k = kind(e) ?? {};
    this.met = [...(this.met ?? []).filter((t) => t > c.ticks - 3000), c.ticks];
    const pack = this.hostiles(9).filter((x) => !x.k.shoots && this.canSee(x.e)).length;
    // a wall between us is always the cheapest answer: put it up when there is room and something to build with
    // a shooter that is not in reach only gets free shots at a shield: break the line of sight
    // a creeper waits outside for as long as it takes, and a shooter shoots again: in iron, with a shield, both are walked down
    const brave = this.courage();
    const iron = c.bot.inventory.slots[45]?.name === "shield" && c.inv.armorPoints() >= 10 && c.bot.health >= 12 && brave > 0;
    // one blow throws the bot two blocks back: never next to a drop
    const bows = this.hostiles(14).filter((x) => x.k.shoots && this.canSee(x.e)).length;
    const hide = this.ledge() || k.flee || (k.tall && !iron) || pack > brave || bows > (c.bot.health >= 15 ? 2 : 1) || (k.blast && !iron) || (k.shoots && !iron && (this.gap(e) > 4 || !brave));
    // afloat there is nothing to lean a wall on, and standing still means sinking: hit back with the head up, then swim on
    if (this.afloat()) { if ((await this.fight(e, k)) === "unreached") this.ignore.set(e.id, c.ticks + 100); return; }
    if (await this.perch(e, k, pack)) return;
    if (hide && !k.tall && e.name !== "wolf" && c.bot.food > 6 && (openSky(c) ? !isNight(c) : c.inv.countBlocks() < 4) && (await this.flee(e, k))) return;
    if (hide && c.inv.countBlocks() >= 4 && !this.headWet()) {
      if (await this.siege(e)) return;
    }
    if ((await this.fight(e, k)) !== "unreached") return;
    if (k.shoots) await this.screen(e);
    else this.ignore.set(e.id, c.ticks + 100); // it comes within 4 blocks once it finds the way
  }

  /** A fall of four blocks or more within two steps. */
  ledge() {
    const C = this.ctx.cells.refresh();
    const f = this.ctx.nav.feet();
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) for (let q = 1; q <= 2; q++) {
      const x = f.x + dx * q, z = f.z + dz * q;
      if (C.at(x, f.y, z) & F.LAVA) return true;
      if (!(C.at(x, f.y, z) & F.PASS)) break;
      let d = 1;
      while (d <= 4 && C.at(x, f.y - d, z) & F.PASS && !(C.at(x, f.y - d, z) & F.WATER)) d++;
      if (d > 4 || C.at(x, f.y - d, z) & F.LAVA) return true;
    }
    return false;
  }

  /** By day in the open everything that hunts on foot is slower than a sprint: leave, and stay away from that place. */
  async flee(e, k) {
    this.step = "flee";
    const c = this.ctx;
    const at = e.position.clone();
    const t0 = c.ticks;
    this.spots = [...(this.spots ?? []), { x: at.x, y: at.y, z: at.z, r: k.shoots ? 36 : 16, cost: 60, until: c.ticks + 4000 }];
    // running into the next one's arrows is worse than a wall right here
    const hp = c.bot.health, bad = () => c.bot.health <= hp - 4 || c.bot.health <= 6;
    const off = (plan) => c.nav.go(goal.away(this.hostiles(16).map((x) => x.e.position.clone()).concat(at), k.shoots ? 40 : 26), { timeout: 500, stall: 120, soft: true, until: bad, plan: { maxNodes: 12000, ...plan } });
    // running is running: whoever stops to dig or to lay a step is bitten in the back the whole time
    let ok = await off({ canDig: false, canPlace: false });
    if (!ok && !bad() && this.gap(e) > 4) ok = await off({});
    if (bad() && this.hostiles(16).some((x) => this.canSee(x.e))) ok = false;
    c.journal.log("survive", { what: "flee", mob: e.name, ok, ticks: c.ticks - t0, hp: +c.bot.health.toFixed(1) });
    return ok;
  }
  /** How many fights in the last two and a half minutes: a cave that keeps sending them is not worth what lies in it. */
  toll() { return (this.met ?? []).filter((t) => t > this.ctx.ticks - 3000).length; }
  /** A place where trouble was met a while ago. */
  unsafe(p) { return (this.spots ?? []).some((s) => s.until > this.ctx.ticks && Math.hypot(s.x - p.x, s.z - p.z) < s.r * 0.8 && Math.abs(s.y - p.y) < 14); }

  /** A shooter across lava or a gap: two blocks in his line of fire, and back to work. */
  async screen(e) {
    this.step = "screen";
    const c = this.ctx;
    const f = c.nav.feet();
    const dx = e.position.x - f.x - 0.5, dz = e.position.z - f.z - 0.5;
    const cells = [new Vec3(f.x + Math.sign(dx), f.y, f.z), new Vec3(f.x, f.y, f.z + Math.sign(dz))];
    if (Math.abs(dz) > Math.abs(dx)) cells.reverse();
    let n = 0;
    for (const p of cells) if (this.canSee(e) && c.inv.countBlocks() >= 4) n += (await c.nav.plug(p)) ? 1 : 0;
    this.ignore.set(e.id, c.ticks + 120);
    c.journal.log("survive", { what: "screen", mob: e.name, walls: n, hidden: !this.canSee(e) });
  }

  /** Wall in, get well, leave through the rock. Whoever stands right behind the wall when it opens is met with the sword or a new wall. */
  async siege(e) {
    const c = this.ctx;
    for (let k = 1; k <= 4; k++) {
      if (!(await this.fort(e))) return k > 1;
      await this.rest({ min: 60 * k, max: 900 });
      // with bare hands or a wooden stick a night on the surface is not fought through: the sun does that
      if (openAbove(c) && !morning(c) && !/^(stone|iron|diamond|netherite)_(sword|axe)$/.test(c.inv.weapon()?.name ?? "") && c.nav.sealed()) {
        c.journal.log("survive", { what: "wait", mob: e.name, hp: +c.bot.health.toFixed(1), at: c.where() });
        for (let hp = c.bot.health; !morning(c) && c.nav.sealed() && c.bot.health >= hp - 2; hp = Math.max(hp, c.bot.health)) { if (c.bot.food < 18 && c.inv.food()) await c.act.eat(); await c.tick(20); }
        this.mute("mob", 20);
      }
      if (this.toolless() && (this.cool.get("tool") ?? -1) <= c.ticks) await this.tool();
      await this.retreat(e);
      const x = this.hostiles(16).find((q) => this.matters(q) && this.canSee(q.e));
      if (!x) { this.mute("mob", 40); return true; }
      e = x.e;
      if (this.gap(e) < 3.5 && !x.k.blast && this.courage() && !this.ledge()) { await this.fight(e, x.k); return true; }
    }
    return true;
  }

  /** No pickaxe for stone left, and everything for a new one is in the bag. */
  toolless() {
    const { inv } = this.ctx;
    if (!inv.has(/^(stone|iron|diamond|netherite)_sword$/)) return false; // the stage of stone looks after its first tools itself
    const left = inv.items.reduce((n, i) => n + (/^(stone|iron|diamond|netherite)_pickaxe$/.test(i.name) ? Math.max(0, inv.usesLeft(i) - 1) : 0), 0);
    return left < 4 && ["cobblestone", "cobbled_deepslate", "blackstone"].some((n) => inv.has(n, 3)) && (inv.has("crafting_table") ? inv.has("stick", 2) || inv.has(/_log$|_stem$/) || inv.has(/_planks$/, 2) : inv.has(/_log$|_stem$/, 2) || inv.has(/_planks$/, 6));
  }
  async tool() {
    this.step = "tool";
    const c = this.ctx;
    if (!c.nav.sealed()) await c.nav.bunker();
    const ok = await c.act.make("stone_pickaxe", c.inv.count("stone_pickaxe") + 1);
    c.journal.log("survive", { what: "tool", ok, hp: +c.bot.health.toFixed(1), at: c.where() });
    if (!ok) this.mute("tool", 2400);
  }

  /** From behind the wall through solid rock, away from what waits outside: opening the same wall again is what kills. */
  async retreat(e) {
    this.step = "retreat";
    const c = this.ctx;
    if (openSky(c)) return;
    const hp = c.bot.health;
    const met = () => c.bot.health <= hp - 3 || (c.ticks % 4 === 0 && this.hostiles(14).some((x) => (x.d < 5 || x.k.shoots) && this.canSee(x.e)));
    const from = [e.position.clone(), ...this.hostiles(16).map((x) => x.e.position.clone())];
    const t0 = c.ticks;
    const ok = await c.nav.go(goal.away(from, this.bare() ? 26 : 16), { mode: "mole", timeout: 1400, stall: 400, soft: true, until: met, plan: { ...(this.bare() ? {} : { cave: 40, openAir: 80, weight: 1.5 }), maxNodes: 40000, own: () => false } });
    c.journal.log("survive", { what: "retreat", mob: e.name, ok, ticks: c.ticks - t0, hp: +c.bot.health.toFixed(1), at: c.where() });
  }

  /** Wall in although they are already here: what stands in the way of a block is hit back first. */
  async fort(e) {
    this.step = "fort";
    const c = this.ctx;
    const at = e?.position?.clone() ?? null;
    const t0 = c.ticks, hp0 = c.bot.health;
    let ok = false;
    // whoever stands in the cell of a wall is hit back, and the wall goes up while he staggers
    for (let i = 0; i < 12 && !ok && c.inv.countBlocks() >= 2; i++) {
      ok = await c.nav.bunker(at);
      if (!ok && !(await this.blow())) { if (i >= 5) break; await c.tick(2); }
    }
    if (at) this.spots = [...(this.spots ?? []), { x: at.x, y: at.y, z: at.z, r: 12, cost: 80, until: c.ticks + 6000 }];
    c.journal.log("survive", { what: "bunker", mob: e?.name, ok, ticks: c.ticks - t0, lost: +(hp0 - c.bot.health).toFixed(1), hp: +c.bot.health.toFixed(1) });
    return ok;
  }
  /** One charged hit at the nearest mob in reach. */
  async blow() {
    this.step = "blow";
    const { bot, act, inv } = this.ctx;
    const c = this.ctx;
    const weapon = inv.weapon();
    if (weapon) await act.hold(weapon);
    for (let i = 0; i < 26; i++) {
      const t = this.hostiles(5).map((x) => ({ ...x, g: this.gap(x.e) })).sort((a, b) => a.g - b.g)[0];
      if (!t || t.g > 2.9) return false;
      await bot.lookAt(t.e.position.offset(0, (t.e.height ?? 1.8) * 0.6, 0), true);
      if (c.ticks - (this.swing ?? -100) >= this.charge(weapon)) { bot.attack(t.e); this.swing = c.ticks; await c.tick(2); return true; }
      await c.tick();
    }
    return false;
  }
  /**
   * Three blocks up under the open sky: a zombie or a husk reaches up one and a half, the arm reaches down three. On hard one
   * bare fight with a zombie costs half of all hearts, this one costs none. Not under fire: up there everybody can shoot.
   */
  async perch(e, k, pack) {
    const c = this.ctx;
    if (!this.bare() || !openSky(c) || loose(c) < 3 || k.shoots || k.flee || k.tall || /spider/.test(e.name) || c.bot.entity.isInWater || !c.bot.entity.onGround) return false;
    if (pack <= 1 && /^(stone|iron|diamond|netherite)_(sword|axe)$/.test(c.inv.weapon()?.name ?? "") && c.bot.health >= 16 && !k.blast) return false;
    const near = this.hostiles(18).filter((x) => this.canSee(x.e));
    if (near.some((x) => x.k.shoots || x.k.flee || /spider/.test(x.e.name)) || (this.gap(e) < 1.6 && e.name !== "wolf")) return false; // a pack of wolves outruns everybody: up at once, bitten or not
    this.step = "perch";
    const t0 = c.ticks, hp0 = c.bot.health;
    const { base, up } = await climb(c, 3, { move: 0 });
    const high = up >= (near.some((x) => x.k.blast) ? 3 : 2); // three blocks away a creeper does not light
    if (high) {
      try {
        c.bot.setControlState("sneak", true);
        // they come to the foot of the pillar by themselves
        for (let t = 0; t < 160 && this.hostiles(9).length && !this.hostiles(9).some((x) => this.gap(x.e) <= 2.9); t += 4) await c.tick(4);
        await this.above();
        if (c.bot.health < 14 && c.bot.food >= 18) for (let t = 0; t < 600 && c.bot.health < 18 && !this.hostiles(16).some((x) => x.k.shoots && this.canSee(x.e)); t += 10) await c.tick(10);
      } finally { c.bot.setControlState("sneak", false); }
      await descend(c, base);
    }
    c.journal.log("survive", { what: "perch", mob: e.name, up, ticks: c.ticks - t0, lost: +(hp0 - c.bot.health).toFixed(1), hp: +c.bot.health.toFixed(1), left: this.hostiles(9).length });
    return high;
  }
  /** On top of a pillar: whoever stands at its foot is hit from above until nobody is left within reach. */
  async above(limit = 5000) {
    const c = this.ctx, t0 = c.ticks;
    let last = c.ticks, hits = 0;
    while (c.ticks - t0 < limit && c.ticks - last < 100) {
      const list = this.hostiles(7).filter((x) => !x.k.shoots && x.e.position.y < c.bot.entity.position.y - 1.9);
      if (!list.length) break;
      if (list.some((x) => this.gap(x.e) <= 2.9) && (await this.blow())) { last = c.ticks; hits++; } else await c.tick(2);
    }
    if (hits) c.journal.log("survive", { what: "above", hits, ticks: c.ticks - t0, hp: +c.bot.health.toFixed(1), left: this.hostiles(7).length });
  }
  charge(weapon) { const n = weapon?.name ?? ""; return /sword/.test(n) ? 13 : /_axe/.test(n) ? 22 : /pickaxe/.test(n) ? 17 : 10; }

  /** Melee with the full attack cooldown, shield up between the blows, always at the one that is closest. */
  async fight(e, k) {
    this.step = "fight";
    const { bot, act, inv, nav } = this.ctx;
    const c = this.ctx;
    const weapon = inv.weapon();
    if (weapon) await act.hold(weapon);
    const shield = bot.inventory.slots[45]?.name === "shield";
    const speed = this.charge(weapon);
    const sky = openSky(c);
    const t0 = c.ticks;
    let hits = 0, seenAt = c.ticks, best = Infinity, bestAt = c.ticks, result = "done";
    let up = false;
    const guard = (on) => { if (!shield || on === up) return; if (on) bot.activateItem(true); else bot.deactivateItem(); up = on; };
    try {
      while (c.ticks - t0 < 500) {
        const near = this.hostiles(8).filter((x) => this.canSee(x.e)).map((x) => ({ ...x, g: this.gap(x.e) })).sort((a, b) => a.g - b.g);
        const first = bot.entities[e.id]?.isValid ? { e, k, g: this.gap(e) } : null;
        // a creeper goes before everybody else, and a lit one is met with the shield: facing it, the blast does nothing
        const boom = near.find((x) => x.k.blast && x.g < 6);
        if (boom && Number(boom.e.metadata?.[16] ?? -1) === 1 && boom.g < 5) {
          seenAt = bestAt = c.ticks;
          await bot.lookAt(boom.e.position.offset(0, 1.2, 0), true);
          guard(true);
          for (const k of ["forward", "sprint", "jump"]) bot.setControlState(k, false);
          bot.setControlState("back", this.safeBack(boom.e));
          await c.tick();
          continue;
        }
        const t = (boom && boom.g < 4.5 ? boom : near[0]) ?? (first && first.g < (k.near ?? 8) + 6 ? first : null);
        if (near.length || (first && this.canSee(e))) seenAt = c.ticks;
        if (!t || c.ticks - seenAt > 30) break;
        if (t.g < best - 0.4 || t.g <= 3.2) { best = Math.min(best, t.g); bestAt = c.ticks; }
        if (c.ticks - bestAt > (t.k.shoots ? 60 : 110)) { result = "unreached"; break; }
        // one blow away from trouble, or more of them than expected: behind a wall
        if ((bot.health <= 8 || near.filter((x) => !x.k.shoots).length > this.courage() + 1) && inv.countBlocks() >= 4 && !this.headWet()) {
          guard(false); nav.halt();
          if (await this.fort(t.e)) { await this.rest({ min: 60, max: 1200 }); break; }
        }
        await bot.lookAt(t.e.position.offset(0, (t.e.height ?? 1.8) * 0.6, 0), true);
        const ready = c.ticks - (this.swing ?? -100) >= speed;
        if (t.g <= 2.9 && ready) {
          guard(false);
          await c.tick();
          bot.attack(t.e);
          this.swing = c.ticks;
          hits++;
        } else guard(t.g < 12);
        // creeper: hit, step back, let the fuse die; others: hold the ground, walk up only to shooters.
        // Under the ground a step towards a zombie is a step into the cave it came from
        const back = t.k.blast && t.g < 3.2 && !ready;
        const fwd = t.g > 2.6 && (t.k.shoots || (sky && c.ticks - t0 > 80)) && !t.k.blast && this.safeStep(t.e);
        bot.setControlState("back", !!back && this.safeBack(t.e));
        bot.setControlState("forward", !!fwd);
        const wet = bot.entity.isInWater;
        bot.setControlState("jump", wet || (!!fwd && bot.entity.isCollidedHorizontally && bot.entity.onGround));
        if (wet && this.headWet() && (bot.oxygenLevel ?? 20) < 6) break; // the air alarm knows what to do
        await c.tick();
      }
    } finally { guard(false); nav.halt(); }
    c.journal.log("survive", { what: "fight", mob: e.name, hits, hp: bot.health, killed: !bot.entities[e.id] });
    return bot.entities[e.id] && !hits ? result : "done";
  }
  /** Eye to the nearest point of the mob's box: the distance the server checks for reach. */
  gap(e) {
    const eye = this.ctx.act.eye();
    const w = (e.width ?? 0.6) / 2, h = e.height ?? 1.8;
    const cl = (v, a, b) => Math.max(a, Math.min(b, v));
    const x = cl(eye.x, e.position.x - w, e.position.x + w), y = cl(eye.y, e.position.y, e.position.y + h), z = cl(eye.z, e.position.z - w, e.position.z + w);
    return Math.hypot(eye.x - x, eye.y - y, eye.z - z);
  }
  stepOk(dx, dz) {
    const { cells: C, nav } = this.ctx;
    const p = this.ctx.bot.entity.position;
    const x = Math.floor(p.x + dx), z = Math.floor(p.z + dz), y = nav.feet().y;
    C.refresh();
    return !!((C.at(x, y - 1, z) & F.STAND || C.at(x, y - 2, z) & F.STAND) && !(C.at(x, y, z) & F.LAVA) && !(C.at(x, y - 1, z) & F.LAVA));
  }
  safeStep(t) { const p = this.ctx.bot.entity.position; const d = Math.hypot(t.position.x - p.x, t.position.z - p.z) || 1; return this.stepOk((t.position.x - p.x) / d, (t.position.z - p.z) / d); }
  safeBack(t) { const p = this.ctx.bot.entity.position; const d = Math.hypot(t.position.x - p.x, t.position.z - p.z) || 1; return this.stepOk((p.x - t.position.x) / d, (p.z - t.position.z) / d); }

  /** Sit closed in until the health is back. */
  async rest({ min = 0, max = 2400, to = 18 } = {}) {
    this.step = "rest";
    const c = this.ctx;
    if (!c.nav.sealed() && c.inv.countBlocks() >= 4) await c.nav.bunker();
    // nothing to build with yet: a hole in the ground gives its own lid; asleep in the open one was found by a zombie
    if (!c.nav.sealed() && c.inv.countBlocks() < 4 && c.bot.entity.onGround && openSky(c) && !this.hostiles(12).some((x) => this.canSee(x.e))) await hole(c);
    const t0 = c.ticks;
    let hp = c.bot.health;
    while (c.ticks - t0 < max) {
      await c.act.douse();
      // hit through a hole in the wall: shut it, sitting still under fire was the end of two runs
      if (c.bot.health < hp - 1.5 && !c.nav.sealed() && c.inv.countBlocks() >= 2) await c.nav.bunker();
      hp = c.bot.health;
      if (c.bot.food < 18 && c.inv.food()) await c.act.eat();
      if (c.ticks - t0 >= min && c.bot.health >= to) break;
      if (c.bot.food < 18 && !c.inv.food()) break; // hearts come back from eighteen up: at seventeen one waited fifteen minutes behind every wall
      if ((c.bot.oxygenLevel ?? 20) < 12) break;
      const near = this.hostiles(c.nav.sealed() ? 3 : 9).find((x) => this.canSee(x.e));
      if (near) break;
      await c.tick(10);
    }
    if (c.bot.health < to) this.mute("rest", 1200);
  }

  /** Out of the water: straight up when the sky is there, else the shortest way to a pocket of air, digging if needed. */
  async surface() {
    if (await this.up()) await this.dryOut();
  }
  async up() {
    this.step = "surface";
    const c = this.ctx, { bot } = c;
    // a flooded cave under the ground: another way round next time
    if (!openSky(c)) { const p = bot.entity.position; this.spots = [...(this.spots ?? []), { x: p.x, y: p.y, z: p.z, r: 16, cost: 90, until: c.ticks + 6000 }]; }
    const ok = () => (bot.oxygenLevel ?? 20) >= 16;
    // straight up only when the water above ends in air, and only while it brings the head higher
    const shaft = () => { const f = c.nav.feet(), C = c.cells.refresh(); for (let y = f.y + 1; y < f.y + 24; y++) { const w = C.at(f.x, y, f.z); if (w & F.WATER) continue; return !!(w & F.PASS); } return false; };
    for (let t = 0, best = -1e9, at = 0; t < 160 && !ok() && shaft(); t++) {
      const y = bot.entity.position.y;
      if (y > best + 0.1) { best = y; at = t; }
      if (t - at > 15 && this.headWet()) break;
      // in the middle of the column: a head 0.2 off it hangs under the edge of the next one
      const f = c.nav.feet(), p = bot.entity.position, dx = f.x + 0.5 - p.x, dz = f.z + 0.5 - p.z, off = Math.hypot(dx, dz) > 0.1;
      if (off) await bot.look(Math.atan2(-dx, -dz), 0, true);
      bot.setControlState("forward", off);
      bot.setControlState("jump", true);
      await c.tick();
    }
    c.nav.halt();
    // the way in is known to be open, a pocket somewhere below is a guess that has drowned three
    const air = goal.air(c), d0 = this.dryAt, f0 = c.nav.feet();
    if (d0 && Math.hypot(d0.x - f0.x, d0.y - f0.y, d0.z - f0.z) < 40) air.h = (x, y, z) => 3 * Math.hypot(d0.x - x, d0.y - y, d0.z - z);
    if (!ok()) await c.nav.go(air, { timeout: 400, stall: 200, soft: true, plan: { maxNodes: 12000, swim: 6, dive: 0, breath: 110 } }); // every tick counts now, not the danger of diving
    for (let t = 0; t < 60 && !ok(); t++) { bot.setControlState("jump", !!bot.entity.isInWater); await c.tick(); }
    c.nav.halt();
    c.journal.log("survive", { what: "air", ok: ok(), hp: bot.health, at: c.where() });
    return ok();
  }
  /**
   * Air, and straight back down to the same flooded hole: sixteen times in a row, until the stage gave up or the bot drowned (seven
   * of forty runs). The third time at one place it is left: over to dry ground, and the work goes on from there.
   */
  async dryOut() {
    const c = this.ctx, p = c.bot.entity.position, now = c.ticks;
    this.soaked = [...(this.soaked ?? []).filter((q) => now - q.t < 2400 && Math.hypot(q.x - p.x, q.z - p.z) < 18), { x: p.x, z: p.z, t: now }];
    if (this.soaked.length < 3) return;
    this.soaked = [];
    this.spots = [...(this.spots ?? []), { x: p.x, y: p.y, z: p.z, r: 16, cost: 90, until: now + 9000 }];
    const C = c.cells.refresh(), x0 = p.x, z0 = p.z;
    const dry = (x, y, z) => { for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) for (const dy of [-1, 0, 1]) if (C.at(x + dx, y + dy, z + dz) & F.WATER) return false; return !!(C.at(x, y - 1, z) & F.STAND); };
    const far = (x, z) => Math.hypot(x + 0.5 - x0, z + 0.5 - z0);
    const target = { done: (x, y, z) => far(x, z) >= 17 && dry(x, y, z), h: (x, y, z) => Math.max(0, 17 - far(x, z)) * 4 };
    // the alarms are off in here, and "surface" tells the guard that somebody looks after the air: nobody did, and one drowned on the way to dry land
    let went = false;
    // a drowned at the heels: that comes first, the alarms are off in here
    const hp = c.bot.health, bitten = () => c.bot.health < hp - 1.5 && this.hostiles(6).length > 0;
    for (let k = 0; k < 5 && !went; k++) {
      this.step = "dry";
      went = await c.nav.go(target, k % 2 ? { mode: "mole", timeout: 1500, stall: 400, soft: true, until: bitten, plan: { maxNodes: 40000 } } : { timeout: 900, stall: 300, soft: true, until: bitten, plan: { maxNodes: 30000, swim: 8, dive: 60 } });
      if (bitten()) { went = false; break; }
      if ((c.bot.oxygenLevel ?? 20) < 14 && this.headWet() && !(await this.up())) break;
    }
    c.journal.log("survive", { what: "dry", ok: !!went, from: [Math.round(x0), Math.round(z0)], at: c.where() });
  }
  async outOfLava() {
    const c = this.ctx;
    const C = c.cells;
    const f = c.nav.feet();
    let best = null;
    C.refresh();
    for (let dx = -4; dx <= 4; dx++) for (let dz = -4; dz <= 4; dz++) for (let dy = -1; dy <= 2; dy++) {
      const x = f.x + dx, y = f.y + dy, z = f.z + dz;
      if (!(C.at(x, y - 1, z) & F.STAND) || C.at(x, y, z) & F.LAVA || !(C.at(x, y, z) & F.PASS) || C.at(x, y + 1, z) & F.LAVA || !(C.at(x, y + 1, z) & F.PASS)) continue;
      const d = Math.abs(dx) + Math.abs(dz) + Math.abs(dy) * 1.5;
      if (!best || d < best.d) best = { x, y, z, d };
    }
    for (let t = 0; t < 60; t++) {
      if (best) { const p = c.bot.entity.position; await c.bot.look(Math.atan2(-(best.x + 0.5 - p.x), -(best.z + 0.5 - p.z)), 0, true); }
      c.bot.setControlState("forward", true);
      c.bot.setControlState("jump", true);
      await c.tick();
      const g = c.nav.feet();
      C.refresh();
      if (!(C.at(g.x, g.y, g.z) & F.LAVA) && c.bot.entity.onGround) break;
    }
  }
}
