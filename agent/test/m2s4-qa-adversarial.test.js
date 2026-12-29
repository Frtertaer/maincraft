import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const dir = new URL("../src/stages/nether/", import.meta.url);
const read = file => readFileSync(new URL(file, dir), "utf8");
const recovery = "tunnel-recovery.js", escape = "tunnel-escape.js", survival = "nether-survival.js";
const locks = [undefined, false, true];
const pt = (x, y, z) => ({ x, y, z });
const cell = p => [p.x, p.y, p.z].map(Math.floor).join(",");
const item = (name, count = 1) => ({ name, count, maxDurability: 131, durabilityUsed: 7 });
const warnings = [], onWarn = w => warnings.push(w.message);
let tunnel, travel, craft;

function world(y, terrain, lock) {
  const changes = new Map(), digs = [], iron = item("iron_pickaxe"), stone = item("stone_pickaxe");
  const items = [iron, stone], put = (p, name) => changes.set(cell(p), name);
  const bot = {
    game: { dimension: "the_nether" }, entity: { position: pt(0.5, y, 0.5) },
    inventory: { items: () => items }, heldItem: iron, entities: {},
    pathfinder: { movements: { canDig: true } },
    blockAt(p) {
      const position = pt(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z));
      const name = changes.get(cell(p)) ?? terrain(position);
      const empty = ["air", "lava", "fire", "nether_portal"].includes(name);
      return { name, position, boundingBox: empty ? "empty" : "block" };
    },
    async equip(tool) { this.heldItem = tool; },
    async unequip() { this.heldItem = null; },
    async dig({ position }) {
      digs.push([cell(position), this.heldItem?.name, this._toolLock]);
      if (this.heldItem) this.heldItem.durabilityUsed++;
      put(position, "air");
    },
  };
  if (lock !== undefined) bot._toolLock = lock;
  function restored() {
    assert.equal(Object.hasOwn(bot, "_toolLock"), lock !== undefined);
    assert.equal(bot._toolLock, lock);
    assert.equal(digs.filter(d => d[1] === "iron_pickaxe").length, 0);
    assert.equal(iron.durabilityUsed, 7);
    assert.equal(bot.pathfinder.movements.canDig, true);
  }
  return { bot, put, digs, iron, items, restored };
}

// The same eastbound course approaches either a broad rim or the corner
// of the lava lake. In both cases the forward probes already see the drop.
async function rim(api, corner = false) {
  const y = 42, cells = [pt(0, y, 0)];
  const { bot, put, digs, restored } = world(y, p => {
    if (p.x < 8 && (corner ? p.x >= 4 && p.z >= 0 : p.x >= 2)) return p.y <= 31 ? "lava" : "air";
    return p.x === 0 && p.z ? "obsidian" : "basalt";
  });
  put(cells[0], "air");
  put(pt(0, y + 1, 0), "air");
  const me = bot.entity.position, gold = pt(8, y, 0);
  put(gold, "nether_gold_ore");
  bot.findBlocks = () => [gold];
  const origin = pt(-5.5, y + 4, 0.5);
  const course = { slot: 0, ring: 0, tunnelActive: true, tunnelDir: ptDir(1, 0), tunnelOrigin: origin, macroEscapeOrigin: origin,
    portalPos: pt(-9.5, y + 4, 0.5) };
  const frontier = api.findTunnelFrontier(bot, me, cells, { course });
  assert.equal(frontier.find(c => c.dx === 1 && c.dy === 0)?.abyssExposure, corner ? 2 : 9);
  assert.ok(frontier.some(c => c.dx === -1 && c.dy === 1 && c.solidMass === 9));
  assert.equal(frontier.filter(c => c.dy < 0).length, 0);
  const c = api.chooseTunnelVector(bot, me, cells, course);
  await travel.scoutStep(bot, { state: { _plannerScoutCourse: course }, gotoBudget: { count: 2 } },
    { forcedRelocate: true });
  restored();
  assert.deepEqual({ dx: c.dx, dy: c.dy, exposure: c.abyssExposure, digs: digs.map(d => d[0]) },
    { dx: -1, dy: 1, exposure: 0, digs: ["0,44,0", "-1,43,0", "-1,44,0"] }, "abyss beats dry ascent");
}

function ptDir(dx, dy) { return { dx, dy, dz: 0 }; }

function elevation() {
  for (const y of [47, 54, 55, 58, 64]) {
    const { bot, put } = world(y, () => "basalt");
    const me = bot.entity.position, cells = [pt(0, y, 0)];
    put(cells[0], "air");
    put(pt(0, y + 1, 0), "air");
    const course = { reorientUntil: Date.now() + 30_000, tunnelDir: ptDir(1, 1) };
    const c = tunnel.chooseTunnelVector(bot, me, cells, course);
    assert.equal(c.dy, y < 55 ? 1 : 0);
    const scan = () => tunnel.findTunnelFrontier(bot, me, cells).filter(v => v.dy < 0);
    assert.equal(scan().length, y === 47 ? 0 : 4);
    for (let h = y - 2; h >= y - 6; h--) put(pt(2, h, 0), "air");
    assert.equal(scan().filter(v => v.dx === 1).length, 0);
  }
}

async function climb(lock, hazard, attack) {
  const y = 40, roof = pt(0, y + 2, 0), cells = [pt(0, y, 0)];
  const { bot, put, digs, iron, restored } = world(y, () => "obsidian", lock);
  put(cells[0], "air");
  put(pt(0, y + 1, 0), "air");
  put(roof, "blackstone");
  for (const h of [1, 2]) put(pt(1, y + h, 0), "basalt");
  if (hazard) put(...hazard);
  const dig = bot.dig.bind(bot);
  bot.dig = async b => {
    await dig(b);
    if (attack === "lava") put(pt(1, y + 1, -1), "lava");
    if (attack === "swap") bot.heldItem = iron;
  };
  const front = tunnel.findTunnelFrontier(bot, bot.entity.position, cells);
  assert.deepEqual(front.map(c => c.dy), hazard ? [] : [1]);
  const steps = [];
  await tunnel.tunnelEscapeStep(bot, {}, {
    course: {}, bfs: { cells, exhausted: true }, scoutGoto: async (_, ctx, p) => steps.push(p),
  });
  restored();
  const blocks = hazard ? [] : attack ? [roof] : [roof, pt(1, 41, 0), pt(1, 42, 0)];
  assert.deepEqual(digs, blocks.map(p => [cell(p), "stone_pickaxe", true]));
  assert.deepEqual(steps, hazard || attack ? [] : [pt(1.5, 41, 0.5)]);
}

// Two exits at radius 4 keep "two failures" independent of "no locals left".
async function approach(api, message, { start = 0, locals = 1, twice = false, metered = true } = {}) {
  const y = 61, cells = [], calls = [], course = { tunnelDir: ptDir(1, 0), stuck: 2 };
  const { bot, put, digs, restored } = world(y, () => "obsidian");
  function corridor(dx, dz, length) {
    for (let i = 1; i <= length; i++) {
      cells.push({ ...pt(dx * i, y, dz * i), bfsDist: i });
      put(pt(dx * i, y, dz * i), "air");
      put(pt(dx * i, y + 1, dz * i), "air");
    }
    for (let i = length + 1; i <= length + 4; i++) {
      for (let h = 0; h <= 1; h++) put(pt(dx * i, y + h, dz * i), "basalt");
    }
  }
  cells.push({ ...pt(0, y, 0), bfsDist: 0 });
  put(cells[0], "air");
  put(pt(0, y + 1, 0), "air");
  corridor(1, 0, 5);
  if (locals) corridor(-1, 0, 4);
  if (locals === 2) corridor(0, -1, 4);
  const ctx = { gotoBudget: { count: start } }, before = Date.now();
  const scoutGoto = async (_, context, p, ms, lock) => {
    calls.push([p, lock === true || lock?.locked === true]);
    if (metered) context.gotoBudget.count++;
    if (calls.length === 1 || twice) return { ok: false, [message === "no path" ? "reason" : "message"]: message };
    bot.entity.position = p;
    return { ok: true };
  };
  await api.tunnelEscapeStep(bot, ctx, { course, bfs: { cells, exhausted: true }, scoutGoto });
  const end = Date.now(), far = pt(5.5, y, 0.5), local = pt(-3.5, y, 0.5);
  restored();
  const retry = message === "goal superseded";
  const expected = [[far, false]];
  if (retry) expected.push([far, true]);
  else if (!start && locals) expected.push([local, false]);
  assert.deepEqual(calls, expected);
  assert.equal(ctx.gotoBudget.count, start + calls.length);
  assert.ok(ctx.gotoBudget.count <= 2);
  const bans = course.tunnelBans || {}, keys = new Set();
  const expires = (value, ttl) => assert.ok(value >= before + ttl && value <= end + ttl);
  for (const [p] of retry ? [] : expected.slice(0, twice ? 2 : 1)) {
    for (let i = -2; i <= 2; i++) for (let j = -2; j <= 2; j++) for (let k = -1; k <= 1; k++) {
      keys.add(cell(pt(p.x + i, y + k, p.z + j)) + "|*");
    }
  }
  assert.equal(Object.keys(bans).length, keys.size, "cluster size");
  for (const key of keys) expires(bans[key], 105_000);
  const success = !twice && !start && locals > 0;
  assert.equal(course.approachTimeouts, success ? 0 : twice ? 2 : 1);
  if (twice || !locals) {
    assert.equal(course.tunnelDir, null);
    expires(course.reorientUntil, 30_000);
  } else {
    assert.equal(course.reorientUntil, undefined);
    assert.deepEqual(course.tunnelDir, ptDir(retry || start ? 1 : -1, 0));
  }
  assert.deepEqual(digs, success ? [y, y + 1].map(h => [cell(pt(retry ? 6 : -5, h, 0)), "stone_pickaxe", true]) : []);
}

const table = "crafting_table";
async function reclaim(api, { lock, far, axe, fault, floor = "basalt", fallback, instant } = {}) {
  const y = 63, events = [], moves = [], logs = [], worn = [], actions = [];
  const { bot, items, iron, put, digs, restored } = world(y, p => p.y < y ? "basalt" : "air", lock);
  items.splice(1, 1, item("cobblestone", 3), item("stick", 2), item(table));
  if (axe) items.push(item("stone_axe"));
  let pos, drop, swapped = false, picked = false, craftFailed = false;
  const under = p => pt(p.x, p.y - 1, p.z);
  const at = bot.blockAt.bind(bot);
  bot.findBlock = ({ matching }) => pos && matching(at(pos)) ? at(pos) : null;
  bot.blockAt = p => {
    const b = at(p);
    if (fault === "swap" && b.name === table && bot.heldItem !== iron) {
      swapped = true;
      bot.heldItem = iron;
    }
    return b;
  };
  bot.inventory.items = () => {
    if (bot.poll && ++bot.poll.reads === 2 && !picked) {
      picked = true;
      items.push(item(table));
    }
    return items;
  };
  const ctx = { state: {}, gotoBudget: { count: 0 }, log: line => logs.push(line),
    async executeAction(_, a) {
      actions.push(a.type);
      worn.push(bot._toolLock);
      if (a.type === "place") {
        pos = pt(a.x, a.y, a.z);
        put(pos, table);
        items.splice(items.findIndex(i => i.name === table), 1);
      } else if (a.type === "craft") {
        craftFailed = true;
        if (far) bot.entity.position = pt(pos.x + 5, pos.y, pos.z);
        if (fault === "approach-floor") put(under(pos), floor);
        return { ok: false, message: "craft failed" };
      } else if (a.type === "goto") {
        events.push("goto");
        moves.push([pt(a.x, a.y, a.z), a.canDig, a.allowWet, bot.pathfinder.movements.canDig]);
        if (fault === "approach") throw new Error("approach interrupted");
        bot.entity.position = digs.length ? a.target : pt(pos.x + 1.5, y, pos.z + 0.5);
      } else if (a.type === "dig") {
        events.push("dig");
        if (fault === "dig") throw new Error("dig interrupted");
        await bot.dig(at(a));
        if (instant) {
          picked = true;
          items.push(item(table));
        }
        drop = pt(pos.x + (fallback ? 0.5 : 2.5), pos.y, pos.z + 0.5);
        for (let h = 1; h <= 8; h++) put(pt(drop.x, y - h, drop.z), floor);
        if (!fallback) bot.entities = {
          1: { position: pos, name: "item", getDroppedItem: () => item("stick") },
          2: { position: drop, name: "item", getDroppedItem: () => item(table) },
        };
      } else throw new Error("unexpected " + a.type);
      return { ok: true };
    },
  };
  await api.ensureNetherStonePickStep(bot, ctx);
  restored();
  assert.ok(craftFailed, JSON.stringify(actions));
  assert.ok(worn.every(v => v === true));
  assert.equal(swapped, fault === "swap");
  const approached = far && fault !== "approach-floor", dug = !fault;
  const pickup = dug && !instant && floor === "basalt";
  const targets = [...(approached ? [pos] : []), ...(pickup ? [drop] : [])];
  assert.deepEqual(moves.map(m => m[0]), targets, "unsafe or missing table step");
  assert.deepEqual(moves, targets.map(p => [p, false, false, false]));
  assert.equal(ctx.gotoBudget.count, targets.length);
  assert.deepEqual(events, [...(approached ? ["goto"] : []), ...(dug || fault === "dig" ? ["dig"] : []),
    ...(pickup ? ["goto"] : [])]);
  assert.deepEqual(digs, dug ? [[cell(pos), axe ? "stone_axe" : undefined, true]] : []);
  if (dug) {
    assert.equal(picked, true);
    assert.deepEqual([bot.poll.name, bot.poll.before, bot.poll.limit, bot.poll.gain], [table, 0, 1500, 1]);
    assert.ok(bot.poll.reads <= 3, "kept polling after gain");
    assert.ok(!logs.some(s => s.includes("not recovered") || s.includes("reclaim failed")));
  } else {
    assert.equal(bot.poll, undefined);
    assert.ok(logs.some(s => s.includes("not recovered") || s.includes("reclaim failed")));
  }
}

// Link live source in memory. The spy forwards to the real poll and delivers
// the simulated inventory update on its second read, independent of wall time.
const data = source => "data:text/javascript;base64," + Buffer.from(source).toString("base64");
function link(file, source, deps = {}) {
  return data(source.replace(/from "([^"]+)"/g, (_, id) => {
    const url = deps[id] ?? (id.startsWith(".") ? new URL(id, dir).href : import.meta.resolve(id));
    return "from " + JSON.stringify(url);
  }) + "\n//# sourceURL=" + file);
}
function load(file, replacement) {
  const deps = {};
  if (replacement) deps["./" + recovery] = link(recovery, replacement);
  if (file === survival) {
    const equipment = JSON.stringify(new URL("equipment.js", dir).href);
    deps["./equipment.js"] = data([
      "export * from " + equipment,
      "import { awaitCraftSlotGain as poll } from " + equipment,
      "export async function awaitCraftSlotGain(bot, name, before, limit) {",
      "  bot.poll = { name, before, limit, reads: 0 };",
      "  return bot.poll.gain = await poll(bot, name, before, limit);",
      "}",
    ].join("\n"));
  }
  return import(link(file, read(file), deps));
}

async function control(file, from, to, verify, message) {
  const source = read(recovery);
  assert.equal(source.split(from).length, 2);
  await verify(await load(file));
  const mutant = await load(file, source.replace(from, to));
  await assert.rejects(async () => verify(mutant), e => e.code === "ERR_ASSERTION" && e.message.includes(message));
}

const root = fileURLToPath(new URL("../../", import.meta.url));
const git = (...args) => execFileSync("git", args, {
  cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"],
});
const nether = "agent/src/stages/nether/";
const lines = s => s.split("\n").length - 1;

function auditPins() {
  const stat = git("diff", "--numstat", "f93e706", "9e0dde3", "--", "agent/src/");
  const files = [survival, "travel.js", escape, recovery];
  const rows = stat.trimEnd().split("\n").map(row => row.split("\t"));
  assert.deepEqual(rows.map(r => r[2]), files.map(f => nether + f));
  assert.deepEqual(rows.map(([a, d]) => [+a, +d]), [[41, 15], [10, 3], [54, 54], [134, 0]]);
  assert.ok(+rows[1][0] - rows[1][1] <= 25);
  for (const [i, file] of files.entries()) {
    const n = [348, 496, 319, 134][i];
    assert.equal(lines(git("show", "9e0dde3:" + nether + file)), n);
    assert.equal(lines(read(file)), n);
  }
  assert.ok(lines(read(recovery)) <= 240 && lines(read(survival)) <= 350);
  const scope = name => ":(glob)agent/src/**/" + name;
  const frozen = ["progression.js", "selftest.js", "insurance.js"].map(scope);
  const protectedPaths = ["equipment.js", "core/*.js", "actions.js", "combat-reflex.js", "combat/*.js",
    "portal.js", "portal/*.js", "speedrun-cast.js", "economy-turbo.js", "goal-planner.js"].map(scope);
  assert.equal(git("diff", "f93e706", "9e0dde3", "--", ...frozen, ...protectedPaths, "agent/test/"), "");
  assert.equal(git("diff", "875ed33", "9e0dde3", "--", ...frozen), "");
  const patch = git("diff", "f93e706", "9e0dde3", "--");
  assert.equal(patch.match(/^diff --git /gm).length, 4);
  const added = patch.split("\n").filter(s => /^\+[^+]/.test(s)).join("\n");
  assert.doesNotMatch(added, /-?\b\d+\s*,\s*(?:y\s*:\s*)?\d{2,3}\s*,\s*(?:z\s*:\s*)?-?\d+\b/);
}

function auditGraph() {
  // Extract only sibling module specifiers at the audited revision.
  const edges = git("grep", "-oE", "(from|import|require)[[:space:](]*['\"]\\./[^'\"]+\\.js['\"]",
    "9e0dde3", "--", ":(glob)" + nether + "*.js");
  const graph = new Map(), visiting = new Set(), done = new Set(), cycles = [];
  for (const line of edges.trimEnd().split("\n")) {
    const [, file, spec] = line.split(":");
    const from = file.slice(nether.length), to = spec.split("./")[1].slice(0, -1);
    if (!graph.has(from)) graph.set(from, new Set());
    graph.get(from).add(to);
  }
  for (const f of ["travel.js", escape, survival]) assert.ok(graph.get(f)?.has(recovery));
  for (const f of ["travel.js", escape, "expedition.js", survival]) assert.ok(!graph.get(recovery)?.has(f));
  function visit(file, path = []) {
    if (visiting.has(file)) return cycles.push([...path, file]);
    if (done.has(file)) return;
    visiting.add(file);
    for (const to of graph.get(file) || []) visit(to, [...path, file]);
    visiting.delete(file);
    done.add(file);
  }
  for (const file of graph.keys()) visit(file);
  assert.deepEqual(cycles, []);
}

function hygiene() {
  const self = readFileSync(new URL(import.meta.url), "utf8");
  assert.ok(lines(self) <= 520);
  assert.equal(self, self.trimEnd() + "\n");
  assert.doesNotMatch(self, /[ \t]+$/m);
  assert.doesNotMatch(self, /setTimeout\s*\(|\bHE[A]D\b|server\/speedrun1|\bgit\s+diff\b/);
  const diffs = [...self.matchAll(/git\("diff", ([^)]*)\)/g)];
  assert.equal(diffs.length, 4);
  for (const [, args] of diffs) assert.match(args, /^(?:"--numstat", )?"(?:875ed33|f93e706)", "9e0dde3", "--"/);
  assert.equal(process.listeners("warning").filter(fn => fn === onWarn).length, 1);
  assert.deepEqual(warnings, []);
}

describe("m2s-4 isolated adversarial QA", () => {
  before(async () => {
    process.on("warning", onWarn);
    tunnel = await import(new URL(escape, dir));
    travel = await import(new URL("travel.js", dir));
    craft = await load(survival);
  });
  after(async () => {
    await new Promise(resolve => setImmediate(resolve));
    process.off("warning", onWarn);
    assert.deepEqual(warnings, []);
  });

  it("[QA-1] lava rim, ascent cutoff, take-off roof and mid-dig attacks", async () => {
    await rim(tunnel);
    elevation();
    for (const lock of locks) {
      await climb(lock);
      await climb(lock, null, "lava");
      await climb(lock, null, "swap");
    }
    for (const name of ["obsidian", "bedrock", "nether_portal"]) await climb(false, [pt(0, 42, 0), name]);
    for (const name of ["lava", "fire", "gravel", "sand"]) await climb(true, [pt(0, 43, 0), name]);
    for (const name of ["lava", "fire", "nether_portal"]) {
      for (const [x, z] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) await climb(undefined, [pt(x, 42, z), name]);
    }
    await rim(tunnel, true);
  });

  it("[QA-2] cluster extent and TTL, same-tick fallback, retry, budget and reset", async () => {
    for (const reason of ["pathfinder timeout", "no path"]) {
      await approach(tunnel, reason);
      await approach(tunnel, reason, { start: 1 });
      await approach(tunnel, reason, { locals: 0 });
      await approach(tunnel, reason, { locals: 2, twice: true, metered: false });
    }
    await approach(tunnel, "goal superseded");
  });

  it("[QA-3] reclaim with no pick, delayed gain, drop support, late iron and throws", async () => {
    await reclaim(craft, { far: true, axe: true });
    await reclaim(craft, { instant: true });
    for (const floor of ["air", "lava"]) {
      await reclaim(craft, { floor });
      await reclaim(craft, { floor, fallback: true });
      await reclaim(craft, { floor, far: true, fault: "approach-floor" });
    }
    for (const lock of locks) {
      await reclaim(craft, { lock });
      await reclaim(craft, { lock, fault: "swap" });
      await reclaim(craft, { lock, far: true, fault: "approach" });
      await reclaim(craft, { lock, fault: "dig" });
    }
  });

  it("[QA-4] three live baselines pass and each targeted mutant fails its oracle", async () => {
    await control(escape, "return score - 12 - abyssExposure * 14;", "return score;",
      api => rim(api), "abyss beats dry ascent");
    await control(escape, "dx = -2; dx <= 2", "dx = 0; dx <= 0",
      api => approach(api, "no path"), "cluster size");
    await control(survival, "!dry(blockAt(bot, x, y - 1, z))", "false",
      api => reclaim(api, { floor: "lava" }), "unsafe or missing table step");
  });

  it("[QA-5] fixed revisions, frozen modules, static DAG and suite hygiene", () => {
    auditPins();
    auditGraph();
    hygiene();
  });
});
