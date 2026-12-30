import assert from "node:assert/strict";
import { before, after, beforeEach, describe, it } from "node:test";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { readFileSync, readdirSync } from "node:fs";
import { Vec3 } from "vec3";

const nether = new URL("../src/stages/nether/", import.meta.url);
const read = file => readFileSync(new URL(file, nether), "utf8");
const lines = s => s.split("\n").length - Number(s.endsWith("\n"));
const ore = "nether_gold_ore", key = "_plannerGoldScout";
const faces = [[1,0,0], [-1,0,0], [0,1,0], [0,-1,0], [0,0,1], [0,0,-1]];
const hot = name => /^(lava|flowing_lava|fire|soul_fire)$/.test(name);
const controls = () => ({ forward: false, jump: false, sneak: false });
let travel, direct, gold, recovery, now;

// Keep independent probes running even when one invariant fails.
async function probes(cases) {
  const errors = [];
  for (const [label, check] of Object.entries(cases)) {
    console.error("run", label);
    try { await check(); } catch (e) {
      console.error(label,e.message.slice(0,200));
      errors.push(label + " — " + e.stack.split("\n").map(line => line.slice(0,220)).join("\n"));
    }
  }
  if (errors.length) assert.fail(errors.join("\n"));
}

function corridor(y = 48) {
  const grid = new Map(), course = { slot: 0, ring: 0 }, state = { [key]: course };
  const pick = (name, slot) => ({ name, slot, count: 1, maxDurability: 131, durabilityUsed: 7 });
  const stone = pick("stone_pickaxe", 36), iron = pick("iron_pickaxe", 37);
  const put = (x, y, z, name) => grid.set([x,y,z].join(), name);
  const at = (x, y, z) => grid.get([x,y,z].join()) ?? "obsidian";
  const wall = (x, name = "basalt") => { put(x,y,0,name); put(x,y+1,0,name); };
  wall(0, "air");
  for (let x = 1; x <= 16; ++x) wall(x);
  const w = { course, state, y, at, put, wall, iron, items: [iron, stone], digs: [], equips: [],
    moves: [], calls: [], logs: [], looks: 0, ctrl: controls(), ores: [] };
  const timeout = name => () => { w.calls.push(name); throw new Error("pathfinder timeout"); };
  let aim;
  const bot = w.bot = Object.assign(new EventEmitter(), {
    game: { dimension: "the_nether" }, entity: { position: new Vec3(0.5,y,0.5) }, entities: {},
    inventory: { items: () => w.items }, heldItem: iron,
    pathfinder: { movements: { canDig: true }, goto: timeout("goto"), setGoal: timeout("setGoal") },
    blockAt(p) {
      const position = p.floored(), name = at(position.x,position.y,position.z);
      return { position, name, boundingBox: hot(name) || name === "air" ? "empty" : "block" };
    },
    findBlocks({ matching, maxDistance }) {
      return w.ores.filter(p => p.distanceTo(bot.entity.position) <= maxDistance && matching(bot.blockAt(p)));
    },
    async equip(item, dest) {
      w.equips.push([item.name, dest, bot._toolLock]); bot.heldItem = item; w.onEquip?.();
    },
    async dig({ position: p, name }) {
      const { x,y,z } = p, eye = bot.entity.position.offset(0,1.62,0);
      const hazard = faces.some(([a,b,c]) => hot(at(x+a,y+b,z+c)));
      w.digs.push({ x,y,z,name, hazard, tool: bot.heldItem.name, lock: bot._toolLock,
        distance: p.offset(0.5,0.5,0.5).distanceTo(eye) });
      if (w.digs.length === w.failDig) throw new Error("dig rejected");
      bot.heldItem.durabilityUsed++;
      put(x,y,z,"air");
      if (name === ore) bot.entities[1] = { position: p, item: { name: "gold_nugget" } };
      w.afterDig?.();
    },
    async lookAt(p) {
      w.looks++;
      if (w.failLook) throw new Error("look rejected");
      aim = p.offset(0,-1.62,0).floored(); w.onLook?.();
    },
    setControlState(k, v) {
      w.ctrl[k] = v;
      if (k !== "forward" || !v) return;
      w.moves.push(aim);
      if (!aim) return;
      const { x,y,z } = aim;
      if (at(x,y,z) === "air" && at(x,y+1,z) === "air" && at(x,y-1,z) !== "air")
        bot.entity.position = aim.offset(0.5,0,0.5);
    },
    clearControlStates() { Object.assign(w.ctrl, controls()); }
  });
  w.ctx = { state, log: msg => w.logs.push(msg), gotoBudget: { count: 0, max: 2 } };
  w.scout = (mod = travel) => mod.scoutStep(bot, w.ctx, { key, label: "gold", timeoutMs: 100 });
  w.step = (opts = {}) => direct.directCarveStep(bot, state, course, { now, stepWait: 0, log: w.ctx.log, ...opts });
  return w;
}

function vein(w, x = 7, commit = true) {
  const pos = new Vec3(x,w.y,0);
  w.ores.push(pos); w.put(x,w.y,0,ore);
  const id = [x,w.y,0].join(), until = now + 300_000;
  Object.assign(w.state, { _goldRouteMaskedKeys: { [id]: true }, _goldRouteMaskUntil: until,
    _oreFailBan: { [id]: until }, memory: { unreachableIronOres: { [id]: until } } });
  if (commit) assert.deepEqual(gold.pickTunnelGoldTarget(w.bot, w.ctx, now, w.course), pos);
  return id;
}
function noRoute(w, tag) {
  assert.deepEqual([w.calls, w.ctx.gotoBudget], [[], { count: 0, max: 2 }], tag + " route");
}
function stoneOnly(w) {
  assert.ok(w.equips.length && w.digs.length);
  for (const e of w.equips) assert.deepEqual(e, ["stone_pickaxe", "hand", true]);
  for (const d of w.digs) assert.deepEqual([d.tool,d.lock,d.hazard], ["stone_pickaxe",true,false]);
  assert.equal(w.iron.durabilityUsed, 7);
  assert.deepEqual(w.ctrl, controls());
}
async function macro(mod) {
  const w = corridor();
  for (let i = 0; i < 4; i++) recovery.recordMacroStall(w.course, w.bot.entity.position, "cluster", now);
  assert.equal(recovery.isOpenCavernExposed(w.bot, w.bot.entity.position), false);
  for (let x = 1; x <= 2; ++x) {
    const r = await w.scout(mod);
    noRoute(w, "QA-1a");
    assert.deepEqual([r.status,r.reason,r.carved,r.stepped], ["acted","direct-carve",2,true], "QA-1a intercept");
    assert.deepEqual(w.bot.entity.position, new Vec3(x+0.5,w.y,0.5));
    assert.deepEqual(w.digs.slice(-2).map(d => [d.x,d.y,d.z,d.name]), [[x,w.y,0,"basalt"],[x,w.y+1,0,"basalt"]]);
    assert.equal(w.moves.length, x); stoneOnly(w);
    assert.equal(Object.hasOwn(w.bot,"_toolLock"), false);
  }
  assert.deepEqual(w.logs, ["[nether-route] direct-carve dir=1,0,0 dug=2 stepped=1 mode=stall"]);
}
async function faults() {
  for (const failure of [1,2,"look"]) {
    const w = corridor(), prior = failure === 1 ? false : { owner: "outer" };
    w.bot._toolLock = prior;
    w.failDig = failure; w.failLook = failure === "look";
    await w.step();
    assert.equal(w.digs.length, w.failLook ? 2 : failure);
    assert.equal(w.looks, Number(w.failLook));
    if (!w.failLook) assert.equal(w.moves.length, 0);
    assert.equal(w.bot._toolLock, prior); stoneOnly(w);
  }
}
async function mine() {
  const w = corridor(), id = vein(w), rec = w.course.committedGoldTarget;
  assert.equal(direct.directCarveBore(w.bot,w.bot.entity.position,w.state,rec).d, 7);
  for (let i = 0; i < 7 && w.at(7,48,0) === ore; i++) {
    const r = await w.scout();
    noRoute(w,"QA-2a"); assert.equal(r.reason,"direct-carve");
    assert.equal(r.status,"acted"); stoneOnly(w);
    assert.equal(Object.hasOwn(w.bot,"_toolLock"),false);
  }
  const commits = w.logs.filter(s => s.includes("gold-commit"));
  assert.equal(commits.length,1);
  assert.match(commits[0], /^\[nether-route\] gold-commit pos=7,48,0 d=\d+\.\d open=\d+ mode=direct$/);
  assert.ok(w.digs.some(d => d.name === "basalt" && d.x > 0));
  assert.equal(w.digs.at(-1).name,ore); assert.ok(w.digs.at(-1).distance <= 4);
  assert.equal(w.at(7,48,0),"air");
  for (const m of [w.state._oreFailBan,w.state.memory.unreachableIronOres,w.state._goldRouteMaskedKeys])
    assert.equal(Object.hasOwn(m,id), false);
}
async function firstCommit() {
  const w = corridor(); vein(w,7,false);
  gold.syncGoldReachabilityBans(w.bot,w.ctx,travel.scoutDryBfs);
  const r = await w.scout();
  assert.ok(w.logs.some(s => /gold-commit .*mode=direct/.test(s)));
  noRoute(w,"QA-2a first commit"); assert.equal(r.reason,"direct-carve"); stoneOnly(w);
}
function banned(w,id) {
  const until = w.course.goldTunnelBans?.[id];
  assert.ok(until >= now+180_000 && until <= Date.now()+180_000, "QA-2b ban");
  assert.equal(w.course.committedGoldTarget,null);
  assert.equal(gold.pickTunnelGoldTarget(w.bot,w.ctx,now+179_999,w.course),null);
}
async function blocked(mod) {
  for (const hazard of ["lava","flowing_lava","fire"]) {
    const w = corridor(), id = vein(w);
    w.put(2,49,0,hazard);
    await w.scout(mod);
    assert.equal(w.digs.length,0,"QA-2b hot wall"); assert.equal(w.moves.length,0);
    noRoute(w,"QA-2b"); banned(w,id);
  }
}
async function liveWall() {
  const w = corridor(), id = vein(w);
  w.afterDig = () => w.put(1,49,1,"flowing_lava");
  await w.scout();
  assert.deepEqual(w.digs.map(d => d.y),[48]); assert.equal(w.moves.length,0);
  for (let i = 0; i < 4 && w.course.committedGoldTarget; i++) await w.scout();
  assert.equal(w.digs.length,1); stoneOnly(w); noRoute(w,"QA-2b"); banned(w,id);
}
async function neighbors() {
  for (const [dx,dy,dz] of faces) for (const hazard of ["lava","flowing_lava","fire"]) {
    const w = corridor(), id = vein(w,3), target = w.course.committedGoldTarget;
    w.wall(1,"bedrock"); w.put(3+dx,48+dy,dz,hazard);
    for (let i = 0; i < 4 && w.course.committedGoldTarget; i++) await w.step({ mode: "gold", target });
    assert.equal(w.digs.length,0); assert.equal(w.moves.length,0); banned(w,id);
  }
  const w = corridor(), id = vein(w,1);
  w.onEquip = () => w.put(1,48,-1,"lava");
  await w.scout(); assert.equal(w.digs.length,0); banned(w,id);
}
async function pickup(when, x, z, hazard) {
  const w = corridor(); vein(w,1); w.put(1,49,0,"air");
  if (when) w[when] = () => w.put(x,48,z,hazard);
  await w.scout();
  assert.equal(w.bot.entities[1]?.item.name,"gold_nugget");
  assert.equal(w.digs.length,1); stoneOnly(w); noRoute(w,"QA-2b");
  assert.equal(w.moves.length,when ? 0 : 1, "pickup forward");
}
async function origin(name) {
  const w = corridor(), origin = new Vec3(12.5,48,0.5);
  vein(w,7,false); w.course[name] = origin;
  assert.equal(gold.pickTunnelGoldTarget(w.bot,w.ctx,now,w.course),null);
  // Commit before crossing the 12 m threshold, then retreat around the corner.
  w.bot.entity.position = new Vec3(1.5,48,1.5);
  for (const x of [0,1]) for (const y of [48,49]) w.put(x,y,1,"air");
  assert.ok(gold.pickTunnelGoldTarget(w.bot,w.ctx,now,w.course));
  w.bot.entity.position = new Vec3(0.5,48,0.5); w.wall(-1);
  await w.scout();
  assert.ok(w.bot.entity.position.distanceTo(origin) >= 12, name + " backtracking");
}
function gap(w,x) {
  for (let y = w.y+1; y >= w.y-8; y--) w.put(x,y,0,"air");
}
async function cliff() {
  const w = corridor(), id = vein(w);
  gap(w,2);
  assert.ok(recovery.abyssExposure(w.bot,{ nx:1,ny:48,nz:0,dx:1,dz:0 }).abyssExposure > 0);
  assert.equal(direct.directCarveBore(w.bot,w.bot.entity.position,w.state,w.course.committedGoldTarget),null);
  for (let i = 0; i < 4 && w.course.committedGoldTarget; i++) await w.scout();
  assert.deepEqual([w.digs.length,w.moves.length,w.ctx.gotoBudget.count],[0,0,0],"bore over cliff");
  banned(w,id);
}
async function safety() {
  const w = corridor(); w.items = [w.iron];
  const r = await w.step();
  assert.deepEqual([r.acted,r.reason,w.equips,w.digs,w.moves],[false,"direct-carve-no-pick",[],[],[]]);
  for (const obstacle of ["bedrock","lava","flowing_lava","fire","air","cliff"]) {
    const b = corridor();
    if (obstacle === "cliff") gap(b,2);
    else if (obstacle === "air") b.put(1,47,0,"air");
    else if (obstacle === "bedrock") b.wall(1,obstacle);
    else b.put(1,49,1,obstacle);
    const result = await b.step();
    assert.deepEqual([result.acted,b.digs,b.moves],[false,[],[]],obstacle);
  }
  for (const [y,dy,allow] of [[47,-1,false],[48,-1,true],[66,1,true],[73,1,false]]) {
    const b = corridor(y); b.wall(1,"air");
    if (dy < 0) b.put(1,y-1,0,"basalt");
    else {
      b.put(1,y,0,"obsidian"); b.put(1,y+2,0,"basalt"); b.put(0,y+2,0,"air");
    }
    const step = await b.step();
    assert.deepEqual([step.acted,step.stepped,b.moves.length],[allow,allow,Number(allow)]);
    if (allow) { assert.equal(step.dir.dy,dy); stoneOnly(b); }
    else assert.deepEqual(b.digs,[]);
  }
}
function runway() {
  const w = corridor();
  for (let x = 1; x <= 24; ++x) w.wall(x,"air");
  w.wall(-1);
  assert.equal(recovery.isOpenCavernExposed(w.bot,w.bot.entity.position),false);
  return w;
}
async function stale(mod) {
  const w = runway();
  w.course.pfTimeoutStreak = [now-30_001,now-1_000];
  w.ctx.gotoBudget.max = 0;
  const r = await w.scout(mod);
  assert.notEqual(r.reason,"direct-carve","QA-3b stale timeout");
  assert.deepEqual(w.course.pfTimeoutStreak,[now-1_000],"QA-3b prune");
  assert.deepEqual(w.digs,[]);
}
async function fresh() {
  const w = runway();
  w.course.pfTimeoutStreak = [now-29_000];
  await w.scout();
  assert.ok(w.calls.length > 0,"need an actual timeout");
  assert.equal(w.course.pfTimeoutStreak.length,2);
  assert.ok(w.course.pfTimeoutStreak[1] >= now);
  w.calls.length = 0; w.ctx.gotoBudget.count = 0;
  const r = await w.scout();
  assert.deepEqual([r.reason,r.stepped,w.course.pfTimeoutStreak],["direct-carve",true,[]]);
  stoneOnly(w); noRoute(w,"QA-3b");
}
function bearing() {
  const w = corridor();
  for (const [slot,dt,ttl] of [[3,0,90_000],[4,91_000,90_000],[3,300_000,180_000],[3,600_001,90_000]]) {
    gold.recordScoutMove(w.bot,w.course,slot,{ ok:false },false,w.bot.entity.position,now+dt);
    assert.equal(w.course.scoutBearingBans[slot],now+dt+ttl);
  }
}

// Only rewrite the selected module in memory. All its other imports stay live.
function sourceURL(file, from, to, directURL) {
  let source = read(file);
  if (from) {
    assert.equal(source.split(from).length,2,"unique mutation site");
    source = source.replace(from,to);
  }
  source = source.replace(/\bfrom (["'])([^"']+)\1/g, (_,q,id) => {
    const url = directURL && id === "./direct-carve.js" ? directURL
      : id.startsWith(".") ? new URL(id,nether).href : import.meta.resolve(id);
    return "from " + JSON.stringify(url);
  });
  return "data:text/javascript;base64," + Buffer.from(source).toString("base64");
}
async function kill(check,file,from,to,pattern) {
  await check(travel);
  const url = sourceURL(file,from,to);
  const mutant = await import(file === "travel.js" ? url : sourceURL("travel.js",null,null,url));
  await assert.rejects(() => check(mutant), e => e.code === "ERR_ASSERTION" && pattern.test(e.message));
}
function dag() {
  const graph = new Map(), active = new Set(), done = new Set(), cycles = [];
  for (const file of readdirSync(nether).filter(f => f.endsWith(".js"))) {
    const deps = [...read(file).matchAll(/\b(?:from|import)\s*["'](\.\.?\/[^"']+)["']/g)]
      .map(m => new URL(m[1],nether).href);
    graph.set(new URL(file,nether).href,deps);
  }
  function visit(v) {
    if (active.has(v)) { cycles.push(v); return; }
    if (!graph.has(v) || done.has(v)) return;
    active.add(v); graph.get(v).forEach(visit); active.delete(v); done.add(v);
  }
  graph.forEach((_,v) => visit(v));
  assert.deepEqual(cycles,[]);
  const src = read("direct-carve.js");
  assert.doesNotMatch(src,/pathfinder|goals|scoutGoto/i);
  assert.doesNotMatch(src,/\/(?:travel|expedition|tunnel-escape|nether-survival|equipment)\.js/);
}
function audit() {
  const diff = (...args) => execFileSync("git",["diff",...args],{ cwd:new URL("../../",import.meta.url), encoding:"utf8" });
  const stat = diff("--numstat","3e02082","e2e264c","--","agent/src/");
  const rows = stat.trim().split("\n").map(row => row.split("\t"));
  const prefix = "agent/src/stages/nether/";
  const allowed = ["direct-carve","travel","gold-route","tunnel-recovery","cavern-escape"];
  for (const [a,d,path] of rows) {
    assert.ok(allowed.some(f => path === prefix+f+".js"),path);
    assert.ok(Number.isInteger(+a) && Number.isInteger(+d));
    if (path === prefix+"travel.js") assert.ok(a-d <= 35);
  }
  for (const f of allowed.slice(0,3)) assert.ok(rows.some(r => r[2] === prefix+f+".js"));
  const frozen = ["agent/src/progression.js","agent/src/selftest.js","agent/src/insurance.js"];
  assert.equal(diff("3e02082","e2e264c","--",...frozen,"agent/test/"),"");
  assert.equal(diff("875ed33","e2e264c","--",...frozen),"");
  const added = diff("3e02082","e2e264c").split("\n").filter(s => s.startsWith("+")).join("\n");
  const compact = added.replace(/\s|["']?[xyz]["']?:/g,"");
  assert.doesNotMatch(compact,/(?:48,47,-10|44,47,-4|39,48,-4|24,43,6|22,48,-3|32,49,-1)(?!\d)/);
  for (const [f,n] of Object.entries({ "direct-carve":180, "cavern-escape":200, "gold-route":220, "tunnel-recovery":240 }))
    assert.ok(lines(read(f+".js")) <= n,f);
  assert.equal(lines(read("tunnel-escape.js")),319);
  assert.equal(lines(read("nether-survival.js")),348);
  dag();
  const self = readFileSync(new URL(import.meta.url),"utf8");
  assert.ok(lines(self) <= 500 && /[^\s]\n$/.test(self));
  assert.doesNotMatch(self,/[ \t]+$/m);
  for (const s of ["HE"+"AD","server/"+"speedrun1","set"+"Timeout("]) assert.ok(!self.includes(s));
  const calls = [...self.matchAll(/\bdiff\((.*)/g)];
  assert.equal(calls.length,4);
  for (const [,args] of calls) assert.match(args,/^(?:"--numstat",)?"(?:3e02082|875ed33)","e2e264c"[,)]/);
}

describe("m2s-11 cross-model adversarial QA", () => {
  console.error("suite");
  const warnings = [], listen = w => warnings.push(w.message);
  before(async () => {
    console.error("before");
    process.on("warning",listen);
    [travel,direct,gold,recovery] = await Promise.all(["travel","direct-carve","gold-route","tunnel-recovery"]
      .map(f => import(new URL(f+".js",nether))));
    console.error("imported");
  });
  beforeEach(() => { now = Date.now(); });
  after(async () => {
    await new Promise(resolve => setImmediate(resolve));
    process.off("warning",listen);
    assert.deepEqual(warnings,[]);
  });
  it("[QA-1] macroStall bypass, lock and controls", async () => {
    await probes({ macro: () => macro(travel), faults });
  });
  it("[QA-2] committed bore, dynamic hazards, cliff and return filters", async () => {
    await probes({ mine, firstCommit, blocked: () => blocked(travel), liveWall, neighbors, cliff,
      dryPickup: () => pickup(), hotCell: () => pickup("afterDig",1,0,"fire"),
      lateralFlow: () => pickup("afterDig",1,1,"flowing_lava"),
      lateLava: () => pickup("onLook",1,0,"lava"),
      macroOrigin: () => origin("macroEscapeOrigin"), portal: () => origin("portalPos") });
  });
  it("[QA-3] stone only, safe steps, timeout window and bearing TTL", async () => {
    await probes({ safety, stale: () => stale(travel), fresh, bearing });
  });
  it("[QA-4] three independent live baselines and killed mutants", async () => {
    await probes({
      a: () => kill(macro,"travel.js","goldScout && macroFails >= 4 && !exposedNow","false",/QA-1a (route|intercept)/),
      b: () => kill(blocked,"direct-carve.js","of NEIGHBORS) if (LAVA_FIRE_RE","of []) if (LAVA_FIRE_RE",/QA-2b hot wall/),
      c: () => kill(stale,"travel.js","escNow - Number(t) <= 30_000","true",/QA-3b (stale|prune)/)
    });
  });
  it("[QA-5] fixed ranges, Nether DAG, prototype order and hygiene", async () => {
    audit();
    const { CombatReflex } = await import("../src/combat-reflex.js");
    const names = Object.getOwnPropertyNames(CombatReflex.prototype);
    assert.equal(names.length,165);
    assert.equal(createHash("sha256").update(JSON.stringify(names)).digest("hex"),
      "c57256060c58bc04dae4147b9b902b4688259268235fc9bda658f4a793af1fea");
  });
});
