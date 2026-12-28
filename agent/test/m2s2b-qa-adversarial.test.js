// m2s-2b-qa adversarial suite for pinned range c910f77..5f91a42 (TEMP_SAME_FAMILY_QA)
import test, { after, before, describe } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { setImmediate as flush } from "node:timers/promises";
import { Vec3 } from "vec3";

const rootUrl = new URL("../../", import.meta.url), rootDir = fileURLToPath(rootUrl);
const netherRel = "agent/src/stages/nether/";
const travelPath = path.join(rootDir, netherRel + "travel.js");
const tunnelPath = path.join(rootDir, netherRel + "tunnel-escape.js");
const readText = (f) => readFileSync(f, "utf8");
const eq = assert.deepStrictEqual;
const ok = (v, m) => assert.ok(v, m);
const K = (x, y, z) => `${x},${y},${z}`;
const V = (x, y, z) => new Vec3(x, y, z);
const countLines = (s) => (s.endsWith("\n") ? s.slice(0, -1) : s).split("\n").length;
const PB = (name) => ({ name, boundingBox: /^(air|cave_air|void_air|lava|flowing_lava|fire|soul_fire|nether_portal|water|flowing_water)$/.test(name) ? "empty" : "block" });

async function loadLive(file, mutate = null, expose = "") {
  const src = readText(file);
  const source = (mutate ? mutate(src) : src) + (expose ? `\n${expose}` : "");
  const url = new URL(`${pathToFileURL(file).href}?qa_m2s2b=${Date.now()}_${Math.floor(Math.random() * 1e6)}`).href;
  const hook = registerHooks({ load(id, context, next) { if (id !== url) return next(id, context); return { format: "module", source, shortCircuit: true }; } });
  try { return await import(url); } finally { hook.deregister(); }
}
const rep = (source, from, to) => {
  if (!source.includes(from)) throw new Error(`mutant anchor missing: ${from.slice(0, 64)}`);
  return source.slice(0, source.indexOf(from)) + to + source.slice(source.indexOf(from) + from.length);
};
async function matrix(cases) {
  const errs = [];
  for (const [label, run] of Object.entries(cases)) {
    try { await run(); } catch (e) { errs.push(`${label} -> ${e.message || e}`); }
  }
  if (errs.length) assert.fail(errs.join("\n"));
}
const H = await import(pathToFileURL(path.join(rootDir, "agent/src/core/hazards.js")).href);
const TE = await import(pathToFileURL(tunnelPath).href);
const TRv = await loadLive(travelPath, null, "export { scoutGoto };");

function pick(name, slot, opts = {}) {
  if (opts.nbtDamage != null) return { name, slot, count: 1, nbt: { type: "compound", value: { Damage: { type: "int", value: opts.nbtDamage } } } };
  const max = name === "iron_pickaxe" ? 250 : 131;
  return { name, slot, count: 1, maxDurability: max, durabilityUsed: max - (opts.uses ?? max), used: 0 };
}
const SHELF_PATH = [[0.5, 64, 0.5], [1.5, 64, 0.5], [2.5, 64, 0.5], [3.5, 64, 0.5], [3.5, 64, 1.5], [3.5, 64, 2.5]];

function mkBot(opts = {}) {
  const { blocks = new Map(), def = () => PB("cave_air"), pos = [0.5, 64, 0.5], dim = "minecraft:the_nether", items = [], held = null, digHook = null, walkPath = null, setGoal = null } = opts;
  const bot = new EventEmitter();
  const st = { digs: [], equips: [], goals: [], lockDuringGoal: [], canDigDuringGoal: [], controls: [], ctrl: {}, walk: [], ironHits: 0, badLock: 0, badSneak: 0 };
  const at = (x, y, z) => (blocks.has(K(x, y, z)) ? blocks.get(K(x, y, z)) : def(x, y, z));
  Object.assign(bot, {
    entity: { position: V(...pos), velocity: V(0, 0, 0), onGround: true, eyeHeight: 1.62, yaw: 0, pitch: 0 },
    game: { dimension: dim }, health: 20, food: 20, quickBarSlot: 0, heldItem: held, entities: {}, qa: st,
    inventory: { slots: [], items: () => items },
    blockAt(p) { const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z); return { ...at(x, y, z), position: V(x, y, z) }; },
    findBlocks: () => [], findBlock: () => null,
    setControlState(k, v) { st.controls.push([k, v]); st.ctrl[k] = v; },
    clearControlStates() { for (const k of Object.keys(st.ctrl)) { st.ctrl[k] = false; st.controls.push([k, false]); } },
    stopDigging() {}, async look() {}, async lookAt() {}, activateItem() {}, deactivateItem() {}, async attack() {},
    async equip(it) { st.equips.push(it); bot.heldItem = it; return true; },
    async dig(block) {
      const p = [Math.floor(block.position.x), Math.floor(block.position.y), Math.floor(block.position.z)], h = bot.heldItem;
      st.digs.push({ p, held: h?.name || null, lock: bot._toolLock === true });
      if (h?.name === "iron_pickaxe") st.ironHits += 1;
      if (h && h.maxDurability != null) h.durabilityUsed = (h.durabilityUsed || 0) + 1;
      blocks.set(K(...p), PB("air"));
      if (digHook) digHook(p, bot, st, blocks);
      return true;
    },
    pathfinder: {
      movements: { _ours: true, canDig: true }, goal: null, isBuilding: () => false,
      setGoal(goal) {
        this.goal = goal;
        if (!goal) return;
        st.goals.push(goal);
        st.lockDuringGoal.push(bot._cliffSneakLock === true);
        st.canDigDuringGoal.push(this.movements.canDig);
        if (setGoal) return setGoal(goal, bot, st, this);
        if (bot._cliffSneakLock === true) {
          queueMicrotask(() => {
            const route = walkPath && walkPath.length ? walkPath : [[Number(goal.x), Number(goal.y), Number(goal.z)]];
            for (const [x, y, z] of route) {
              bot.entity.position = V(x, y, z);
              bot.emit("physicsTick");
              st.walk.push([x, y, z]);
              if (bot._cliffSneakLock !== true) st.badLock += 1;
              if (st.ctrl.sneak !== true) st.badSneak += 1;
            }
            bot.emit("goal_reached", goal);
          });
        } else {
          queueMicrotask(() => {
            bot.emit("physicsTick");
            if (this.goal !== goal) return;
            bot.entity.position = V(Number(goal.x) + 0.5, Number(goal.y), Number(goal.z) + 0.5);
            bot.emit("goal_reached", goal);
          });
        }
      },
    },
  });
  return bot;
}

function shelfBlocks() {
  const blocks = new Map();
  for (const [x, z] of [[0, 0], [1, 0], [2, 0], [3, 0], [3, 1], [3, 2], [4, 2], [5, 2]]) blocks.set(K(x, 63, z), PB("netherrack"));
  for (const x of [4, 5]) { blocks.set(K(x, 64, 2), PB("basalt")); blocks.set(K(x, 65, 2), PB("basalt")); }
  return blocks;
}
function mkShelf(opts = {}) {
  const { items = [pick("iron_pickaxe", 1, { uses: 250 }), pick("stone_pickaxe", 2, { uses: 131 })], digHook = null } = opts;
  const blocks = shelfBlocks();
  const bot = mkBot({ blocks, items, digHook, walkPath: SHELF_PATH, pos: [0.5, 64, 0.5] });
  const course = {}, ctx = { state: {}, gotoBudget: { count: 0, used: 0, max: 2 }, log: () => {} };
  const calls = [];
  const scoutGoto = (...args) => {
    calls.push({ target: { ...args[2] }, timeoutMs: args[3], locked: args[4] === true, lockedArg: args[4], opts: typeof args[4] === "object" ? args[4] : args[5] });
    return TRv.scoutGoto(...args);
  };
  const env = { me: { x: 0.5, y: 64, z: 0.5 }, bfs: { cells: [{ x: 3, y: 64, z: 2 }], exhausted: true }, course, forcedRelocate: true, timeoutMs: 7000, scoutGoto };
  return { blocks, bot, st: bot.qa, course, ctx, calls, scoutGoto, env };
}

async function qa1(api = TE) {
  const s = mkShelf();
  const { bot, st, course, ctx, calls } = s;
  let cliffAz = 0;
  for (let k = 0; k < 8; k += 1) {
    const th = (k * Math.PI) / 4;
    const x = Math.floor(0.5 + Math.cos(th) * 2), z = Math.floor(0.5 + Math.sin(th) * 2);
    if (H.netherCliffColumn(bot, x, 64, z)) {
      cliffAz += 1;
      for (let y = 58; y <= 63; y += 1) eq(bot.blockAt(V(x, y, z)).boundingBox, "empty", "shelf void y-1..y-6");
    }
  }
  eq(cliffAz, 7, "1-block shelf over cave_air: 7/8 azimuths void");
  const res = await api.tunnelEscapeStep(bot, ctx, s.env);
  eq(calls.length, 2, "locked retry must be called once after goal superseded");
  eq(calls[0].locked, false, "first attempt unlocked");
  eq(calls[0].lockedArg, { range: 1 }, "first attempt range arg");
  eq(calls[0].timeoutMs, 4500, "first attempt timeout min(7000,4500)");
  eq(calls[1].locked, true, "retry locked");
  eq(calls[1].lockedArg, true, "retry locked flag true");
  eq(calls[1].opts, { range: 1 }, "retry range 1");
  eq(calls[1].timeoutMs, 3000, "retry timeout min(7000,3000)");
  eq(calls[1].target, calls[0].target, "retry targets same anchor");
  eq(st.goals.length, 2, "only two approach goals; step-goto skipped at 2/2");
  for (const g of st.goals) { eq([g.x, g.y, g.z], [3, 64, 2], "GoalNear anchor"); ok(Math.abs(g.rangeSq - 1) < 1e-9, "GoalNear range=1"); }
  eq(st.lockDuringGoal, [false, true], "_cliffSneakLock only during locked retry");
  eq(st.canDigDuringGoal[0], false); eq(st.canDigDuringGoal[1], false, "canDig disabled during scout goto");
  eq(bot.pathfinder.movements.canDig, true, "canDig restored after retry");
  eq(st.walk, SHELF_PATH, "walked solid L-corridor to anchor");
  eq(st.badLock, 0, "lock held during locked walk");
  eq(st.badSneak, 0, "sneak true during locked walk");
  eq(st.controls.filter(([k, v]) => (k === "sprint" || k === "jump") && v === true), [], "sprint/jump never true");
  ok(st.walk.every(([x, y, z]) => y === 64 && bot.blockAt(V(Math.floor(x), 63, Math.floor(z))).boundingBox === "block"), "no fall off shelf");
  ok([...s.blocks.values()].every((b) => !/lava/.test(b.name)), "no lava on shelf");
  eq(res.status, "acted", "locked retry must produce acted tunnel");
  eq(res.reason, "tunnel-escape"); eq(res.carved, 2); eq(res.stepped, false);
  eq(ctx.gotoBudget.count, 2, "gotoBudget.count === 2"); ok(ctx.gotoBudget.count <= 2, "gotoBudget <= 2");
  eq(st.digs.map((d) => d.p), [[4, 64, 2], [4, 65, 2]], "feet+head basalt carved");
  ok(st.digs.every((d) => d.held === "stone_pickaxe" && d.lock === true), "stone_pickaxe under _toolLock");
  eq(st.ironHits, 0, "0 iron hits");
  const iron = bot.inventory.items().find((i) => i.name === "iron_pickaxe"), stone = bot.inventory.items().find((i) => i.name === "stone_pickaxe");
  eq(iron.durabilityUsed, 0, "0 iron wear"); eq(stone.durabilityUsed, 2, "stone wear 2");
  ok(!Object.prototype.hasOwnProperty.call(bot, "_toolLock"), "_toolLock restored absent");
  eq(bot._cliffSneakLock, undefined, "_cliffSneakLock restored");
  eq(st.ctrl.sneak, false, "sneak cleared after race");
  const ctx2 = { state: {}, gotoBudget: { count: 0, used: 0, max: 2 }, log: () => {} };
  const env2 = { me: { x: 3.5, y: 64, z: 2.5 }, bfs: { cells: [{ x: 3, y: 64, z: 2 }, { x: 4, y: 64, z: 2 }], exhausted: true }, course, forcedRelocate: true, timeoutMs: 7000, scoutGoto: s.scoutGoto };
  const res2 = await api.tunnelEscapeStep(bot, ctx2, env2);
  eq(calls.length, 3, "next tick issues step-goto only");
  eq(calls[2].locked, false, "step-goto unlocked");
  eq(calls[2].target, { x: 5.5, y: 64, z: 2.5 }, "step-goto into carved column");
  eq(res2.status, "acted", "next tick continues progress");
  eq(res2.carved, 2); eq(res2.stepped, true);
  eq(st.digs.slice(2).map((d) => d.p), [[5, 64, 2], [5, 65, 2]], "next wall carved");
  eq([bot.entity.position.x, bot.entity.position.y, bot.entity.position.z], [5.5, 64, 2.5], "bot advanced");
  eq(ctx2.gotoBudget.count, 1, "step-goto spent 1/2");
  ok(!Object.prototype.hasOwnProperty.call(bot, "_toolLock"), "_toolLock restored after next tick");
  eq(st.ironHits, 0, "0 iron hits overall");
}

function twoAnchorWorld() {
  const blocks = new Map();
  for (const x of [0, 4]) { blocks.set(K(x, 63, 1), PB("netherrack")); blocks.set(K(x, 64, 1), PB("basalt")); blocks.set(K(x, 65, 1), PB("basalt")); }
  return { blocks, cells: [{ x: 0, y: 64, z: 0 }, { x: 4, y: 64, z: 0 }], me: { x: 2.5, y: 64, z: 0.5 } };
}
function mkStub(handler, meta = { totalGoto: 0 }) {
  const calls = [];
  const scoutGoto = async (bot, ctx, target, timeoutMs, locked = false, opts = {}) => {
    meta.totalGoto += 1;
    calls.push({ target: { ...target }, timeoutMs, locked: locked === true, lockedArg: locked, opts: typeof locked === "object" ? locked : opts });
    const gb = ctx?.gotoBudget, spent = Number(gb?.count ?? gb?.used ?? 0), limit = gb ? Math.min(2, Number(gb?.max ?? 2)) : 2;
    if (gb && spent >= limit) return { ok: false, message: "goto budget spent" };
    if (gb) gb.count = spent + 1;
    return handler(target, locked === true, typeof locked === "object" ? locked : opts, calls.length);
  };
  return { calls, scoutGoto, meta };
}

async function qa2a(api = TE) {
  const w = twoAnchorWorld();
  const bot = mkBot({ blocks: w.blocks, pos: [2.5, 64, 0.5], items: [pick("stone_pickaxe", 2, { uses: 131 })] });
  const course = {}, ctx = { state: {}, gotoBudget: { count: 0, used: 0, max: 2 }, log: () => {} };
  const stub = mkStub((t, locked, o, n) => (n === 1 ? { ok: false, message: "goal superseded" } : { ok: false, message: "pathfinder timeout" }));
  const env = { me: w.me, bfs: { cells: w.cells, exhausted: true }, course, forcedRelocate: true, timeoutMs: 7000, scoutGoto: stub.scoutGoto };
  const r1 = await api.tunnelEscapeStep(bot, ctx, env);
  eq(stub.calls.length, 2, "superseded then one locked retry");
  eq(stub.calls[0].locked, false); eq(stub.calls[0].lockedArg, { range: 1 }); eq(stub.calls[0].timeoutMs, 4500);
  eq(stub.calls[1].locked, true); eq(stub.calls[1].opts, { range: 1 }); eq(stub.calls[1].timeoutMs, 3000);
  eq(stub.calls[1].target, stub.calls[0].target, "retry same anchor");
  eq(ctx.gotoBudget.count, 2, "budget 2/2");
  eq(r1.status, "blocked"); eq(r1.reason, "tunnel-approach"); ok(/pathfinder timeout/.test(r1.message), "reports retry failure");
  const ax1 = Math.floor(stub.calls[0].target.x), az1 = Math.floor(stub.calls[0].target.z), key1 = `${ax1},64,${az1}|*`;
  ok(Number(course.tunnelBans?.[key1]) > Date.now(), "failed retry bans anchor in tunnelBans");
  const ctx2 = { state: {}, gotoBudget: { count: 0, used: 0, max: 2 }, log: () => {} };
  const r2 = await api.tunnelEscapeStep(bot, ctx2, { ...env, bfs: { cells: w.cells, exhausted: true }, course, forcedRelocate: true, scoutGoto: stub.scoutGoto });
  eq(stub.calls.length, 3, "next tick non-superseded failure does not retry");
  const ax2 = Math.floor(stub.calls[2].target.x), az2 = Math.floor(stub.calls[2].target.z);
  ok(`${ax2},${az2}` !== `${ax1},${az1}`, "next tick selects alternative anchor");
  ok(Number(course.tunnelBans?.[`${ax2},64,${az2}|*`]) > Date.now(), "alternative anchor banned after failure");
  eq(r2.status, "blocked");
}

async function qa2b(api = TE) {
  for (const msg of ["pathfinder timeout", "no path"]) {
    const w = twoAnchorWorld();
    const bot = mkBot({ blocks: w.blocks, pos: [2.5, 64, 0.5], items: [pick("stone_pickaxe", 2, { uses: 131 })] });
    const course = {}, ctx = { state: {}, gotoBudget: { count: 0, used: 0, max: 2 }, log: () => {} };
    const stub = mkStub(() => ({ ok: false, message: msg }));
    const r = await api.tunnelEscapeStep(bot, ctx, { me: w.me, bfs: { cells: w.cells, exhausted: true }, course, forcedRelocate: true, timeoutMs: 7000, scoutGoto: stub.scoutGoto });
    eq(stub.calls.length, 1, `non-superseded "${msg}" must not retry`);
    eq(stub.calls[0].locked, false); eq(ctx.gotoBudget.count, 1, "one goto only");
    const key = `${Math.floor(stub.calls[0].target.x)},64,${Math.floor(stub.calls[0].target.z)}|*`;
    ok(Number(course.tunnelBans?.[key]) > Date.now(), "anchor banned immediately");
    eq(r.status, "blocked"); eq(r.reason, "tunnel-approach"); ok(r.message.includes(msg), "error propagated");
  }
}

async function qa2c(api = TE) {
  const w = twoAnchorWorld();
  const bot = mkBot({ blocks: w.blocks, pos: [2.5, 64, 0.5], items: [pick("stone_pickaxe", 2, { uses: 131 })] });
  const course = {}, ctx = { state: {}, gotoBudget: { count: 1 }, log: () => {} };
  const meta = { totalGoto: 1 };
  const stub = mkStub(() => ({ ok: false, message: "goal superseded" }), meta);
  const r = await api.tunnelEscapeStep(bot, ctx, { me: w.me, bfs: { cells: w.cells, exhausted: true }, course, forcedRelocate: true, timeoutMs: 7000, scoutGoto: stub.scoutGoto });
  eq(stub.calls.length, 1, "locked retry not called at budget 2/2");
  eq(ctx.gotoBudget.count, 2, "budget 2/2 after first attempt");
  eq(meta.totalGoto, 2, "totalGoto === 2 <= 2");
  ok(meta.totalGoto <= 2, "strict gotoBudget <= 2");
  eq(stub.calls[0].locked, false);
  const key = `${Math.floor(stub.calls[0].target.x)},64,${Math.floor(stub.calls[0].target.z)}|*`;
  ok(Number(course.tunnelBans?.[key]) > Date.now(), "anchor banned when budget blocks retry");
  eq(r.status, "blocked"); eq(r.reason, "tunnel-approach");
}

async function qa3a() {
  for (const [mode, prevLock] of [["sync", false], ["async", undefined]]) {
    const bot = mkBot({ blocks: shelfBlocks(), items: [], pos: [0.5, 64, 0.5] });
    H.installNetherCliffControlLock(bot);
    bot._cliffSneakLock = prevLock;
    const ctx = { state: {}, gotoBudget: { count: 0, used: 0, max: 2 }, log: () => {} };
    const target = { x: 3.5, y: 64, z: 2.5 };
    if (mode === "sync") {
      bot.pathfinder.setGoal = function (goal) {
        this.goal = goal;
        if (!goal) return;
        bot.emit("physicsTick");
        throw new Error("sync setGoal boom");
      };
      const out = await TRv.scoutGoto(bot, ctx, target, 3000, true, { range: 1 });
      eq(out.ok, false, "sync throw returns failed result");
      ok(/sync setGoal boom/.test(out.message), "sync throw message propagated");
    } else {
      ctx.control = { exec: async () => { bot.emit("physicsTick"); throw new Error("async control boom"); } };
      ctx.token = "qa-token";
      await assert.rejects(TRv.scoutGoto(bot, ctx, target, 3000, true, { range: 1 }), /async control boom/);
    }
    eq(bot._cliffSneakLock, prevLock, `${mode}: _cliffSneakLock restored to prevLock`);
    eq(bot.qa.ctrl.sneak, false, `${mode}: sneak cleared`);
    ok(bot.qa.controls.some(([k, v]) => k === "sneak" && v === false), `${mode}: setControlState(sneak,false)`);
    ok(bot.qa.controls.some(([k, v]) => k === "sneak" && v === true), `${mode}: lock engaged sneak before throw`);
  }
}

async function qa3b() {
  const s = mkShelf({ items: [pick("iron_pickaxe", 1, { uses: 250 }), pick("stone_pickaxe", 2, { nbtDamage: 131 })] });
  const res = await TE.tunnelEscapeStep(s.bot, s.ctx, s.env);
  eq(s.calls.length, 2, "locked retry approach happens before broken-pick refusal");
  eq(s.calls[1].locked, true); eq(s.ctx.gotoBudget.count, 2, "2 gotos spent on approach");
  eq(res.status, "blocked"); eq(res.reason, "tunnel-no-pick", "broken stone pick refused");
  eq(s.st.digs.length, 0, "0 digs with broken stone pick");
  eq(s.st.ironHits, 0, "0 iron hits");
  const iron = s.bot.inventory.items().find((i) => i.name === "iron_pickaxe"), stone = s.bot.inventory.items().find((i) => i.name === "stone_pickaxe");
  eq(iron.durabilityUsed, 0, "0 iron wear"); eq(stone.durabilityUsed ?? 0, 0, "stone not worn");
  ok(!Object.prototype.hasOwnProperty.call(s.bot, "_toolLock"), "_toolLock restored (absent)");
  eq(s.bot._cliffSneakLock, undefined, "lock restored after approach");
}

async function qa3c() {
  const s = mkShelf({ digHook: (p, bot, st, blocks) => { if (p[1] === 64) blocks.set(K(4, 65, 3), PB("lava")); } });
  const res = await TE.tunnelEscapeStep(s.bot, s.ctx, s.env);
  eq(s.calls.length, 2, "locked retry approach before dynamic lava");
  eq(s.st.digs.length, 1, "only feet block dug; head side lava stops second");
  eq(s.st.digs[0].p, [4, 64, 2]); eq(s.st.digs[0].held, "stone_pickaxe"); eq(s.st.digs[0].lock, true);
  eq(s.blocks.get(K(4, 65, 2)).name, "basalt", "head block untouched");
  eq(s.blocks.get(K(4, 65, 3)).name, "lava", "dynamic head-side lava present");
  eq(res.status, "acted"); eq(res.reason, "tunnel-escape"); eq(res.carved, 1); eq(res.stepped, false);
  eq(s.st.ironHits, 0, "0 iron hits under dynamic lava");
  ok(!Object.prototype.hasOwnProperty.call(s.bot, "_toolLock"), "_toolLock restored");
  const ob = mkBot({ blocks: shelfBlocks(), items: [pick("stone_pickaxe", 2, { uses: 131 })], dim: "minecraft:overworld" });
  const course = { tunnelActive: true, tunnelOrigin: { x: 0.5, y: 64, z: 0.5 } };
  let gotos = 0;
  const out = await TE.tunnelEscapeStep(ob, { state: {}, gotoBudget: { count: 0, used: 0, max: 2 }, log: () => {} }, { me: { x: 0.5, y: 64, z: 0.5 }, bfs: { cells: [{ x: 3, y: 64, z: 2 }], exhausted: true }, course, forcedRelocate: true, scoutGoto: async () => { gotos += 1; return { ok: true }; } });
  eq(out, null, "overworld tunnelEscapeStep null");
  eq(course.tunnelActive, false, "overworld tunnelActive reset");
  eq(gotos, 0, "overworld 0 tunnel goto calls"); eq(ob.qa.digs.length, 0, "overworld 0 digs");
}

describe("m2s-2b-qa adversarial audit c910f77..5f91a42", () => {
  const warnings = [], onWarn = (w) => warnings.push(String(w?.message || w));
  before(() => process.on("warning", onWarn));
  after(() => { process.off("warning", onWarn); eq(warnings, []); });

  test("[QA-1] 1-block shelf over cave_air: superseded then locked cliff-sneak retry solves approach and carves", async () => {
    await qa1(TE);
  });

  test("[QA-2] retry refusal bans anchor, non-superseded errors do not retry, budget 2/2 blocks retry", async () => {
    await matrix({ a: () => qa2a(TE), b: () => qa2b(TE), c: () => qa2c(TE) });
  });

  test("[QA-3] safety invariants under locked retry: throw unwind, broken NBT pick, dynamic lava, overworld", async () => {
    await matrix({ a: () => qa3a(), b: () => qa3b(), c: () => qa3c() });
  });

  test("[QA-4] negative control: two in-memory tunnel-escape mutations must fail baseline invariants", async () => {
    await qa1(TE);
    await qa2c(TE);
    const teSrc = readText(tunnelPath);
    const retryLine = 'if (!approach?.ok && /goal superseded/i.test(String(approach?.message || approach?.reason || "")) && gotoBudgetLeft(ctx)) approach = await env.scoutGoto(bot, ctx, anchorPos, Math.min(timeoutMs, 3000), true, { range: 1 });';
    ok(teSrc.includes(retryLine), "locked retry anchor present");
    const mutNoRetry = await loadLive(tunnelPath, (s) => rep(s, retryLine, "/* qa mutant: locked retry removed */"));
    await assert.rejects(qa1(mutNoRetry), /locked retry must be called|locked retry must produce acted tunnel/i);
    const budgetAnchor = " && gotoBudgetLeft(ctx)) approach = await env.scoutGoto(bot, ctx, anchorPos, Math.min(timeoutMs, 3000), true, { range: 1 });";
    ok(teSrc.includes(budgetAnchor), "gotoBudgetLeft anchor present");
    const mutNoBudget = await loadLive(tunnelPath, (s) => rep(s, budgetAnchor, ") approach = await env.scoutGoto(bot, ctx, anchorPos, Math.min(timeoutMs, 3000), true, { range: 1 });"));
    await assert.rejects(qa2c(mutNoBudget), /locked retry not called|totalGoto/i);
  });

  test("[QA-5] pinned c910f77..5f91a42 audit, frozen cores, DAG, seed literals and hygiene", async () => {
    const git = (...args) => execFileSync("git", args, { cwd: rootDir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    eq(git("branch", "--show-current").trim(), "work/legit-dragon");
    const stat = git("diff", "--numstat", "c910f77", "5f91a42", "--", "agent/src/").trim().split("\n").map((l) => l.split("\t"));
    eq(stat.length, 1, "exactly one src file changed");
    eq(stat[0], ["3", "3", "agent/src/stages/nether/tunnel-escape.js"], "+3/-3 tunnel-escape only");
    const tunnelLive = readText(tunnelPath);
    eq(countLines(tunnelLive), 319, "tunnel-escape 319 lines");
    ok(countLines(tunnelLive) <= 350, "tunnel-escape <= 350 lines");
    const untouched = ["agent/src/stages/nether/travel.js", "agent/src/core/hazards.js", "agent/src/core/move.js", "agent/src/core/equip.js", "agent/src/core/dig.js", "agent/src/actions.js", "agent/src/combat-reflex.js", "agent/src/combat", "agent/src/stages/overworld/portal.js", "agent/src/stages/overworld/portal", "agent/src/stages/overworld/speedrun-cast.js", "agent/src/stages/nether/economy-turbo.js", "agent/test"];
    eq(git("diff", "--name-only", "c910f77", "5f91a42", "--", ...untouched), "", "0 diff in protected paths");
    const frozen = ["agent/src/progression.js", "agent/src/selftest.js", "agent/src/insurance.js"];
    eq(git("diff", "--numstat", "875ed33", "5f91a42", "--", ...frozen), "", "3 frozen cores 875ed33..5f91a42");
    eq(git("diff", "--numstat", "c910f77", "5f91a42", "--", ...frozen), "", "3 frozen cores c910f77..5f91a42");
    const castRel = "agent/src/stages/overworld/speedrun-cast.js";
    const castSrc = readText(path.join(rootDir, castRel));
    ok(castSrc.split("\n")[699].startsWith("export async function coolStarterPadStep("), "coolStarterPadStep at :700");
    eq(castSrc.match(/^import\b.*$/gm), ['import { Vec3 } from "vec3";'], "cast Vec3-only import");
    const castApi = await import(pathToFileURL(path.join(rootDir, castRel)).href);
    eq(Object.keys(castApi).length, 18, "cast 18 exports");
    ok(Object.isFrozen(castApi.SPEEDRUN_MOLD_PLAN) && castApi.SPEEDRUN_MOLD_PLAN.frame.length > 0 && castApi.SPEEDRUN_MOLD_PLAN.phases.length > 0, "frozen mold plan");
    eq(countLines(readText(path.join(rootDir, "agent/src/stages/nether/economy-turbo.js"))), 350, "economy-turbo 350 lines");
    const tree = git("ls-tree", "-r", "--name-only", "5f91a42", "--", "agent/src/stages/nether/").trim().split("\n").filter((f) => f.endsWith(".js"));
    ok(tree.includes("agent/src/stages/nether/tunnel-escape.js"), "pinned nether tree includes tunnel-escape");
    const relEdges = (s) => [...new Set([...s.matchAll(/\bfrom\s*["'](\.[^"']+)["']/g)].map((m) => m[1]))];
    const contents = Object.fromEntries(tree.map((rel) => [path.join(rootDir, rel), git("show", `5f91a42:${rel}`)]));
    const graph = Object.fromEntries(Object.entries(contents).map(([f, s]) => [f, relEdges(s).map((spec) => path.resolve(path.dirname(f), spec))]));
    const cycles = [], painted = {};
    const visit = (u, stack) => { painted[u] = 1; for (const v of graph[u] || []) { if (painted[v] === 1) cycles.push([...stack, v]); else if (!painted[v] && contents[v] != null) visit(v, [...stack, v]); } painted[u] = 2; };
    for (const f of Object.keys(contents)) if (!painted[f]) visit(f, [f]);
    eq(cycles.map((c) => c.map((f) => path.basename(f)).join(">")), [], "nether import DAG acyclic");
    eq(relEdges(contents[tunnelPath]).filter((s) => /travel/.test(s)), [], "tunnel-escape never imports travel.js");
    const added = git("diff", "-U0", "c910f77", "5f91a42", "--", "agent/src/").split("\n").filter((l) => /^\+(?!\+)/.test(l)).map((l) => l.slice(1));
    ok(added.length === 3, "diff adds exactly 3 lines");
    for (const line of added) ok(!/\b[xyz]\s*[:=]\s*-?\d/.test(line), "no absolute coordinate field: " + line.slice(0, 90));
    const delta = added.join("\n");
    for (const seed of ["25.3", "9.64", "28,35,-12", "-14.5", "19,41,10", "23.73", "42,9", "24,43", "-17,5"]) ok(!delta.includes(seed), "no seed literal " + seed);
    const triples = [...delta.matchAll(/(?:-?\d+(?:\.\d+)?\s*,\s*){2}-?\d+(?:\.\d+)?/g)].map((m) => m[0]);
    eq(triples.filter((t) => t.split(",").some((n) => Math.abs(Number(n)) > 1)), [], "no absolute coordinate triples");
    const self = readText(fileURLToPath(import.meta.url));
    ok(countLines(self) <= 450, "test file <= 450 lines: " + countLines(self));
    ok(self.endsWith("\n") && !self.endsWith("\n\n"), "clean EOF");
    assert.doesNotMatch(self, /[ \t]+\n|\bsetTimeout\s*\(/, "no trailing whitespace or real timers");
    assert.doesNotMatch(self, /\bHEAD\b/, "no floating ref");
    const diffLines = self.split("\n").filter((l) => /git\("diff"/.test(l));
    ok(diffLines.length >= 5, "pinned git diff calls present");
    for (const l of diffLines) ok(/(?:"c910f77"|"875ed33"), "5f91a42"/.test(l), "floating git diff: " + l.slice(0, 90));
    eq((self.match(/process\.on\("warning"/g) || []).length, 1, "one describe-scoped warning on");
    eq((self.match(/process\.off\("warning"/g) || []).length, 1, "one describe-scoped warning off");
    assert.match(self, /^  before\(\(\) => process\.on\("warning", onWarn\)\);$/m, "describe-scoped before");
    assert.match(self, /^  after\(\(\) => \{ process\.off\("warning", onWarn\); eq\(warnings, \[\]\); \}\);$/m, "describe-scoped after");
    eq(process.listeners("warning").filter((fn) => fn === onWarn).length, 1, "single warning listener");
    await flush();
    eq(warnings, [], "0 warnings");
  });
});
