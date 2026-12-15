/** Single-run retreat to known ground; no guessed surface height or hidden ore. */
import { markTurn } from "./hardcore-stall.js";
import Pathfinder from "mineflayer-pathfinder";
import { fit, explore, eyes, center, available, countItem as n } from "./hardcore-primitives.js";

// A water waypoint means "I stood here, saw a source and could reach it".
// Use the first liquid or collision on the actual eye ray; neither flowing
// water nor an empty collision box behind a wall counts as a source.
export function reachableWater(bot,p) {
  const from=eyes(bot), delta=center(p).minus(from);
  if(delta.norm()>4 || delta.norm()<0.1) return false;
  const hit=bot.world.raycast(from,delta.unit(),delta.norm()+0.01,(block,ray)=>
    block.name==="water" || block.name==="lava" || !!ray.intersect(block.shapes,block.position));
  return hit?.name==="water" && hit.position.equals(p) && Number(hit.getProperties().level)===0;
}

export function waterInReach(bot,data,state) {
  const id=data?.blocksByName?.water?.id;
  if (!id || !fit(bot,bot.entity.position.floored())) return null;
  const positions=bot.findBlocks({matching:[id],maxDistance:4,count:32});
  return positions.find(p=>available(state,{position:p}) && reachableWater(bot,p)) ?? null;
}

export function noteMineStep(bot,state,data) {
  if (bot.game.dimension!=="overworld") return;
  const path=state.mineTrail ??= [];
  const here=bot.entity.position.floored();
  const loop=path.findIndex(p=>p.equals(here));
  if (loop>=0) path.length=loop;
  // Retain the entrance even on long dry surveys. All entries are feet
  // positions actually occupied by this client, not future dig targets.
  if (path.length>=1024) state.mineTrail=path.filter((_,i)=>i%2===0);
  state.mineTrail.push(here);
  if(!n(bot,"water_bucket") && n(bot,"obsidian")<10 &&
     (!state.waterSource || here.distanceTo(state.waterSource.stand)>4)) {
    const position=waterInReach(bot,data,state);
    if(position) state.waterSource={position,stand:here};
  }
}

const flooded=new Set(["water","lava","bubble_column","kelp","kelp_plant","seagrass","tall_seagrass"]);
function dry(bot,p) {
  return fit(bot,p) && [0,1].every(y=>{
    const b=bot.blockAt(p.offset(0,y,0));
    return b && !b.isWaterlogged && !flooded.has(b.name);
  });
}

// This leg owns exactly one GoalNear. Unlike generic goto, our listeners
// and deadline must not outlive a handoff to an emergency or another skill.
function dryLeg(bot,target) {
  const pf=bot.pathfinder, owner=new Pathfinder.goals.GoalNear(target.x,target.y,target.z,0.5);
  markTurn(bot,"move",target);
  return new Promise(resolve=>{
    let path=[],timer,done=false;
    const stop=()=>{if (pf.goal===owner) pf.setGoal(null);};
    const finish=(error,cancel=false)=>{
      if (done) return;
      done=true;
      clearTimeout(timer);
      for(const [event,listener] of Object.entries(events)) bot.off(event,listener);
      if (error) markTurn(bot,"blocked");
      if (cancel) stop();
      resolve({ok:!error,message:error || "reached "+target});
    };
    const revoke=hit=>{
      if (hit(target) || path.some(hit)) finish("mine route changed",true);
    };
    const events={
      goal_updated:g=>{if (g!==owner) finish("mine route replaced");},
      path_stop:()=>finish("mine route stopped"),
      goal_reached:g=>{
        if (g && g!==owner) return;
        if (pf.goal && pf.goal!==owner) return finish("mine route replaced");
        finish(target.equals(bot.entity.position.floored())?null:"unconfirmed arrival");
      },
      path_update:r=>{
        if (pf.goal && pf.goal!==owner) return finish("mine route replaced");
        path=r?.path??[];
        if (r?.status==="noPath" || r?.status==="timeout" || path.some(p=>!dry(bot,p.floored()))) {
          // pathfinder installs the path *after* emitting path_update.
          queueMicrotask(stop);
          finish("no dry path");
        }
      },
      chunkColumnUnload:c=>revoke(p=>(p.x>>4)===(c.x>>4) && (p.z>>4)===(c.z>>4)),
      blockUpdate:(old,b)=>{
        const q=(b||old)?.position;
        if (q) revoke(p=>Math.floor(p.x)===q.x && Math.floor(p.z)===q.z &&
          Math.abs(Math.floor(p.y)-q.y)<=1 && !dry(bot,p.floored()));
      }
    };
    for(const [event,listener] of Object.entries(events)) bot.on(event,listener);
    timer=setTimeout(()=>finish("mine route timeout",true),7000);
    try {pf.setGoal(owner);} catch {finish("mine route rejected",true);}
  });
}

export async function resupply(bot,data,state,need,detour=null) {
  // A food/wood retreat takes priority over an optional water round trip.
  if(!detour) delete state.waterTrip;
  const m=bot.pathfinder.movements;
  // This is a return on foot, not a swim. Never mutate the guard's shared set.
  const blocksToAvoid=new Set(m?.blocksToAvoid);
  for (const name of flooded) {
    const id=data.blocksByName[name]?.id;
    if (id!=null) blocksToAvoid.add(id);
  }
  const walking={canDig:false,allowSprinting:false,allow1by1towers:false,scafoldingBlocks:[],blocksToAvoid,
    exclusionAreasStep:[...(m?.exclusionAreasStep||[]),b=>b?.isWaterlogged?101:0]};
  const saved=m && Object.fromEntries(Object.keys(walking).map(k=>[k,m[k]]));
  if (m) Object.assign(m,walking);
  try {
    const path=detour || state.mineTrail;
    const here=bot.entity.position.floored();
    const stable=p=>bot.health>0 && bot.entity.onGround!==false && !state.guard?.status?.().emergency && dry(bot,p);
    const blocked=()=>{
      markTurn(bot,"move"); markTurn(bot,"blocked");
      return {ok:false,message:"blocked mine return for "+need};
    };
    if (path?.length && !stable(here)) return blocked();
    const reached=path?.findIndex(p=>p.equals(here)) ?? -1;
    if (reached>=0) path.length=reached;
    if (!path?.length) {
      if(detour) return {ok:true,message:"reached "+need+" waypoint"};
      delete state.mineTrail;
      return explore(bot,data,state,"search for visible "+need);
    }
    // Retry a shorter leg on noPath. Never discard an unconfirmed leg,
    // target a vanished floor, or resume level tree scouting in a tunnel.
    const options=[];
    for (let i=Math.max(0,path.length-16);i<path.length;i++) {
      if (here.distanceTo(path[i])<=12 && dry(bot,path[i])) options.push(i);
    }
    if (!options.length) return blocked();
    const i=options[(state.retries||0)%options.length];
    const goal=path[i], before=path.length;
    const r=await dryLeg(bot,goal);
    const message="mine return for "+need+": "+r.message;
    if (!r.ok) return {ok:false,message};
    if (goal.equals(here) || !goal.equals(bot.entity.position.floored()) || !stable(goal)) return blocked();
    path.length=i;
    return {ok:true,message,trailStep:{from:here,to:goal,before,left:i}};
  } finally {
    if (m) for (const k of Object.keys(walking)) if (m[k]===walking[k]) m[k]=saved[k];
  }
}
