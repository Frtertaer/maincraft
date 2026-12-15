/** Build or reuse an observed portal. Every placement is re-read on retry. */
import { setTimeout as sleep } from "node:timers/promises";
import { Vec3 } from "vec3";
import { markTurn } from "./hardcore-stall.js";
import {
  countItem as n, hasAny, craft, dirs, fit, floor, air, seen, available, explore, portalPad,
  eyes, center, visible, go, place, mine, gather, pickup
} from "./hardcore-primitives.js";
import { resupply, waterInReach, reachableWater } from "./hardcore-resupply.js";
import { station, tunnel, phaseIron, ironTableSupply } from "./hardcore-overworld.js";

export function framePlan() {
  // Recess the sill into the floor. The two bottom corners are terrain.
  // The other two supports are walkable stairs OUTSIDE the activation plane.
  const plan=[[1,0],[2,0],[0,1],[3,1],[0,2],[3,2],
    [2,1,"support","top",1],[3,2,"support","front",1],
    [0,3],[3,3],[0,4,"support"],[1,4,"obsidian","across"],[2,4,"obsidian","across"]];
  return plan.map(([x,y,item="obsidian",face="top",front=0])=>
    ({x,y,item,face,front,high:y>=3}));
}

const dimension=bot=>String(bot.game?.dimension || "").replace(/^minecraft:/,"").replace(/^nether$/,"the_nether");
const ready=(bot,state)=>bot.health>0 && bot.isAlive!==false && bot.entity?.position &&
  !state?.proof?.invalid && !state?.guard?.status?.().emergency;
const failed=message=>({ok:false,message});
const up=new Vec3(0,1,0);

export function portalBlock(bot,data) {
  return seen(bot,data,["nether_portal"],18).find(b=>portalPad(bot,b.position));
}

async function walk(bot,data,p,timeout=7500,range=0.5) {
  const m=bot.pathfinder.movements;
  const profile={canDig:false,scafoldingBlocks:[],allow1by1towers:false,allowParkour:false,allowSprinting:false};
  const old=m && Object.fromEntries(Object.keys(profile).map(k=>[k,m[k]]));
  if(m) Object.assign(m,profile);
  try { return await go(bot,data,p,range,timeout); }
  finally { if(m) Object.assign(m,old); }
}

export async function transit(bot,data,p,expected,state) {
  const from=dimension(bot);
  if (!ready(bot,state) || !((from==="overworld" && expected==="the_nether") ||
      (from==="the_nether" && expected==="overworld"))) return failed("invalid portal transition");
  if (!portalPad(bot,p)) return failed("portal absent or incomplete");
  let arrived=false;
  const changed=()=>{ if (dimension(bot)===expected) arrived=true; };
  bot.on("game",changed);
  try {
    if (!p.equals(bot.entity.position.floored())) await walk(bot,data,p);
    const started=Date.now();
    while (Date.now()-started<8000 && ready(bot,state)) {
      if (arrived && dimension(bot)===expected) {
        await sleep(450);
        if (!ready(bot,state) || dimension(bot)!==expected) break;
        if (!bot.blockAt(bot.entity.position.floored())) continue;
        return {ok:true,message:"entered "+expected,milestone:expected==="overworld"?"RETURN_OVERWORLD":"NETHER"};
      }
      if (dimension(bot)!==from || !portalPad(bot,bot.entity.position.floored())) break;
      await sleep(150);
    }
    return failed("portal transition not confirmed");
  } finally { bot.off("game",changed); }
}

const scaffold=["cobblestone","cobbled_deepslate","andesite","granite","diorite","tuff","dirt"];
const igniters=["flint_and_steel","fire_charge"];
async function ignition(bot,data,state) {
  if (!n(bot,"iron_ingot")) {
    markTurn(bot,"portalBranch","metal");
    markTurn(bot,"portalMetal","ignite_metal");
    return phaseIron(bot,data,state);
  }
  if (n(bot,"flint")) {
    markTurn(bot,"portalBranch","ignite");
    return craft(bot,data,"flint_and_steel");
  }
  if (await pickup(bot,data,i=>i.name==="flint",5)) return {ok:true,message:"picked up flint"};
  const gravel=seen(bot,data,["gravel"],14).find(b=>available(state,b) &&
    bot.blockAt(b.position.offset(0,1,0))?.name!=="gravel");
  if (gravel) return gather(bot,data,state,gravel,i=>["gravel","flint"].includes(i.name),"gravel/flint");
  if (n(bot,"gravel")) {
    for (const [x,z] of dirs) {
      const p=bot.entity.position.floored().offset(x,0,z);
      if (fit(bot,p) && air(bot.blockAt(p))) return place(bot,data,"gravel",p);
    }
  }
  return tunnel(bot,data,state,-53);
}

async function bucketUse(bot,item,p,ready=()=>true) {
  const stack=bot.inventory.items().find(i=>i.name===item);
  if (!stack || center(p).distanceTo(eyes(bot))>4) return false;
  await bot.equip(stack,"hand");
  await bot.lookAt(center(p),true);
  if(bot.heldItem?.name!==item || !ready()) return false;
  bot.activateItem();
  await sleep(300);
  bot.deactivateItem();
  return bot.heldItem?.name!==item;
}

async function fillWater(bot,state,p) {
  const before=n(bot,"water_bucket");
  const ready=()=>bot.health>0 && !state.guard?.status?.().emergency &&
    fit(bot,bot.entity.position.floored()) && reachableWater(bot,p);
  if (!before && n(bot,"bucket") && ready()) await bucketUse(bot,"bucket",p,ready);
  if(n(bot,"water_bucket")>before)
    return {ok:true,message:"water bucket acquired",milestone:"WATER_BUCKET"};
  (state.skip??=new Map()).set(p.toString(),Date.now()+15000);
  return {ok:false,message:"water bucket unconfirmed"};
}

// Revisit a reachable source before the flint search sends an empty bucket
// further underground. Follow copies of the actual descent in both directions;
// never spend the retreat path on a supply detour. The guard can preempt.
async function waterTrip(bot,data,state) {
  let trip=state.waterTrip;
  if(!trip) {
    if(n(bot,"water_bucket") || !n(bot,"bucket") || n(bot,"obsidian")>=10) return null;
    const direct=waterInReach(bot,data,state);
    if(direct) return fillWater(bot,state,direct);
    const known=state.waterSource;
    const index=known && state.mineTrail?.findIndex(p=>p.equals(known.stand));
    if(index==null || index<0 || !available(state,known)) return null;
    if(seen(bot,data,["obsidian"],12).some(b=>available(state,b))) return null;
    const path=state.mineTrail.slice(index);
    const here=bot.entity.position.floored();
    if(!here.equals(path.at(-1))) path.push(here);
    delete state.waterSource;
    trip=state.waterTrip={source:known.position,leg:path.slice(0,-1),back:path.slice(1).reverse(),fails:0};
  }
  if(!trip.leg.length && trip.back) {
    trip.leg=trip.back;
    delete trip.back;
    if(!trip.leg.length) delete state.waterTrip;
    return fillWater(bot,state,trip.source);
  }
  const r=await resupply(bot,data,state,trip.back?"water":"mine after water",trip.leg);
  trip.fails=r.ok?0:trip.fails+1;
  if(trip.fails>=3 || (!trip.back && !trip.leg.length)) delete state.waterTrip;
  return r;
}

async function obsidian(bot,data,state) {
  if (await pickup(bot,data,i=>i.name==="obsidian",5)) return {ok:true,message:"obsidian pickup"};
  const ore=seen(bot,data,["obsidian"],24).find(b=>available(state,b) &&
    floor(bot.blockAt(b.position.offset(0,-1,0))) &&
    dirs.every(([x,z])=>!["water","lava"].includes(bot.blockAt(b.position.offset(x,0,z))?.name)));
  if (ore) {
    const r=await gather(bot,data,state,ore,i=>i.name==="obsidian","obsidian");
    if (r.ok) r.milestone="OBSIDIAN";
    return r;
  }
  if (!hasAny(bot,["water_bucket","bucket"])) {
    if (n(bot,"iron_ingot")<3) {
      markTurn(bot,"portalBranch","metal");
      markTurn(bot,"portalMetal","vessel_metal");
      return phaseIron(bot,data,state);
    }
    markTurn(bot,"portalBranch","station");
    const supply=await ironTableSupply(bot,data,state);
    if (supply) return supply;
    const table=await station(bot,data,"crafting_table");
    if (!table.ok) return table;
    markTurn(bot,"portalBranch","vessel");
    return craft(bot,data,"bucket");
  }
  if (!n(bot,"water_bucket")) {
    const water=seen(bot,data,["water"],22).find(b=>Number(b.getProperties().level)===0&&available(state,b));
    if (water) {
      if (center(water.position).distanceTo(eyes(bot))>4) return go(bot,data,water.position,2);
      return fillWater(bot,state,water.position);
    }
  } else {
    const source=seen(bot,data,["lava"],22).find(b=>Number(b.getProperties().level)===0&&available(state,b));
    if (source) {
      if (center(source.position).distanceTo(eyes(bot))>4) return go(bot,data,source.position,3);
      for (const [x,z] of dirs) {
        const bank=bot.blockAt(source.position.offset(x,0,z));
        if (!floor(bank) || !visible(bot,bank)) continue;
        const top=bank.position.offset(0,1,0);
        if (!air(bot.blockAt(top)) || center(top).distanceTo(eyes(bot))>4 || top.equals(bot.entity.position.floored())) continue;
        const bucket=bot.inventory.items().find(i=>i.name==="water_bucket");
        await bot.equip(bucket,"hand");
        await bot.lookAt(bank.position.offset(0.5,0.99,0.5),true);
        bot.activateItem();
        await sleep(1800);
        bot.deactivateItem();
        if (bot.blockAt(top)?.name==="water") await bucketUse(bot,"bucket",top);
        await sleep(1000);
        const ok=bot.blockAt(source.position)?.name==="obsidian";
        if (!ok) (state.skip??=new Map()).set(source.position.toString(),Date.now()+20000);
        return {ok,message:ok?"obsidian cast":"water placement unconfirmed"};
      }
    }
  }
  return tunnel(bot,data,state,-53);
}

const terrain=/^(?:grass_block|stone|deepslate|dirt|andesite|diorite|tuff|granite|cobblestone|cobbled_deepslate|short_grass)$/;
const at=({origin,dx,dz},x,y,front=0)=>origin.offset(x*dx-front*dz,y,x*dz+front*dx);
function findSite(bot) {
  const here=bot.entity.position.floored();
  if (!fit(bot,here)) return null;
  const sites=[];
  directions: for (const [x,z] of dirs) {
    const frame={origin:here.offset(x+z,-1,z-x),dx:-z,dz:x,stand:here,clear:[]};
    // Start next to the sill so its recessed supports are actually visible.
    // Two stairs lead to a second viewpoint from which the lintel is in reach.
    for (const i of [1,2]) {
      const sill=at(frame,i,0);
      if (!terrain.test(bot.blockAt(sill)?.name) || !floor(bot.blockAt(sill.offset(0,-1,0))))
        continue directions;
    }
    for (const [i,front] of [[0,0],[3,0],[2,1],[3,1]])
      if (!floor(bot.blockAt(at(frame,i,0,front)))) continue directions;
    // Both side strips must be clear: otherwise a ray from a narrow mine
    // hits the near corner instead of the far jamb on a diagonal.
    for (const front of [1,0]) for (const i of [1,0,2,3]) {
      for (let y=1;y<=4;y++) {
        const p=at(frame,i,y,front), block=bot.blockAt(p);
        if (air(block)) continue;
        if (!terrain.test(block?.name) || p.equals(here)) continue directions;
        frame.clear.push(p);
      }
    }
    sites.push(frame);
  }
  return sites.sort((a,b)=>a.clear.length-b.clear.length)[0];
}

// A ray to a block centre may hit the wrong side. Check the actual click
// position and face, including when aiming at a cap from the upper stair.
function faceHit(bot,ref,dir) {
  if (!floor(ref)) return false;
  const face=dir.y===1?1:dir.x<0?4:dir.x>0?5:dir.z<0?2:3;
  const from=eyes(bot), to=center(ref.position).plus(dir.scaled(0.5));
  const delta=to.minus(from);
  if (delta.norm()>4.5 || delta.norm()<0.1) return false;
  const hit=bot.world.raycast(from,delta.unit(),delta.norm()+0.02);
  return hit?.position.equals(ref.position) && hit.face===face && hit.intersect.distanceTo(to)<0.05;
}

async function construct(bot,data,state) {
  const frame=state.frame, {dx,dz,stand}=frame;
  const high=at(frame,3,3,1);
  const safe=()=>ready(bot,state) && dimension(bot)==="overworld";
  const approach=async p=>{
    if (!safe() || !fit(bot,p)) return false;
    if (!bot.entity.position.floored().equals(p)) await walk(bot,data,p);
    return safe() && bot.entity.position.floored().equals(p) && fit(bot,p);
  };
  if (!frame.prepared) {
    if (!await approach(stand)) return failed("portal work position unavailable");
    const uncleared=frame.clear.filter(p=>!air(bot.blockAt(p)));
    if (uncleared.length) {
      const b=uncleared.map(p=>bot.blockAt(p)).find(b=>terrain.test(b?.name) && visible(bot,b));
      if (!b) {state.frame=null;return explore(bot,data,state,"find open portal site");}
      const r=await mine(bot,data,b,{reportAir:!!state.guard});
      // One-use receipt, only inside this site's planned clearance pass.
      if (r.ok && r.airAt && safe()) state.guard?.notePortalCut?.(frame,r.airAt);
      return r;
    }
    for (const x of [1,2]) {
      const p=at(frame,x,0), block=bot.blockAt(p);
      if (!safe() || !floor(bot.blockAt(p.offset(0,-1,0)))) return failed("unstable portal sill");
      if (air(block)) continue;
      if (!terrain.test(block?.name) || !visible(bot,block)) return failed("obstructed portal sill");
      const r=await mine(bot,data,block);
      if (!r.ok || !air(bot.blockAt(p))) return failed("sill excavation unconfirmed");
    }
    frame.prepared=true;
  }
  const plan=framePlan();
  for (const step of plan) {
    const {x,y,item,face,front}=step;
    const p=at(frame,x,y,front);
    const name=bot.blockAt(p)?.name;
    if (name===item || (item==="support" && scaffold.includes(name))) continue;
    if (!air(bot.blockAt(p))) return failed("obstructed frame at "+p);
    const material=item==="support" ? scaffold.find(i=>n(bot,i)>0) : item;
    if (!material) return failed("missing support");
    if (material==="obsidian"&&!n(bot,material)) return failed("incomplete frame: need obsidian");
    const pos=step.high ? high : stand;
    if (!await approach(pos)) return failed("portal stair unavailable");
    const dir=face==="top" ? up : face==="front" ? new Vec3(-dz,0,dx) : new Vec3(dx,0,dz);
    const ref=bot.blockAt(p.minus(dir));
    const valid=()=>safe() && bot.entity.position.floored().equals(pos) &&
      air(bot.blockAt(p)) && faceHit(bot,ref,dir);
    if (!valid()) return failed("portal face obstructed at "+p);
    await bot.equip(bot.inventory.items().find(i=>i.name===material),"hand");
    if (!valid() || bot.heldItem?.name!==material) return failed("portal placement interrupted");
    await bot.placeBlock(ref,dir);
    if (!safe() || bot.blockAt(p)?.name!==material) return failed("portal block unconfirmed at "+p);
  }
  if (!await approach(stand)) return failed("cannot safely descend portal stairs");
  const lighter=bot.inventory.items().find(i=>igniters.includes(i.name));
  if (!lighter) return ignition(bot,data,state);
  await bot.equip(lighter,"hand");
  const base=bot.blockAt(at(frame,1,0));
  if (!safe() || bot.heldItem?.name!==lighter.name || !faceHit(bot,base,up) ||
      plan.some(s=>s.item==="obsidian" && bot.blockAt(at(frame,s.x,s.y))?.name!=="obsidian") ||
      [1,2].some(x=>[1,2,3].some(y=>!air(bot.blockAt(at(frame,x,y))))))
    return failed("ignition preconditions changed");
  await bot.activateBlock(base,up,new Vec3(0.5,1,0.5));
  const p=at(frame,1,1);
  for (let t=0;t<12 && safe();t++) {
    if (portalPad(bot,p)) {
      state.portal=p;
      return {ok:true,message:"active portal",milestone:"PORTAL"};
    }
    await sleep(100);
  }
  return failed("ignition unconfirmed");
}

export async function phasePortal(bot,data,state) {
  if (!ready(bot,state) || dimension(bot)!=="overworld") return failed("not in safe overworld");
  const portal=portalBlock(bot,data);
  if (portal) state.portal=portal.position;
  if (state.portal) {
    if (state.portal.distanceTo(bot.entity.position)>5) return walk(bot,data,state.portal,10000,2);
    if (portalPad(bot,state.portal)) return transit(bot,data,state.portal,"the_nether",state);
    state.portal=null;
  }
  if (state.frame) return construct(bot,data,state);
  const water=await waterTrip(bot,data,state);
  if (water) return water;
  if (!hasAny(bot,igniters)) return ignition(bot,data,state);
  if (n(bot,"obsidian")<10) return obsidian(bot,data,state);
  if (n(bot,i=>scaffold.includes(i.name))<3) return tunnel(bot,data,state,-53);
  state.frame=findSite(bot);
  if (!state.frame) return explore(bot,data,state,"flat portal site");
  return construct(bot,data,state);
}
