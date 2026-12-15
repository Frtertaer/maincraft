/** Shared player actions. No access to files, commands or world generation. */
import { markTurn } from "./hardcore-stall.js";
import { setTimeout as sleep } from "node:timers/promises";
import { miningTarget, digResource } from "./hardcore-mining.js";
import { executeAction } from "./actions.js";
import { Vec3 } from "vec3";
import World from "prismarine-world";

export function countItem(bot, pred) {
  const match = typeof pred === "function" ? pred : i => i.name === pred;
  return bot.inventory.items().reduce((n,i) => n + (match(i) ? i.count : 0), 0);
}
export const hasAny = (bot,names) => names.some(name => countItem(bot,name) > 0);
export const dirs = [[1,0],[0,1],[-1,0],[0,-1]];
export const air = b => !!b && ["air","cave_air","void_air"].includes(b.name);
export const hazard = b => !b || /^(?:lava|water|fire|soul_fire|magma_block|powder_snow|campfire|cactus|pointed_dripstone)$/.test(b.name);
export const floor = b => !hazard(b) && b.boundingBox === "block";
export const fit = (bot,p) => floor(bot.blockAt(p.offset(0,-1,0))) &&
  [0,1].every(y => { const b=bot.blockAt(p.offset(0,y,0)); return !hazard(b)&&b.boundingBox==="empty"; });
// Per-client, short-lived memory only. A window opening is not a craft:
// Mineflayer can predict slot 0 before the inventory is server-corrected.
const workstations=new WeakMap();
function tableRecord(bot,pos) {
  let records=workstations.get(bot);
  if (!records) workstations.set(bot, records=new Map());
  const key=bot.game.dimension+":"+pos.toString();
  if (!records.has(key)) {
    if (records.size>=32) records.delete(records.keys().next().value);
    records.set(key,{own:false,misses:0,until:0});
  }
  const record=records.get(key);
  if (record.until<=Date.now()) record.misses=0;
  return record;
}
export function tableRejected(bot,pos) { return tableRecord(bot,pos).misses>=2; }
export function movableTable(bot,pos) { return tableRejected(bot,pos) && tableRecord(bot,pos).own; }
export function tableInReach(bot,data) {
  return seen(bot,data,["crafting_table"],4).find(b=>
    !tableRejected(bot,b.position) && center(b.position).distanceTo(eyes(bot))<4);
}

export async function craft(bot,data,item,count=1) {
  markTurn(bot,"craft",item);
  const id=data.itemsByName[item]?.id;
  if (!id || !Number.isInteger(count) || count<1) return {ok:false,message:"invalid recipe "+item};
  let table=null;
  let recipe=bot.recipesFor(id,null,count,null)[0];
  if (!recipe) {
    table=tableInReach(bot,data);
    if (!table) return {ok:false,message:"need visible table or materials for "+item};
    recipe=bot.recipesFor(id,null,count,table)[0];
  }
  if (!recipe) return {ok:false,message:"missing ingredients for "+item};
  if (bot.currentWindow) return {ok:false,message:"busy "+bot.currentWindow.type};
  const before=countItem(bot,item);
  const event={item,count,table:table?.position.toString() ?? null,window:"inventory",outputSlotSeen:false};
  const opened=w=>{event.window=w.type;event.id=w.id;};
  const serverSlot=packet=>{
    if (packet.windowId!==event.id || packet.slot!==0) return;
    if (packet.item?.itemId===id || bot.currentWindow?.slots[0]?.type===id) event.outputSlotSeen=true;
  };
  if (table) {
    // Paper can correct a just-placed table and the selected slot on the
    // next physics tick. Do not mix the placement and menu transaction.
    await sleep(160);
    if (!visible(bot,table) || bot.blockAt(table.position)?.name!=="crafting_table")
      return {ok:false,message:"crafting station changed"};
    bot.on("windowOpen",opened);
    bot._client.on("set_slot",serverSlot);
  }
  try {
    const batches=Math.ceil(count/recipe.result.count);
    if (typeof bot.craft==="function") markTurn(bot,"craftCall");
    await bot.craft(recipe,batches,table);
  } finally {
    if (table) {
      bot.off("windowOpen",opened);
      bot._client.off("set_slot",serverSlot);
    }
  }
  // Mineflayer can optimistically update a window slot, then receive an
  // authoritative correction. Check the actual inventory after the sync.
  await sleep(180);
  for (let i=0;i<6 && countItem(bot,item)-before<count;i++) await sleep(90);
  const added=countItem(bot,item)-before;
  markTurn(bot,"craftDelta",added);
  if (table) {
    const record=tableRecord(bot,table.position);
    if (added>0) record.misses=0;
    else if (!bot.currentWindow && event.window==="minecraft:crafting") {
      record.misses=record.item===item ? record.misses+1 : 1;
      record.item=item;
      record.until=Date.now()+45000;
    }
    event.changeStation=tableRejected(bot,table.position);
    bot.emit("hardcoreCraft",{...event,added,closed:!bot.currentWindow});
  }
  if (added<=0 && table && !event.changeStation && !event.outputSlotSeen && !bot.currentWindow) {
    // Do not immediately resubmit to an unacknowledged menu.
    const other=dirs.map(([x,z])=>table.position.offset(x,0,z))
      .find(p=>fit(bot,p) && p.distanceTo(bot.entity.position.floored())>=1);
    if (other) await go(bot,data,other,0.5,3000);
  }
  return {ok:added>=count,message:"craft "+item+" verified +"+added+"/"+count};
}
export const center = p => p.offset(0.5,0.5,0.5);
export const eyes = bot => bot.entity.position.offset(0,bot.entity.eyeHeight || 1.62,0);

export function visible(bot,b) {
  if (!b) return false;
  const from = eyes(bot), delta = center(b.position).minus(from);
  const hit = bot.world.raycast(from,delta.unit(),delta.norm()+0.01);
  return hit ? hit.position.equals(b.position) : b.boundingBox === "empty";
}
// A one-block shoulder can hide the centre of an ore while its top is in
// direct reach. Recognize only that face, with the same range as a local dig.
const {RaycastIterator,BlockFace}=World.iterators;
const full=b=>floor(b) && !b.isWaterlogged && b.shapes?.length===1 &&
  b.shapes[0].join(",")==="0,0,0,1,1,1";
export function diamondTop(bot,b,aimed=false) {
  if (!b || !/^(?:deepslate_)?diamond_ore$/.test(b.name)) return null;
  const from=eyes(bot), top=b.position.offset(0.5,1,0.5), delta=top.minus(from);
  const reach=4.2;
  if (delta.y>=0 || delta.norm()>reach || center(b.position).distanceTo(from)>reach ||
      !full(b) || bot.game.dimension!=="overworld" || bot.isAlive===false || bot.health<=0 ||
      bot.entity.onGround!==true || bot.entity.isInLava || bot.entity.isInWater || bot.currentWindow ||
      bot.usingHeldItem || bot.targetDigBlock || bot.pathfinder?.goal) return null;
  const at=p=>bot.blockAt(p,false), here=bot.entity.position.floored();
  if (!full(at(here.offset(0,-1,0))) || !air(at(here)) || !air(at(here.offset(0,1,0))) ||
      !full(at(b.position.offset(0,-1,0))) || !air(at(b.position.offset(0,1,0))) ||
      (b.position.y<here.y && b.position.x===here.x && b.position.z===here.z)) return null;
  const {yaw,pitch}=bot.entity;
  if (aimed && ![yaw,pitch].every(Number.isFinite)) return null;
  const dir=aimed ? new Vec3(-Math.sin(yaw)*Math.cos(pitch),Math.sin(pitch),
    -Math.cos(yaw)*Math.cos(pitch)) : delta.unit();
  const ray=new RaycastIterator(from,dir,aimed?reach:delta.norm()+0.01);
  for(let p=from;p;p=ray.next()) {
    const block=at(new Vec3(p.x,p.y,p.z));
    // WorldSync.raycast skips missing voxels. A void in the client view is
    // not proof of line of sight.
    if (hazard(block) || block.isWaterlogged || !block.shapes) return null;
    const hit=ray.intersect(block.shapes,block.position);
    if (hit) return block.position.equals(b.position) && block.type===b.type &&
      hit.face===BlockFace.TOP && hit.pos.distanceTo(from)<=reach ? top : null;
  }
  return null;
}
export function seen(bot,data,names,range=16,limit=96,view=visible) {
  const ids = names.map(name => data.blocksByName[name]?.id).filter(Number.isInteger);
  if (!ids.length) return [];
  const found=bot.findBlocks({matching:ids,maxDistance:range,count:limit})
    .map(p=>bot.blockAt(p)).filter(b=>view(bot,b));
  // Observe visible candidates before applying skip/cooldown and distance filters.
  if (ids.length===2 && names.includes("iron_ore") && names.includes("deepslate_iron_ore"))
    markTurn(bot,"scan",found.length>0);
  return found;
}
export async function go(bot,data,p,range=1,timeoutMs=6500) {
  const goal = p.floored();
  markTurn(bot,"move",goal);
  const r = await executeAction(bot,{type:"goto",x:goal.x,y:goal.y,z:goal.z,range,timeoutMs},data);
  const reached = (typeof bot.pathfinder?.gotoExact !== "function" || r.ok) &&
    bot.entity.position.floored().distanceTo(goal) <= range;
  if (!reached) markTurn(bot,"blocked");
  return {ok: reached,message: reached ? "reached "+goal : (r.ok ? "path interrupted" : r.message)};
}
// A search goal must be connected to the player, not just a plausible
// endpoint on the far side of a wall. Traversal may backtrack to a branch;
// only a new occupied cell may become the next exploration destination.
const searches=new WeakMap();
function searchMemory(bot,why) {
  const key=bot.game.dimension+":"+why;
  let m=searches.get(bot);
  if (m?.key!==key) searches.set(bot,m={key,visited:new Set(),failed:new Map()});
  for (const [k,t] of m.failed) if (t<=Date.now()) m.failed.delete(k);
  return m;
}
// A pad is the bottom of two neighbouring 3-high active columns, not
// merely one fire block, a remembered coordinate, or an obsidian rectangle.
export function portalPad(bot,p) {
  const column=q=>bot.blockAt(q.offset(0,-1,0))?.name==="obsidian" &&
    [0,1,2].every(y=>bot.blockAt(q.offset(0,y,0))?.name==="nether_portal");
  return column(p) && dirs.some(([x,z])=>column(p.offset(x,0,z)));
}

function scoutDry(b) {
  return !hazard(b) && !b.getProperties?.().waterlogged &&
    !/^(?:bubble_column|soul_campfire|sweet_berry_bush|wither_rose|cobweb|nether_portal|end_portal)$/.test(b.name);
}
const scoutOpen=b=>scoutDry(b) && b.boundingBox==="empty" && b.shapes?.length===0;
function scoutStand(at,p) {
  const b=at(p.offset(0,-1,0));
  return scoutDry(b) && b.boundingBox==="block" &&
    b.shapes?.some(([x,y,z,X,Y,Z])=>x===0 && y===0 && z===0 && X===1 && Y===1 && Z===1) &&
    scoutOpen(at(p)) && scoutOpen(at(p.offset(0,1,0)));
}

export const inNether=dim=>/^(?:minecraft:)?(?:the_)?nether$/.test(dim);
function netherReady(bot,state) {
  return inNether(bot.game?.dimension) && bot.isAlive!==false && bot.health>0 &&
    bot.entity?.onGround===true && !bot.entity.isInLava && !bot.entity.isInWater &&
    !state?.proof?.invalid && state?.proof?.deaths===0 && !state?.guard?.status?.().emergency;
}

// One temporary profile for fortress approaches, scout fallback and guard
// recovery. Never installed on the intentional return through the gateway.
export async function netherWalk(bot,state,run,blocked,recovery=null) {
  const m=bot.pathfinder?.movements, neighbors=m?.getNeighbors;
  const dry=p=>scoutStand(q=>bot.blockAt(q,false),p);
  if (!neighbors || !netherReady(bot,state)) return blocked;
  const from=bot.entity.position.floored(), pad=portalPad(bot,from);
  if ((!pad && !dry(from)) || (recovery && !dry(recovery.target))) return blocked;
  // A diagonal can clip a forbidden corner even if both endpoints are dry.
  // Check full supports on actual A* neighbors, not only the requested goal.
  // Only the single route leaving a pad is cardinal-only. Elsewhere,
  // flat diagonals are fine if both sides of the player's body fit.
  const turn=(p,q)=>p.x===q.x || p.z===q.z || (!pad && p.y===q.y &&
    dry(p.offset(q.x-p.x,0,0)) && dry(p.offset(0,0,q.z-p.z)));
  const walk={canDig:false,allowSprinting:false,allowParkour:false,allow1by1towers:false,
    canOpenDoors:false,scafoldingBlocks:[],exclusionAreasStep:[...(m.exclusionAreasStep||[]),
      b=>scoutOpen(b)?0:101],
    getNeighbors:p=>neighbors.call(m,p).filter(q=>turn(p,q) &&
      Math.abs(p.y-q.y)<=1 && !q.toBreak.length && !q.toPlace.length && dry(q))};
  const saved=Object.keys(walk).map(k=>[k,Object.getOwnPropertyDescriptor(m,k)]);
  let arrived;
  const onGoal=goal=>{arrived=goal;};
  bot.on("goal_reached",onGoal);
  Object.assign(m,walk);
  try {
    const result=await run();
    if (!netherReady(bot,state)) return blocked;
    const at=bot.entity.position.floored();
    if (arrived?.isEnd && !arrived.isEnd(at)) return blocked;
    if (recovery && (at.equals(from) || !recovery.goal.isEnd(at) || !dry(recovery.target))) return blocked;
    return dry(at) || (pad && at.equals(from) && portalPad(bot,at)) ? result : blocked;
  } finally {
    bot.off("goal_reached",onGoal);
    for(const [k,old] of saved) if(m[k]===walk[k]) {
      if(old) Object.defineProperty(m,k,old);
      else delete m[k];
    }
  }
}

function frontier(bot,here,angle,memory,departing) {
  // One bounded flood per decision. Never reuse collision samples next tick.
  const blocks=new Map(), at=p=>{
    const key=p.toString();
    if (!blocks.has(key)) blocks.set(key,bot.blockAt(p,false));
    return blocks.get(key);
  };
  // The occupied portal can seed this search, never be a destination or
  // a transit cell. Keep the dry check for every expansion and A* step.
  if (!scoutStand(at,here) && !departing) return null;
  const queue=[{p:here,depth:0}], seen=new Set([here.toString()]);
  let best=null, score=-Infinity;
  for (let i=0;i<queue.length && i<192;i++) {
    const node=queue[i];
    if (node.depth>=10) continue;
    for (const [x,z] of dirs) for (const dy of [0,1,-1]) {
      const p=node.p.offset(x,dy,z), key=p.toString();
      if (seen.has(key) || !scoutStand(at,p)) continue;
      if (dy && !scoutOpen(at((dy>0?node.p:p).offset(0,2,0)))) continue;
      seen.add(key);
      const next={p,depth:node.depth+1,prev:node};
      queue.push(next);
      if (memory.visited.has(key) || memory.failed.has(key)) continue;
      const d=p.minus(here);
      const rank=d.norm()+0.5*(d.x*Math.cos(angle)+d.z*Math.sin(angle))-0.12*next.depth;
      if (rank>score) {score=rank;best=next;}
    }
  }
  if (!best) return null;
  // Constrain the actual pathfinder to the connected corridor, including
  // overhead for one-block elevation changes. Keep guard exclusions active.
  const corridor=new Set();
  for (let n=best;n;n=n.prev) {
    corridor.add(n.p.toString());
    corridor.add(n.p.offset(0,1,0).toString());
    if(n.prev && n.p.y!==n.prev.p.y)
      corridor.add((n.p.y<n.prev.p.y?n.p:n.prev.p).offset(0,2,0).toString());
  }
  return {goal:best.p,corridor};
}

export async function explore(bot,data,state,why,{leaveNetherPad=false}={}) {
  const here=bot.entity.position.floored(), angle=state.heading ?? bot.entity.yaw ?? 0;
  const memory=searchMemory(bot,why);
  const mark=()=>{
    if (!bot.entity || bot.entity.onGround===false) return;
    const k=bot.entity.position.floored().toString();
    memory.visited.add(k);
    if(memory.visited.size>192) memory.visited.delete(memory.visited.values().next().value);
  };
  mark();
  const ready=()=>netherReady(bot,state);
  const departing=leaveNetherPad && ready() && portalPad(bot,here);
  const choice=frontier(bot,here,angle,memory,departing);
  const m=bot.pathfinder.movements;
  if (!choice || !m) {
    markTurn(bot,"move"); markTurn(bot,"blocked");
    return {ok:false,message:why+": no fresh connected waypoint"};
  }
  const {goal,corridor}=choice;
  const walking={canDig:false,allowSprinting:false,allowParkour:false,allow1by1towers:false,
    scafoldingBlocks:[],canOpenDoors:false,infiniteLiquidDropdownDistance:false,
    maxDropDown:Math.min(2,m.maxDropDown??2),
    exclusionAreasStep:[...(m.exclusionAreasStep||[]),
      b=>b?.position && corridor.has(b.position.toString()) && scoutOpen(b)?0:101]};
  const saved=Object.fromEntries(Object.keys(walking).map(k=>[k,m[k]]));
  Object.assign(m,walking);
  bot.on("physicsTick",mark);
  try {
    const r=await go(bot,data,goal,0.5,6500);
    mark();
    const ok=r.ok && bot.entity.onGround!==false && (!departing || ready()) &&
      bot.entity.position.floored().equals(goal) && scoutStand(p=>bot.blockAt(p,false),goal);
    if (!ok) memory.failed.set(goal.toString(),Date.now()+15000);
    state.heading=ok ? Math.atan2(goal.z-here.z,goal.x-here.x) : angle+2.4;
    return {ok,message:why+": "+(r.ok && !ok?"unconfirmed landing":r.message)};
  } finally {
    bot.off("physicsTick",mark);
    for(const k of Object.keys(walking)) if(m[k]===walking[k]) m[k]=saved[k];
  }
}

export async function pickup(bot,data,match,range=5) {
  const drop=Object.values(bot.entities || {}).filter(e=>{
    if (!e?.position || e.isValid===false || !(e.position.distanceTo(bot.entity.position)<range)) return false;
    // The entity can arrive before its item-stack metadata. Until then it
    // is not a known drop; do not let an incomplete packet stop gathering.
    let item;
    try {item=e.getDroppedItem?.();} catch {return false;}
    return item && match(item);
  }).sort((a,b)=>a.position.distanceTo(bot.entity.position)-b.position.distanceTo(bot.entity.position))[0];
  if (!drop) return false;
  const target=drop.position.floored();
  if (fit(bot,target)) await go(bot,data,target,0.5,4000);
  await sleep(350);
  return !bot.entities[drop.id];
}

export async function mine(bot,data,b,options) {
  if (!b) return {ok:false,message:"no block"};
  const p=b.position, top=options?.diamondTop, world=bot.world;
  markTurn(bot,"mine",p);
  if (!top && center(p).distanceTo(eyes(bot)) > 4.2) await go(bot,data,p,2,6500);
  const here=bot.entity.position.floored();
  const live=bot.blockAt(p);
  if (!live || live.name!==b.name || center(p).distanceTo(eyes(bot))>4.5 ||
      !(top?diamondTop(bot,live):visible(bot,live)))
    return {ok:false,message:"out of sight or reach: "+b.name};
  markTurn(bot,"mine",p);
  if (live.name==="iron_ore" || live.name==="deepslate_iron_ore") markTurn(bot,"ore");
  if (p.y < here.y && p.x===here.x && p.z===here.z) return {ok:false,message:"underfoot"};
  const safe=block=>!hazard(block) && block.diggable &&
    !dirs.some(([x,z])=>hazard(bot.blockAt(p.offset(x,0,z)))) && !hazard(bot.blockAt(p.offset(0,1,0)));
  if (!safe(live)) return {ok:false,message:"unsafe dig "+b.name};
  const target=miningTarget(bot,live);
  try {
    const economical = /^(stone|cobblestone|deepslate|diorite|andesite|granite|tuff|netherrack)$/.test(live.name)
      && bot.inventory.items().find(i=>i.name==="stone_pickaxe" && live.canHarvest(i.type));
    if (economical) await bot.equip(economical,"hand");
    else await bot.tool.equipForBlock(target,{requireHarvest:true});
  } catch { /* hand-minable blocks are valid without tools */ }
  if (!live.canHarvest(bot.heldItem?.type ?? null)) return {ok:false,message:"tool for "+b.name};
  if (top) {
    const view=aimed=>{
      const current=bot.blockAt(p,false);
      return bot.world===world && !options.interrupted?.() && current?.stateId===live.stateId &&
        safe(current) && diamondTop(bot,current,aimed);
    };
    const aim=view(false), from=eyes(bot);
    if (!aim) return {ok:false,message:"diamond face changed"};
    await bot.lookAt(aim,true);
    // Use Mineflayer's own look update and its normal top-face dig. After the
    // tick recheck the actual gaze, ore, support and hazards before digging.
    await bot.waitForTicks(1);
    if (!eyes(bot).equals(from) || !view(true) || !live.canHarvest(bot.heldItem?.type ?? null))
      return {ok:false,message:"diamond face changed"};
    return digResource(bot,data,target,{lookedAtTop:true});
  }
  return digResource(bot,data,target,options);
}

export async function gather(bot,data,state,b,match,label,options) {
  const start=countItem(bot,match);
  const result=await mine(bot,data,b,options);
  if (result.ok) {
    await sleep(640);
    if (countItem(bot,match)<=start) await pickup(bot,data,match);
  }
  if (countItem(bot,match)>start && (!options?.diamondTop || result.ok))
    return {ok:true,message:label+"="+countItem(bot,match)};
  if (b) (state.skip ??= new Map()).set(b.position.toString(),Date.now()+15000);
  return {ok:false,message:result.ok ? label+": no drop yet" : result.message};
}
export function available(state,b) {
  if (!state.skip) return true;
  for (const [k,v] of state.skip) if (v<=Date.now()) state.skip.delete(k);
  return !state.skip.has(b.position.toString());
}
export async function place(bot,data,item,p,face="top") {
  const stack=bot.inventory.items().find(i=>i.name===item);
  if (!stack || !air(bot.blockAt(p))) return {ok:false,message:"cannot place "+item};
  const directions={top:[0,1,0],bottom:[0,-1,0],west:[-1,0,0],east:[1,0,0],north:[0,0,-1],south:[0,0,1]};
  const direction=new Vec3(...directions[face]);
  const support=bot.blockAt(p.minus(direction));
  // A low viewpoint may see the lateral cap of the portal pillar while
  // a ray to the *centre* of that block hits the block below it.
  const cursor=direction.offset(1,1,1).scaled(0.5);
  let edge;
  if (support && !visible(bot,support)) {
    const origin=eyes(bot);
    for (const x of [0.05,0.95]) for (const z of [0.05,0.95]) {
      const sample=new Vec3(direction.x?cursor.x:x,direction.y?cursor.y:0.93,direction.z?cursor.z:z);
      const delta=support.position.plus(sample).minus(origin);
      const hit=bot.world.raycast(origin,delta.unit(),delta.norm()+0.01);
      if (hit?.position.equals(support.position) && delta.norm()<=4.5) edge=sample;
    }
  }
  if (!floor(support) || center(support.position).distanceTo(eyes(bot))>4.5 || !(edge || visible(bot,support)))
    return {ok:false,message:"support hidden/out of reach for "+item+" at "+p};
  await bot.equip(stack,"hand");
  if (edge && bot._placeBlockWithOptions) await bot._placeBlockWithOptions(support,direction,{delta:edge,swingArm:"right"});
  else await bot.placeBlock(support,direction);
  const ok=bot.blockAt(p)?.name===item;
  if (ok && item==="crafting_table") tableRecord(bot,p).own=true;
  return {ok,message:"place "+item+" "+p};
}
