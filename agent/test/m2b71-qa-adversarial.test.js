// m2b71 independent QA. Exercise the public dig, vein and search paths.
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { Vec3 } from "vec3";
import WorldSync from "prismarine-world/src/worldsync.js";
import simpleInventory from "mineflayer/lib/plugins/simple_inventory.js";
import { executeAction } from "../src/actions.js";
import * as E from "../src/stages/nether/equipment.js";

const eq = assert.deepEqual;
const warnings = [], ledger = [];
const warn = w => warnings.push(w.message);
if (process.listenerCount("warning") < process.getMaxListeners()) process.on("warning", warn);
after(() => {
  process.off("warning", warn);
  eq(warnings, []);
});

// Keep independent probes running even if another probe finds a regression.
async function cases(probes) {
  const results = await Promise.allSettled(Object.values(probes).map(fn => Promise.resolve().then(fn)));
  const failures = results.flatMap((r, i) => r.status === "rejected" ? [Object.keys(probes)[i] + " → " + r.reason.stack] : []);
  if (failures.length) assert.fail(failures.join("\n"));
}

const cell = (x, z = 0, y = 24) => new Vec3(x, y, z);
const key = p => [p.x, p.y, p.z].join(",");
const liquid = name => /^(flowing_)?(water|lava)$/.test(name);
const stone = "stone_pickaxe", iron = "iron_pickaxe", ore = "iron_ore";
const uses = item => item.maxDurability - item.durabilityUsed;
function pick(slot, remaining, name = stone) {
  const maxDurability = name === stone ? 131 : 250;
  return { slot, count: 1, name, maxDurability, durabilityUsed: maxDurability - remaining, used: 0 };
}

function fixture(stones = [[36, 100]], held = 36, ironUses = 250) {
  const slots = Array(46).fill(null), reserved = pick(39, ironUses, iron);
  slots[39] = reserved;
  for (const [slot, n] of stones) slots[slot] = pick(slot, n);
  const startDamage = reserved.durabilityUsed, startUsed = reserved.used;
  const blocks = new Map(), world = new WorldSync();
  function put(position, name) {
    blocks.set(key(position), { position, name });
  }
  put(cell(0), "air");
  put(cell(0, 0, 23), "air");
  world.getBlock = p => {
    const position = p.floored();
    const name = blocks.get(key(position))?.name ?? "bedrock";
    const solid = name !== "air" && !liquid(name);
    return { position, name, boundingBox: solid ? "block" : "empty", shapes: solid ? [[0, 0, 0, 1, 1, 1]] : [] };
  };
  const digs = [], equips = [], crafts = [], gotos = [], wet = [], unsafe = [];
  const bot = {
    world, blockAt: world.getBlock, health: 20, food: 20, entities: {},
    entity: { position: new Vec3(0.5, 23, 0.5), eyeHeight: 1.62, onGround: true },
    pathfinder: { movements: { canDig: false } },
    inventory: { slots, items: () => slots.filter(i => i?.count > 0) },
    quickBarSlot: held - 36, get heldItem() { return slots[36 + this.quickBarSlot]; },
    supportFeature: () => false, _client: { write() {} }, updateHeldItem() {},
    findBlocks({ matching, useExtraInfo, count, maxDistance }) {
      return [...blocks.values()].filter(b => matching(b) && b.position.distanceTo(bot.entity.position) <= maxDistance &&
        (typeof useExtraInfo !== "function" || useExtraInfo(bot.blockAt(b.position)))).slice(0, count).map(b => b.position);
    },
    findBlock({ matching }) { return [...blocks.values()].find(matching) ?? null; },
    async lookAt() {},
    async dig({ position: p, name }) {
      checkDry(bot.entity.position);
      const tool = bot.heldItem;
      digs.push({ name, pos: key(p), slot: tool?.slot, tool: tool?.name, remaining: tool && uses(tool) });
      for (const d of [[1,0,0], [-1,0,0], [0,1,0], [0,-1,0], [0,0,1], [0,0,-1]]) {
        const n = bot.blockAt(p.offset(...d)).name;
        if (liquid(n) || (d[1] === 1 && n === "gravel")) unsafe.push([key(p), n]);
      }
      tool.used++;
      tool.durabilityUsed++;
      if (uses(tool) <= 0) slots[tool.slot] = null;
      put(p, "air");
      if (name === ore) slots[12] = { name: "raw_iron", slot: 12, count: (slots[12]?.count || 0) + 1 };
    },
  };
  function checkDry(p) {
    for (const dy of [0, 1]) if (liquid(bot.blockAt(p.offset(0, dy, 0)).name)) wet.push(key(p));
  }
  simpleInventory(bot);
  const equip = bot.equip;
  bot.equip = async (item, destination) => {
    equips.push({ item, destination });
    return equip(item, destination);
  };
  const state = { memory: {} }, gotoBudget = { count: 0, max: 2, used: 0 };
  const ctx = { state, gotoBudget, async executeAction(b, action) {
    if (action.type === "equip") return executeAction(b, action);
    if (action.type === "goto") {
      gotos.push(action);
      checkDry(new Vec3(action.x, action.y, action.z));
      return { ok: false, reason: "goto-failed", message: "no path" };
    }
    if (action.type === "craft") {
      crafts.push(action.item);
      if (action.item !== stone || action.count !== 1 || !(slots[9]?.count >= 3 && slots[10]?.count >= 2)) return { ok: false };
      slots[9].count -= 3;
      slots[10].count -= 2;
      slots[41] = pick(41, 131);
      return { ok: true };
    }
    throw new Error("unexpected action " + action.type);
  } };
  ledger.push(() => {
    checkDry(bot.entity.position);
    eq([wet, reserved.used - startUsed, reserved.durabilityUsed - startDamage], [[], 0, 0]);
    assert.ok(Math.max(gotos.length, gotoBudget.max, gotoBudget.used, gotoBudget.count) <= 2);
    assert.ok(digs.every(d => d.tool === stone && d.remaining > 0), JSON.stringify(digs));
    assert.ok(equips.every(e => e.item?.name === stone && e.destination === "hand"));
  });
  return { bot, ctx, state, slots, put, digs, equips, crafts, gotos, unsafe };
}

async function rock(env, api = E) {
  const p = cell(1);
  env.put(p, "stone");
  return api.guardedDig(env.bot, env.ctx, p);
}
async function strikes(env, n, api = E) {
  for (let i = 0; i < n; i++) {
    const r = await rock(env, api);
    eq([r.ok, r.dug], [true, 1], r.message);
  }
  return env.digs.map(d => [d.slot, d.remaining]);
}
async function wear(api) {
  const env = fixture([[36, 131], [37, 60], [38, 18]]);
  const trace = await strikes(env, 20, api);
  return { trace, left: env.slots.slice(36, 40).map(i => i && uses(i)) };
}
function checkWear(r) {
  eq(r.trace[0], [38, 18], "first cut must spend the 18-use pick");
  eq(r.trace, [...Array.from({ length: 18 }, (_, i) => [38, 18 - i]), [37, 60], [37, 59]]);
  eq(r.left, [131, 58, null, 250]);
}
async function tie(held) {
  const env = fixture([[36, 60], [40, 60]], held);
  const trace = await strikes(env, 3);
  eq(trace, [[36, 60], [36, 59], [36, 58]], "60/60 starting in slot " + held);
  eq(uses(env.slots[40]), 60);
  assert.ok(env.equips.length <= 1, "slot oscillation");
}
async function threshold(a, b, craft) {
  const env = fixture([[36, a], [37, b]]);
  env.put(cell(-1), "crafting_table");
  env.slots[9] = { slot: 9, name: "cobblestone", count: 3 };
  env.slots[10] = { slot: 10, name: "stick", count: 2 };
  if (craft) {
    const r = await rock(env);
    eq([r.ok, r.reason, r.result?.reason, env.crafts, env.digs], [false, "pick-recraft", "craft-pickaxe", [stone], []]);
    eq(uses(env.slots[41]), 131);
  } else {
    eq(await strikes(env, a), Array.from({ length: a }, (_, i) => [36, a - i]));
    eq([env.crafts, env.slots[36], uses(env.slots[37])], [[], null, b]);
  }
}

test("[QA-1] actual hand, breakage, equal uses, empty tools and recraft boundary", () => cases({
  "18 then 60": async () => checkWear(await wear(E)),
  "iron/stone 60": async () => {
    const env = fixture([[36, 60]], 39, 60);
    eq([env.bot.heldItem.durabilityUsed, env.slots[36].durabilityUsed], [190, 71]);
    eq(await strikes(env, 1), [[36, 60]]);
    assert.equal(env.bot.heldItem, env.slots[36]);
  },
  "iron still seated after name-based equip acknowledged": async () => {
    const env = fixture([[38, 60]], 39, 60);
    const exec = env.ctx.executeAction;
    env.ctx.executeAction = async (b, a) => a.type === "equip" ? { ok: true } : exec(b, a);
    eq(await strikes(env, 1), [[38, 60]]);
    assert.equal(env.equips.at(-1)?.item, env.slots[38]);
  },
  "first stack is fresh": async () => {
    const env = fixture([[36, 131], [38, 18]]);
    eq(await strikes(env, 1), [[38, 18]]);
    assert.equal(env.equips.at(-1)?.item, env.slots[38]);
    eq(uses(env.slots[36]), 131);
  },
  "failed exact equip must not spend the fresh pick": async () => {
    const env = fixture([[36, 131], [38, 18]]);
    const equip = env.bot.equip;
    env.bot.equip = async (item, dest) => {
      if (item.slot === 38) throw new Error("slot switch rejected");
      return equip(item, dest);
    };
    const r = await rock(env);
    eq([r.ok, env.digs, uses(env.slots[36])], [false, [], 131]);
  },
  "tie from empty": () => tie(37),
  "tie from 36": () => tie(36),
  "tie from 40": () => tie(40),
  "ignore exhausted": async () => {
    const env = fixture([[36, 0], [37, -1], [38, 18]]);
    eq(await strikes(env, 1), [[38, 18]]);
    for (const inventory of [[], [[36, 0], [37, -1]]]) {
      const empty = fixture(inventory, 40);
      const r = await rock(empty);
      eq([r.ok, r.reason, empty.digs, empty.equips], [false, "stone-pick-missing", [], []]);
    }
  },
  "10+131": () => threshold(10, 131, false),
  "10+8": () => threshold(10, 8, true),
  "12 boundary": () => threshold(12, 8, true),
  "13 boundary": () => threshold(10, 13, false),
}));

// The diagonal corridor has four full cubes within reach. Bedrock closes
// the alternate rays. No visibility answer depends on the number of cuts.
async function corner(api, count = 3, hazard = null, late = false) {
  const env = fixture(), { bot, ctx, put, digs, unsafe } = env;
  const wall = count === 3 ? [cell(1), cell(2), cell(3)] : [cell(1), cell(1, 1), cell(2, 1), cell(2, 2)];
  const end = count === 3 ? cell(4) : cell(3, 2);
  for (const p of wall) put(p, "stone");
  put(end, ore);
  if (hazard) {
    const neighbor = hazard === "gravel" ? wall[2].offset(0, 1, 0) : wall[2].offset(0, 0, 1);
    if (late) {
      // A world update after the second cut, during the next grounded wait.
      put(neighbor, "air");
      const dig = bot.dig;
      bot.dig = async block => {
        await dig(block);
        if (block.position.equals(wall[1])) setImmediate(() => put(neighbor, hazard));
      };
    } else put(neighbor, hazard);
  }
  eq(api.findVisibleDigFace(bot, bot.blockAt(end)), null);
  const budget = { remaining: 6, byCell: {} };
  const r = await api.guardedDig(bot, ctx, end, { orePeelBudget: budget, requireDryStand: true });
  const cuts = digs.filter(d => d.name === "stone").map(d => d.pos);
  eq(cuts, wall.slice(0, cuts.length).map(key));
  eq([budget.remaining, budget.byCell[key(end)]], [6 - cuts.length, cuts.length]);
  if (count === 4) {
    const last = bot.blockAt(wall[3]);
    eq(last.name, "stone");
    assert.ok(api.findVisibleDigFace(bot, last), "fourth stone is reachable through the three cuts");
  }
  return { ok: r.ok, reason: r.reason, trace: digs.map(d => d.name), left: bot.blockAt(end).name, unsafe };
}
const refusal = n => ({ ok: false, reason: "no-visible-face", trace: Array(n).fill("stone"), left: ore, unsafe: [] });
function checkOpen(r) {
  eq(r, { ok: true, reason: undefined, trace: ["stone", "stone", "stone", ore], left: "air", unsafe: [] }, "three cuts expose iron");
}
test("[QA-2] real raycast, three-cut ceiling and hazards at the third support", async () => {
  const probes = {
    "three": async () => checkOpen(await corner(E)),
    "four": async () => eq(await corner(E, 4), refusal(3)),
    "independent gates": async () => {
      for (const [name, above, reason] of [["stone", "lava", "neighbor-lava"], ["gravel", "air", "falling-block"],
        ["stone", "gravel", "falling-block"], ["diamond_ore", "air", "no-dig"]]) {
        const env = fixture();
        env.put(cell(1), name);
        env.put(cell(1, 0, 25), above);
        const r = await E.guardedDig(env.bot, env.ctx, cell(1), { stoneOnly: true });
        eq([r.ok, r.reason, env.digs], [false, reason, []]);
      }
    },
  };
  for (const h of ["water", "lava", "gravel"]) {
    probes[h] = async () => eq(await corner(E, 3, h), refusal(2));
    probes["late " + h] = async () => eq(await corner(E, 3, h, true), refusal(2));
  }
  await cases(probes);
});

const search = (env, api = E) => api.findSafeIronOre(env.bot, 32, env.state);
const mine = (env, block, api = E) => api.mineOreStep(env.bot, env.ctx, block, "iron-ore");
function checkTtl(until, since, seconds) {
  const ttl = seconds * 1000;
  assert.ok(until >= since + ttl && until <= Date.now() + ttl, "TTL " + seconds + "s, got " + (until - since));
}
function checkBans(memory, cells, since, seconds) {
  eq(Object.keys(memory).sort(), cells.map(key).sort());
  for (const p of cells) checkTtl(memory[key(p)], since, seconds);
}
async function invisible(env, p, api) {
  const chosen = search(env, api);
  eq(chosen?.position, p);
  const result = await mine(env, chosen, api);
  eq(result.reason, "iron-ore-unreachable");
  assert.match(result.message, /no visible face/);
  eq(env.digs, []);
}
async function neighbor(api) {
  const env = fixture(), { state, bot, put } = env;
  const a = cell(2), b = cell(2, 1), since = Date.now();
  // Both faces hidden. A is closer behind bedrock, B has a cuttable side.
  bot.entity.position.z = 0.68;
  put(a, ore);
  put(b, ore);
  put(cell(0, 1), "air");
  put(cell(1, 1), "stone");
  await invisible(env, a, api);
  checkBans(state._oreFailBan, [a], since, 170);
  const bans = { ...state.memory.unreachableIronOres };
  const next = search(env, api);
  const result = next && await mine(env, next, api);
  return { bans, next: next?.position, reason: result?.reason, a: bot.blockAt(a).name, b: bot.blockAt(b).name,
    cuts: env.digs.map(d => d.pos), raw: env.slots[12]?.count };
}
function checkNeighbor(r) {
  eq(r.bans, {}, "no 300s ban on either cell");
  eq([r.next, r.reason, r.a, r.b, r.cuts, r.raw], [cell(2, 1), "mine-iron-ore", ore, "air",
    [key(cell(1, 1)), key(cell(2, 1))], 1]);
}
async function unreachable(mode) {
  const env = fixture(), { bot, ctx, state, put, gotos } = env;
  const x = mode === "action" ? 2 : 8;
  const vein = [cell(x), cell(x+1, 1, 25), cell(x+1, -1, 23), cell(x+2, 2), cell(x+2, -2)];
  for (const p of vein) put(p, ore);
  if (mode === "goto") {
    put(cell(x-1), "air");
    put(cell(x-1, 0, 23), "air");
  }
  // The direct goto failure is folded into approach-failed. Also exercise a
  // distinct non-visibility reason through the supported action executor.
  let attempts = 0;
  if (mode === "action") {
    delete bot.dig;
    const exec = ctx.executeAction;
    ctx.executeAction = async (b, a) => {
      if (a.type !== "mine") return exec(b, a);
      attempts++;
      return { ok: false, reason: "goto-failed", message: "goto-failed before strike" };
    };
  }
  const since = Date.now();
  const r = await mine(env, bot.blockAt(vein[0]));
  eq(r.reason, "iron-ore-unreachable");
  assert.match(r.message, mode === "action" ? /goto-failed/ : /cannot reach the dig target/);
  eq([attempts, gotos.length, env.digs], [Number(mode === "action"), Number(mode === "goto"), []]);
  checkBans(state.memory.unreachableIronOres, vein, since, 300);
  eq(search(env), null);
}
async function sealed() {
  const env = fixture(), { state, put } = env;
  const cells = [cell(2), cell(2, 1), cell(2, 2)], since = Date.now();
  for (const p of cells) put(p, ore);
  for (const [i, p] of cells.entries()) {
    await invisible(env, p, E);
    checkBans(state._oreFailBan, cells.slice(0, i + 1), since, 170);
    eq(state.memory.unreachableIronOres, {});
    eq(!!state._oreRouteBan, i === 2);
  }
  eq(state._oreRouteBan.radius, 8);
  checkTtl(state._oreRouteBan.until, since, 90);
  eq(search(env), null);
  // A fresh cell has no individual ban. Only the regional ban can hide it.
  put(cell(-1), ore);
  eq(search(env), null);
  eq(E.findSafeIronOre(env.bot, 32, {})?.position, cell(-1));
}
test("[QA-3] cell-local failure, 26-connected blacklist and route cutoff", () => cases({
  "B after A": async () => checkNeighbor(await neighbor(E)),
  "approach-failed": () => unreachable("approach"),
  "failed goto": () => unreachable("goto"),
  "goto-failed from mine": () => unreachable("action"),
  "sealed A B C": sealed,
}));

async function fromMemory(url, source) {
  const hook = registerHooks({ load(id, context, next) {
    if (id !== url.href) return next(id, context);
    return { format: "module", source, shortCircuit: true };
  } });
  try { return await import(url.href); } finally { hook.deregister(); }
}
function mutant(tag, pattern, replacement) {
  const url = new URL("../src/stages/nether/equipment.js", import.meta.url);
  const source = readFileSync(url, "utf8");
  const changed = source.replace(pattern, replacement);
  assert.ok(changed !== source, tag + " mutation was not applied");
  url.search = "?m2b71-" + tag;
  return fromMemory(url, changed);
}

test("[QA-4] each correct baseline passes, each single in-memory revert fails its own oracle", async () => {
  const [normal, opened, local] = await Promise.all([wear(E), corner(E), neighbor(E)]);
  checkWear(normal);
  checkOpen(opened);
  checkNeighbor(local);
  const oldPick = await mutant("pick", /mostWornStonePick\(bot\)\s*\|\|\s*bestStone/, "bestStonePick(bot)");
  const twoCuts = await mutant("peel", /const ORE_CORNER_PEEL_PER_ORE_MAX\s*=\s*[^;]+;/, "const ORE_CORNER_PEEL_PER_ORE_MAX = 2;");
  const whole = await mutant("ban", /if\s*\(dug\?\.reason !== "no-visible-face"\)\s*(?=blacklistIronOreVein\()/, "");
  const since = Date.now();
  const [fresh, closed, banned] = await Promise.all([wear(oldPick), corner(twoCuts), neighbor(whole)]);
  assert.throws(() => checkWear(fresh), /first cut must spend the 18-use pick/);
  eq(fresh.trace[0], [36, 131]);
  assert.throws(() => checkOpen(closed), /three cuts expose iron/);
  eq(closed, refusal(2));
  assert.throws(() => checkNeighbor(banned), /no 300s ban on either cell/);
  checkBans(banned.bans, [cell(2), cell(2, 1)], since, 300);
  eq([banned.next, banned.b, banned.cuts, banned.raw], [undefined, ore, [], undefined]);
});

test("[QA-5] dc79814..8d93379 only, protected files, wear, navigation and hygiene", async () => {
  const git = (...args) => execFileSync("git", args, {
    cwd: new URL("../../", import.meta.url), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  });
  const base = "dc79814", author = "8d93379", src = "agent/src/";
  const overworld = src + "stages/overworld/", nether = src + "stages/nether/";
  const portal = overworld + "portal.js", cast = overworld + "speedrun-cast.js", econ = nether + "economy-turbo.js";
  const show = (rev, path) => git("show", rev + ":" + path);
  const lines = text => text.split("\n").length - 1;
  const stat = git("diff", "--numstat", base, author, "--", src).trim().split("\t");
  eq(stat, ["15", "7", nether + "equipment.js"]);
  const net = Number(stat[0]) - Number(stat[1]);
  eq(net, 8);
  assert.ok(net <= 20);
  const protectedPaths = [portal, cast, econ, src + "combat-reflex.js", src + "clear-run.js",
    src + "planner/goal-planner.js", nether + "expedition.js", overworld + "lava-mold.js", overworld + "shoreline.js",
    src + "stepctl.js", src + "fire-utils.js", "agent/test/"];
  eq(git("diff", base, author, "--", ...protectedPaths), "");
  const frozen = ["progression", "selftest", "actions", "insurance", "runharness"].map(n => src + n + ".js");
  for (const from of ["875ed33", base]) eq(git("diff", from, author, "--", ...frozen), "");
  const original = show(base, portal);
  eq(show(author, portal), original);
  for (const name of ["footingSafe", "handleMoldOutcome", "enterAfterLight", "withSafeScoutMovements",
    "scoutStartStraddleSafe", "skyExit", "pitEscapeStep", "nearestDryScoutCell", "darkSkySection", "columnSkyOpen"]) {
    assert.ok(original.includes("function " + name + "("), name);
  }
  eq([lines(show(base, econ)), lines(show(author, econ))], [350, 350]);
  const source = show(author, cast);
  eq(source, show(base, cast));
  eq(lines(source), 823);
  assert.match(source.split("\n")[699], /^export async function coolStarterPadStep\(/);
  eq(source.match(/^import .*$/gm), ['import { Vec3 } from "vec3";']);
  const url = new URL("../src/stages/overworld/speedrun-cast.js?m2b71-pinned", import.meta.url);
  const api = await fromMemory(url, source);
  eq(Object.keys(api).length, 18);
  const plan = api.SPEEDRUN_MOLD_PLAN;
  assert.ok([plan, plan.frame, ...plan.frame, plan.phases, ...plan.phases].every(Object.isFrozen));
  const added = git("diff", "-U0", base, author, "--", src).split("\n").filter(l => /^\+(?!\+\+)/.test(l));
  eq(added.length, 15);
  assert.doesNotMatch(added.join("\n"), /\b[xyz]\s*[:=]\s*-?\d|(?:-?\d+(?:\.\d+)?\s*,\s*){2}-?\d/i);
  assert.ok(ledger.length > 0);
  for (const check of ledger) check();
  const self = readFileSync(new URL(import.meta.url), "utf8");
  assert.ok(lines(self) <= 520);
  assert.match(self, /\S\n$/);
  assert.doesNotMatch(self, /[ \t]+\n|\bsetTimeout\s*\(/);
  eq(warnings, []);
});
