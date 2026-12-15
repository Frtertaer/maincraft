/**
 * A resumable stronghold search. The only source of a bearing is an eye the
 * player just launched. Landmark searches require line of sight; neighbouring
 * collision / liquid checks are only used to veto unsafe actions.
 */
import { setTimeout as sleep } from "node:timers/promises";
import pathfinder from "mineflayer-pathfinder";
import { Vec3 } from "vec3";
import { center, countItem, dirs, eyes, fit, floor, hazard, mine, seen, visible } from "./hardcore-primitives.js";

const { GoalBlock, GoalNearXZ, GoalLookAtBlock } = pathfinder.goals;
const FRAME = "end_portal_frame", PORTAL = "end_portal", EYE = "ender_eye";
const BRICKS = ["stone_bricks", "mossy_stone_bricks", "cracked_stone_bricks", "stone_brick_stairs"];
const OPENINGS = ["oak_door", "iron_door", "iron_bars"];
const NEUTRAL = /^(stone|deepslate|dirt|grass_block|tuff|andesite|granite|diorite|calcite|sandstone|gravel|sand|clay|(?:deepslate_)?\w+_ore)$/;
const FALLING = /^(gravel|red_sand|sand|.*_concrete_powder|.*anvil|pointed_dripstone)$/;
const BUILDING = /^(cobblestone|cobbled_deepslate|dirt|netherrack|stone|blackstone|andesite|granite|diorite|.*_planks)$/;
const result = (ok, message) => ({ ok, message });
const end = bot => /^(?:minecraft:)?the_end$/.test(bot.game?.dimension);
const ready = bot => !!bot.entity && bot.isAlive !== false && bot.health >= 10 &&
  /^(?:minecraft:)?overworld$/.test(bot.game?.dimension);
const xz = (a,b) => Math.hypot(a.x-b.x,a.z-b.z);
const key = p => [p.x,p.y,p.z].join(",");
const at = p => new Vec3(p.x,p.y,p.z);
const point = p => ({ x:p.x, y:p.y, z:p.z });
const stepTo = p => new GoalBlock(p.x,p.y,p.z);
const equipped = b => b.heldItem?.name === EYE;
const inReach = (bot,b) => b && eyes(bot).distanceTo(center(b.position)) <= 4.2 && visible(bot,b);
const socket = b => b?.name === FRAME ? b.getProperties().eye : undefined;

// Fit the horizontal heading from displacement, not player yaw, velocity
// packets or where the returning item finally falls. Use the farthest sample
// because the entity can slow down and turn near its destination.
export function eyeBearing(samples) {
  if (samples.length < 3 || samples.some(p=>![p.x,p.y,p.z].every(Number.isFinite))) return null;
  const start = samples[0];
  const tip = samples.reduce((best,p)=>xz(p,start)>xz(best,start) ? p : best, start);
  const reach = xz(start,tip);
  if (reach > 22 || samples.some(p=>Math.abs(p.y-start.y)>32)) return null;
  // A near-vertical dive is valid even when it has no horizontal bearing.
  if (samples.filter(p=>p.y < start.y-1.25).length >= 2)
    return { x:start.x,z:start.z,dive:{x:tip.x,z:tip.z} };
  if (reach < 3 || tip.y < start.y+0.5) return null;
  return { x:start.x,z:start.z,dx:(tip.x-start.x)/reach,dz:(tip.z-start.z)/reach };
}

export function crossing(a,b) {
  if (!a || !b || a.dive || b.dive || xz(a,b) < 16) return null;
  const det = a.dx*b.dz-a.dz*b.dx;
  if (!Number.isFinite(det) || Math.abs(det) < 0.008) return null;
  const dx = b.x-a.x, dz = b.z-a.z;
  const first = (dx*b.dz-dz*b.dx)/det;
  const second = (dx*a.dz-dz*a.dx)/det;
  // Lines aren't rays. Negative distances are usually a different stronghold
  // taking over or an overshoot, not evidence for a backwards trip.
  if (!(first>0 && second>0 && first<8000 && second<8000)) return null;
  return { x:a.x+first*a.dx, z:a.z+first*a.dz };
}

export function recordBearing(s,b) {
  const history = s.bearings ??= [];
  const previous = history.at(-1);
  history.push(b);
  if (history.length > 8) history.shift();
  if (b.dive) {
    s.descent = b.dive;
    delete s.destination;
    return;
  }
  const estimate = crossing(previous,b);
  if (estimate) s.destination = estimate;
  else if (previous && !previous.dive && previous.dx*b.dx+previous.dz*b.dz < -0.94) {
    s.destination = {x:(b.x+previous.x)/2,z:(b.z+previous.z)/2};
  } else {
    // Deliberate lateral baseline for the next throw, rather than repeatedly
    // taking almost collinear measurements and exhausting the portal reserve.
    const side = history.length % 2 ? 80 : -112;
    s.destination = {x:b.x+b.dx*120-b.dz*side, z:b.z+b.dz*120+b.dx*side};
  }
  s.detours = 0;
}

export async function observeThrow(bot,timeout=6500) {
  const origin = bot.entity.position.clone();
  const previous = new Set(Object.values(bot.entities || {}).map(e=>e.id));
  const samples = [];
  let eye, done, timer;
  const stop = () => done();
  const sample = e => {
    if (eye && e.id===eye.id && e.position && samples.length<160)
      samples.push(point(e.position));
  };
  const spawned = e => {
    if (eye || e.name !== "eye_of_ender" || previous.has(e.id) ||
        !e.position || origin.distanceTo(e.position) > 3) return;
    eye = e;
    sample(e);
  };
  const gone = e => { if (eye && e.id===eye.id) stop(); };
  const finished = new Promise(resolve=>{done=resolve; timer=setTimeout(stop,timeout);});
  bot.on("entitySpawn",spawned);
  bot.on("entityMoved",sample);
  bot.on("entityGone",gone);
  bot.on("death",stop);
  bot.on("end",stop);
  try {
    bot.activateItem();
    await finished;
    return {bearing:eyeBearing(samples), last:samples.at(-1)};
  } finally {
    clearTimeout(timer);
    bot.off("entitySpawn",spawned);
    bot.off("entityMoved",sample);
    bot.off("entityGone",gone);
    bot.off("death",stop);
    bot.off("end",stop);
  }
}

// Never allow the pathfinder to solve a blocked corridor by mining below the
// player, breaking a portal frame, opening lava, or building over an abyss.
// The only excavations allowed underground are explicit, checked mine() calls.
async function walk(bot,goal,ms=6500) {
  if (!ready(bot)) return false;
  const pf = bot.pathfinder, m = pf.movements;
  const limits = {canDig:false,allowParkour:false,allow1by1towers:false,
    scafoldingBlocks:[],maxDropDown:1,infiniteLiquidDropdownDistance:false};
  const restore = Object.keys(limits).map(k=>[k,Object.getOwnPropertyDescriptor(m,k)]);
  let timer;
  try {
    Object.assign(m,limits);
    await Promise.race([pf.goto(goal),new Promise(resolve=>{timer=setTimeout(resolve,ms);})]);
    return ready(bot) && goal.isEnd(bot.entity.position.floored());
  } catch { return false; }
  finally {
    clearTimeout(timer);
    if (pf.goal === goal) pf.setGoal(null);
    for (const [k,d] of restore) {
      if (d) Object.defineProperty(m,k,d);
      else delete m[k];
    }
  }
}

async function travel(bot,s,to,why) {
  const p = bot.entity.position.clone();
  const remaining = xz(p,to);
  const attempts = s.detours || 0;
  const angle = Math.atan2(to.z-p.z,to.x-p.x) + [0,0.65,-0.65,1.3,-1.3,2,-2][attempts%7];
  const stride = attempts ? Math.min(7,remaining) : Math.min(20,remaining);
  const goal = new GoalNearXZ(p.x+stride*Math.cos(angle),p.z+stride*Math.sin(angle),stride<6 ? 0 : 1);
  await walk(bot,goal,8000);
  const moved = bot.entity && xz(p,bot.entity.position)>1;
  s.detours = moved && xz(bot.entity.position,to)<remaining-1 ? 0 : attempts+1;
  return result(!!moved,why+"; "+Math.round(remaining)+" blocks left; detours="+s.detours);
}

async function recoverEye(bot,where) {
  if (!where || !ready(bot)) return;
  await sleep(220);
  const dropped = Object.values(bot.entities || {}).find(e=>e?.name==="item" &&
    e.getDroppedItem?.()?.name===EYE && xz(e.position,where)<5 &&
    e.position.distanceTo(bot.entity.position)<19);
  if (!dropped) return;
  // Wait briefly for the drop to land; do not jump into a ravine to save it.
  for (let n=0;n<12 && ready(bot) && dropped.isValid!==false;n++) {
    const target = dropped.position.floored();
    if (fit(bot,target)) {
      await walk(bot,stepTo(target),5500);
      await sleep(300);
      return;
    }
    await sleep(100);
  }
}

function replenish(state,amount) {
  state.tracking = false;
  state.eyesNeeded = amount;
  return result(false,"need "+amount+" eyes before continuing");
}

async function track(bot,s,state,log) {
  if (s.destination && xz(bot.entity.position,s.destination)>3)
    return travel(bot,s,s.destination,"following eye");
  if (countItem(bot,EYE)<=12) return replenish(state,16);
  const clear = () => !bot.entity.isInWater && bot.entity.onGround!==false &&
    [2,3,4].every(n=>bot.blockAt(bot.entity.position.floored().offset(0,n,0))?.boundingBox==="empty");
  if (s.lostEye && xz(bot.entity.position,s.lostEye)>1) {
    s.blind = false;
    delete s.lostEye;
  }
  if (!clear() || s.blind) {
    const p = bot.entity.position.floored();
    const turn = s.clearanceTurns = (s.clearanceTurns || 0)+1;
    const [dx,dz] = dirs[turn % dirs.length];
    const moved = await travel(bot,s,p.offset(dx*7,0,dz*7),"seeking clear launch");
    if (moved.ok) { s.blind = false; delete s.lostEye; return moved; }
    // A vanished eye is not a bearing. Prefer relocation, but a stranded
    // player gets ONE stationary retry after a full cycle of blocked routes.
    if (!s.lostEye || s.lostEye.retried || !ready(bot) || !clear() ||
        ++s.lostEye.blocked<dirs.length) return moved;
  }
  const item = bot.inventory.items().find(i=>i.name===EYE);
  if (!item) return replenish(state,16);
  await bot.equip(item,"hand");
  await bot.look(bot.entity.yaw,Math.PI/2,true);
  if (!equipped(bot) || !ready(bot) || !clear() || state.guard?.status?.().emergency)
    return result(false,"throw interrupted");
  if (countItem(bot,EYE)<=12) return replenish(state,16);
  const from = point(bot.entity.position);
  if (s.lostEye) {
    if (!fit(bot,bot.entity.position.floored()) || Object.values(bot.entities || {}).some(
      e=>e?.name==="eye_of_ender" && e.isValid!==false)) return result(false,"waiting for safe retry");
    s.lostEye.retried = true;
  }
  state.tracking = true;
  s.throws = (s.throws||0)+1;
  const {bearing,last} = await observeThrow(bot);
  if (!ready(bot)) return result(false,"tracking interrupted");
  if (bearing) {
    s.blind = false;
    delete s.lostEye;
    recordBearing(s,bearing);
  } else {
    s.blind = true;
    s.lostEye ??= {...from,blocked:0};
    delete s.destination;
  }
  if (!bearing?.dive) await recoverEye(bot,last);
  log("[stronghold] eye "+s.throws+": "+(bearing?.dive ? "diving" : bearing ? "bearing" : "inconclusive"));
  return result(!!bearing,bearing?.dive ? "eye dived" : bearing ? "eye measured" : "no usable flight; relocate");
}

// The player never excavates their own support. Check the whole planned cut
// before the first swing and recheck after each change (including gravel).
export function safeStep(bot,q,level=false) {
  const feet = bot.entity.position;
  const p = feet.floored();
  if (q.y!==p.y-(level ? 0 : 1) || Math.abs(q.x-p.x)+Math.abs(q.z-p.z)!==1 ||
      (Math.abs(feet.x-q.x-0.5)<0.8 && Math.abs(feet.z-q.z-0.5)<0.8)) return false;
  const support = bot.blockAt(q.offset(0,-1,0));
  const top = bot.blockAt(q.offset(0,level ? 2 : 3,0));
  if (!floor(support) || FALLING.test(support.name) || hazard(top) || FALLING.test(top.name)) return false;
  return (level ? [1,0] : [2,1,0]).every(y=>{
    const pos = q.offset(0,y,0);
    const block = bot.blockAt(pos);
    if (hazard(block) || block.getProperties?.().waterlogged) return false;
    if (block.boundingBox==="empty") return true;
    if (!block.diggable || !(NEUTRAL.test(block.name) || BRICKS.includes(block.name))) return false;
    return !dirs.some(([x,z])=>{
      const side = bot.blockAt(pos.offset(x,0,z));
      return hazard(side) || side.getProperties?.().waterlogged;
    });
  });
}

async function descend(bot,data,s) {
  const p = bot.entity.position.floored();
  if (!s.started && xz(p,s.descent)>4) return travel(bot,s,s.descent,"return to eye dive");
  if (p.y <= (bot.game.minY ?? -64)+4) {
    // At the bottom without an entrance: do not keep drilling into bedrock.
    delete s.descent;
    s.started = false;
    s.blind = true;
    return result(false,"bottom reached; need a new eye observation");
  }
  s.started = true;
  // If the target column is a hollow roof or a fluid pocket, cut a short
  // level bypass and look for a supported stair from there. Never open the
  // floor above the empty space. Rank previously used bypasses last.
  const sides = dirs.map(([x,z])=>p.offset(x,0,z));
  const candidates = sides.map(q=>q.offset(0,-1,0)).sort((a,b)=>xz(a,s.descent)-xz(b,s.descent));
  const rank = q=>(s.visits[key(q)]||0)*20+xz(q,s.descent);
  candidates.push(...sides.filter(q=>xz(q,s.descent)<9).sort((a,b)=>rank(a)-rank(b)));
  const prior = s.previousStep;
  for (const q of candidates) {
    const level = q.y===p.y;
    if (prior && prior.x===q.x && prior.z===q.z && prior.y>p.y) continue;
    const k = key(q);
    if (s.blocked[k] || !safeStep(bot,q,level)) continue;
    for (const y of level ? [1,0] : [2,1,0]) {
      if (!ready(bot) || !p.equals(bot.entity.position.floored()) || !safeStep(bot,q,level))
        return result(false,"stair interrupted");
      const b = bot.blockAt(q.offset(0,y,0));
      if (b.boundingBox==="empty") continue;
      if (!inReach(bot,b)) break;
      const r = await mine(bot,data,b);
      if (!r.ok) { s.blocked[k] = s.tick+5; break; }
    }
    if (!ready(bot) || !fit(bot,q) || !safeStep(bot,q,level)) continue;
    const ok = await walk(bot,stepTo(q),2800);
    if (ok) {
      s.previousStep = point(p);
      s.visits[key(p)] = (s.visits[key(p)]||0)+1;
    } else s.blocked[k] = s.tick+5;
    return result(ok,(level ? "bypass obstruction" : "descending stair")+"; Y="+Math.floor(bot.entity.position.y));
  }
  return result(false,"no safe stair from "+p);
}

async function exploreRooms(bot,data,s) {
  const p = bot.entity.position.floored();
  const here = key(p);
  s.visits[here] = (s.visits[here]||0)+1;
  const doors = seen(bot,data,OPENINGS,5,36).filter(b=>!b.getProperties().open &&
    b.position.y>=p.y && b.position.y<=p.y+1 && inReach(bot,b) && !s.blocked[key(b.position)]);
  const door = doors.find(b=>b.name.endsWith("_door")) || doors.find(b=>b.name==="iron_bars" &&
    Math.abs(b.position.x-p.x)+Math.abs(b.position.z-p.z)===1);
  if (door) {
    const r = await mine(bot,data,door);
    if (!r.ok) s.blocked[key(door.position)] = s.tick+15;
    else return r;
  }

  // Branches are discovered by walking the corridors, not by reading the
  // floor plan. When a dead end is reached, revisit an observed branch.
  const choices = [];
  for (const [x,z] of dirs) {
    for (const dy of [0,1,-1]) {
      const q = p.offset(x,dy,z);
      if (!fit(bot,q) || s.blocked[key(q)]) continue;
      const delta = q.offset(0.5,1.4,0.5).minus(eyes(bot));
      if (bot.world.raycast(eyes(bot),delta.unit(),delta.norm()-0.05)) continue;
      const visits = s.visits[key(q)] || 0;
      const turns = s.heading?.x===x && s.heading?.z===z ? 0 : 1;
      choices.push({q,x,z,visits,score:visits*10+turns});
      break;
    }
  }
  choices.sort((a,b)=>a.score-b.score);
  const fresh = choices.filter(c=>!c.visits);
  const branches = s.branches ??= [];
  if (fresh.length>1 && !branches.some(b=>key(b)===here)) branches.push(point(p));
  if (!fresh.length) {
    while (branches.length) {
      const q = at(branches.pop());
      if (key(q)===here || s.blocked[key(q)]) continue;
      const ok = await walk(bot,stepTo(q),6000);
      if (!ok) s.blocked[key(q)] = s.tick+12;
      return result(ok,"backtrack to branch "+q);
    }
  }
  const choice = choices[0];
  if (!choice) return result(false,"no safe stronghold corridor");
  const ok = await walk(bot,stepTo(choice.q),2600);
  if (ok) s.heading = {x:choice.x,z:choice.z};
  else s.blocked[key(choice.q)] = s.tick+12;
  return result(ok,"corridor "+choice.q+"; visited="+Object.keys(s.visits).length);
}

export async function insertEye(bot,frame) {
  const item = bot.inventory.items().find(i=>i.name===EYE);
  if (!item || !ready(bot)) return false;
  await bot.equip(item,"hand");
  const live = bot.blockAt(frame.position);
  if (!equipped(bot) || !ready(bot) || socket(live)!==false || !inReach(bot,live)) return false;
  await bot.activateBlock(live);
  // A click is not proof: check the resulting block state, even on a laggy
  // server. If another action changed the world, don't double-consume.
  for (let n=0;n<16;n++) {
    if (socket(bot.blockAt(frame.position)) === true) return true;
    if (!ready(bot)) return false;
    await sleep(75);
  }
  return false;
}

async function getBridgeStock(bot,data) {
  const p = bot.entity.position.floored();
  const material = seen(bot,data,["stone","deepslate","dirt","granite","andesite","diorite"],5,80)
    .find(b=>b.position.y>=p.y && b.position.y<=p.y+1 && inReach(bot,b) &&
      !FALLING.test(bot.blockAt(b.position.offset(0,1,0))?.name));
  return material ? mine(bot,data,material) : result(false,"need 48 bridge blocks for the End");
}

async function enter(bot,data,s,frames,portals) {
  if (!countItem(bot,i=>i.name.endsWith("_pickaxe"))) return result(false,"need pickaxe for the End");
  if (countItem(bot,i=>BUILDING.test(i.name))<48) return getBridgeStock(bot,data);
  if (bot.health < 16 || bot.food < 12) return result(false,"replenish before entering the End");
  const p = bot.entity.position;
  const options = [];
  for (const f of frames) {
    if (socket(f)!==true || s.blocked[key(f.position)]) continue;
    for (const [x,z] of dirs) {
      const first = f.position.offset(x,0,z), middle = first.offset(x,0,z);
      if (!portals.some(b=>b.position.equals(first)) || bot.blockAt(middle)?.name!==PORTAL) continue;
      const top = f.position.offset(0,1,0);
      if (fit(bot,top)) options.push({first,middle,top,distance:p.distanceTo(top)});
    }
  }
  const choice = options.sort((a,b)=>a.distance-b.distance)[0];
  if (!choice) {
    // At floor level the frame can occlude the adjacent active cells. Get
    // above the rim before trying to cross, never step onto unchecked lava.
    const top = frames.filter(f=>socket(f) && !s.blocked[key(f.position)])
      .map(f=>f.position.offset(0,1,0)).filter(q=>fit(bot,q) && !q.equals(p.floored()))
      .sort((a,b)=>a.distanceTo(p)-b.distanceTo(p))[0];
    if (!top) return result(false,"no verified landing strip into the portal");
    const ok = await walk(bot,stepTo(top),4800);
    if (!ok) s.blocked[key(top.offset(0,-1,0))] = s.tick+5;
    return result(ok,"move to inspect active cells");
  }
  if (!choice.top.equals(p.floored())) {
    const ok = await walk(bot,stepTo(choice.top),4800);
    if (!ok) s.blocked[key(choice.top.offset(0,-1,0))] = s.tick+5;
    return result(ok,"approach active portal rim");
  }
  // The pathfinder correctly refuses to walk over lava. Only override it
  // for two observed portal blocks immediately ahead, for a bounded time.
  await bot.lookAt(center(choice.middle),true);
  if (!ready(bot) || !choice.top.equals(bot.entity.position.floored())) return result(false,"entry interrupted");
  try {
    for (let n=0;n<13 && ready(bot);n++) {
      if ([choice.first,choice.middle].some(q=>bot.blockAt(q)?.name!==PORTAL)) break;
      if (xz(bot.entity.position,center(choice.first))<0.42) break;
      bot.setControlState("forward",true);
      await sleep(50);
    }
  } finally { bot.setControlState("forward",false); }
  for (let n=0;n<12 && ready(bot);n++) await sleep(80);
  return end(bot) ? {ok:true,message:"entered the End",milestone:"END_ENTER"} :
    result(false,"waiting for actual dimension change");
}

async function portalRoom(bot,data,state,s,frames,portals) {
  s.exploring = true;
  const p = bot.entity.position;
  if (portals.length) return enter(bot,data,s,frames,portals);
  const spawner = seen(bot,data,["spawner"],8,4).find(b=>inReach(bot,b) && !s.blocked[key(b.position)]);
  if (spawner) {
    const mined = await mine(bot,data,spawner);
    if (mined.ok) return mined;
    s.blocked[key(spawner.position)] = s.tick+12;
  }
  const empty = frames.filter(f=>socket(f)===false && !s.blocked[key(f.position)])
    .sort((a,b)=>p.distanceTo(a.position)-p.distanceTo(b.position));
  if (empty.length && !countItem(bot,EYE)) return replenish(state,empty.length);
  const target = empty.find(f=>inReach(bot,f)) || empty[0];
  if (target) {
    const k = key(target.position);
    if (!inReach(bot,target)) {
      const ok = await walk(bot,new GoalLookAtBlock(target.position,bot.world,{reach:4.15}));
      if (!ok || !inReach(bot,target)) s.blocked[k] = s.tick+4;
      return result(ok && !!inReach(bot,target),"approach visible socket");
    }
    const ok = await insertEye(bot,target);
    if (!ok) s.blocked[k] = s.tick+4;
    else s.inserted = (s.inserted||0)+1;
    return result(ok,ok ? "verified filled frame "+k : "frame update not confirmed");
  }
  // All currently visible faces are filled. Change vantage point to expose
  // the far sockets rather than inferring that the portal already opened.
  const views = frames.map(f=>f.position.offset(0,1,0)).filter(q=>fit(bot,q) &&
    !s.blocked[key(q)] && !q.equals(p.floored()));
  views.sort((a,b)=>(s.visits[key(a)]||0)-(s.visits[key(b)]||0) || a.distanceTo(p)-b.distanceTo(p));
  if (!views.length) return exploreRooms(bot,data,s);
  const q = views[0], k = key(q);
  const ok = await walk(bot,stepTo(q),5000);
  if (ok) s.visits[k] = (s.visits[k]||0)+1;
  else s.blocked[k] = s.tick+6;
  return result(ok,"inspect remaining frame faces");
}

export async function phaseStronghold(bot,mcData,state,log=()=>{}) {
  if (state.proof?.invalid || state.proof?.deaths || bot.isAlive===false || bot.health<=0)
    return result(false,"inactive hardcore attempt");
  if (end(bot)) return {ok:true,message:"already in the End",milestone:"END_ENTER"};
  if (!ready(bot)) return result(false,"need safe Overworld conditions");
  const s = state.stronghold ??= {};
  s.tick = (s.tick || 0)+1;
  s.blocked ??= {};
  s.visits ??= {};
  for (const [k,v] of Object.entries(s.blocked)) if (v<=s.tick) delete s.blocked[k];
  try {
    const observed = seen(bot,mcData,[FRAME,PORTAL],18,40);
    const frames = observed.filter(b=>b.name===FRAME);
    const portals = observed.filter(b=>b.name===PORTAL);
    if (frames.length) {
      state.tracking = true;
      s.room = point(frames[0].position);
      return await portalRoom(bot,mcData,state,s,frames,portals);
    }
    if (s.room) {
      const known = at(s.room);
      if (known.distanceTo(bot.entity.position)>4) {
        const reached = await walk(bot,new GoalLookAtBlock(known,bot.world,{reach:4.15}));
        if (reached) return result(true,"back to observed portal");
      }
    }
    if (s.exploring) return await exploreRooms(bot,mcData,s);
    if (!s.descent) return await track(bot,s,state,log);
    const p = bot.entity.position.floored();
    const brickFloor = seen(bot,mcData,BRICKS,8,90)
      .filter(b=>Math.abs(b.position.y+1-p.y)<=2 && fit(bot,b.position.offset(0,1,0)));
    if (brickFloor.length>=3) {
      s.exploring = true;
      return await exploreRooms(bot,mcData,s);
    }
    return await descend(bot,mcData,s);
  } catch (e) {
    return result(false,"stronghold interrupted: "+e.message);
  }
}
