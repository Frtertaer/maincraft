/** Fortress scouting, remembered return route, pearls and eyes. */
import { setTimeout as sleep } from "node:timers/promises";
import { equipBestWeapon } from "./actions.js";
import { netherWalk, available, seen, go, explore, eyes, pickup, craft, countItem as n, floor } from "./hardcore-primitives.js";
import { portalBlock, transit } from "./hardcore-portal.js";
import { station, tunnel } from "./hardcore-overworld.js";
export { phasePortal } from "./hardcore-portal.js";

const current = bot=>bot.entity.position.floored();
function lineOfSight(bot,e) {
  const pos=eyes(bot), delta=e.position.offset(0,0.9,0).minus(pos);
  return delta.norm()<0.1 || !bot.world.raycast(pos,delta.unit(),delta.norm()-0.05);
}
function target(bot,name,range=30) {
  return Object.values(bot.entities || {}).filter(e=>e?.name===name && e.isValid!==false &&
    e.position.distanceTo(bot.entity.position)<range && lineOfSight(bot,e))
    .sort((a,b)=>a.position.distanceTo(bot.entity.position)-b.position.distanceTo(bot.entity.position))[0];
}

async function hunt(bot,data,state,enemy,item) {
  if (bot.health<14 || bot.food<10) return {ok:false,message:"recover before "+enemy.name};
  if (enemy.position.distanceTo(bot.entity.position)>2.9) {
    const path=await go(bot,data,enemy.position,2,4000);
    if (!path.ok || enemy.position.distanceTo(bot.entity.position)>3) return path;
  }
  const before=n(bot,item);
  await equipBestWeapon(bot);
  for (let i=0;i<5 && bot.health>=12 && bot.entities[enemy.id] &&
       enemy.isValid!==false && !state.guard?.status?.().emergency;i++) {
    if (enemy.position.distanceTo(bot.entity.position)>3 || !lineOfSight(bot,enemy)) break;
    await bot.lookAt(enemy.position.offset(0,0.7,0),true);
    await bot.attack(enemy);
    await sleep(650);
  }
  if (!bot.entities[enemy.id] || enemy.isValid===false) await pickup(bot,data,i=>i.name===item,7);
  const added=n(bot,item)-before;
  return {ok:added>0,message:enemy.name+" drop "+item+" +"+added};
}

function rememberRoute(bot,state) {
  const trail=state.netherTrail ??= [];
  const here=current(bot);
  if (!trail.length || trail.at(-1).distanceTo(here)>6) {
    const loop=trail.findIndex(p=>p.distanceTo(here)<4);
    if (loop>=0) trail.splice(loop+1);
    else trail.push(here);
  }
}

export function phaseNetherBlaze(bot,data,state) {
  return netherWalk(bot,state,()=>searchBlazes(bot,data,state),{ok:false,message:"unsafe Nether footing"});
}

async function searchBlazes(bot,data,state) {
  rememberRoute(bot,state);
  if (!state.netherGate) state.netherGate=portalBlock(bot,data)?.position || current(bot);
  const before=n(bot,"blaze_rod");
  await pickup(bot,data,i=>i.name==="blaze_rod",10);
  if (n(bot,"blaze_rod")>before) return {ok:true,message:"blaze rod recovered",milestone:"BLAZE_ROD"};
  const blaze=target(bot,"blaze");
  if (blaze) {
    const r=await hunt(bot,data,state,blaze,"blaze_rod");
    if (n(bot,"blaze_rod")>before) r.milestone="BLAZE_ROD";
    return r;
  }
  const spawner=seen(bot,data,["spawner"],28).find(b=>available(state,b));
  if (spawner) {
    if (current(bot).distanceTo(spawner.position)>6) return go(bot,data,spawner.position,5,7000);
    // Pause outside the cage. Do not break the spawner.
    await sleep(1200);
    return {ok:true,message:"watching fortress spawner"};
  }
  const brick=seen(bot,data,["nether_bricks","nether_brick_fence","nether_brick_stairs"],48,100)
    .find(b=>available(state,b) && b.position.distanceTo(bot.entity.position)>6);
  if (brick) {
    const r=await go(bot,data,brick.position,3,8000);
    (state.skip??=new Map()).set(brick.position.toString(),Date.now()+45000);
    if (r.ok) r.milestone="FORTRESS";
    return r;
  }
  const path=await explore(bot,data,state,"search fortress",{leaveNetherPad:true});
  if (!path.ok && state.retries>=2) return tunnel(bot,data,state,Math.floor(bot.entity.position.y));
  return path;
}

export async function phaseReturn(bot,data,state) {
  const portal=portalBlock(bot,data);
  if (portal) {
    const r=await transit(bot,data,portal.position,"overworld",state);
    if (r.ok) {state.netherTrail=[];state.netherGate=null;}
    return r;
  }
  const route=state.netherTrail || [];
  while (route.length && route.at(-1).distanceTo(bot.entity.position)<3.5) route.pop();
  const next=route.at(-1) || state.netherGate;
  if (!next) return explore(bot,data,state,"rediscover return portal");
  const path=await go(bot,data,next,1,9500);
  if (!path.ok && state.retries>=2 && route.length>1) route.pop();
  return path;
}

async function rangedGear(bot,data) {
  const bow=!n(bot,"bow") && n(bot,"string")>=3 && n(bot,"stick")>=3;
  const arrows=n(bot,"arrow")<40 && n(bot,"stick") && n(bot,"flint") && n(bot,"feather");
  if (!bow && !arrows) return null;
  const table=await station(bot,data,"crafting_table");
  if (!table.ok) return null;
  return craft(bot,data,bow?"bow":"arrow");
}

export async function phasePearls(bot,data,state) {
  const before=n(bot,"ender_pearl");
  await pickup(bot,data,i=>i.name==="ender_pearl",12);
  if (n(bot,"ender_pearl")>before) return {ok:true,message:"pearl recovered",milestone:"PEARL"};
  const monster=target(bot,"enderman",24);
  if (monster && bot.health>=17) {
    const r=await hunt(bot,data,state,monster,"ender_pearl");
    if (n(bot,"ender_pearl")>before) r.milestone="PEARL";
    return r;
  }
  if (await pickup(bot,data,i=>["bow","string","arrow","feather","flint"].includes(i.name),10))
    return {ok:true,message:"ranged supplies"};
  if (state.retries<2) {
    const gear=await rangedGear(bot,data);
    if (gear) return gear;
    const spider=!n(bot,"bow") && n(bot,"string")<3 && target(bot,"spider",12);
    if (spider) return hunt(bot,data,state,spider,"string");
  }
  return explore(bot,data,state,"search endermen");
}

export async function phaseEyes(bot,data,state) {
  const start=n(bot,"ender_eye");
  const need=Math.max(0,(state.eyesNeeded ?? 16)-start);
  const powder=n(bot,"blaze_powder");
  if (powder<need) {
    const rods=Math.min(n(bot,"blaze_rod"),Math.ceil((need-powder)/2));
    if (!rods) return {ok:false,message:"insufficient blaze rods"};
    return craft(bot,data,"blaze_powder",2*rods);
  }
  const amount=Math.min(need,n(bot,"ender_pearl"),powder,4);
  if (!amount) return {ok:false,message:"no pearl/powder pair"};
  const r=await craft(bot,data,"ender_eye",amount);
  if (n(bot,"ender_eye")>start) r.milestone="EYES_CRAFT";
  return r;
}
