/** Single-run retreat to known ground; no guessed surface height or hidden ore. */
import { markTurn } from "./hardcore-stall.js";
import { fit, go, explore, eyes, center, available, countItem as n } from "./hardcore-primitives.js";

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

export async function resupply(bot,data,state,need,detour=null) {
  // A food/wood retreat takes priority over an optional water round trip.
  if(!detour) delete state.waterTrip;
  const m=bot.pathfinder.movements;
  const walking={canDig:false,allowSprinting:false,allow1by1towers:false,scafoldingBlocks:[]};
  const saved=m && Object.fromEntries(Object.keys(walking).map(k=>[k,m[k]]));
  if (m) Object.assign(m,walking);
  try {
    const path=detour || state.mineTrail;
    const here=bot.entity.position.floored();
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
      if (here.distanceTo(path[i])<=12 && fit(bot,path[i])) options.push(i);
    }
    if (!options.length) {
      markTurn(bot,"move"); markTurn(bot,"blocked");
      return {ok:false,message:"blocked mine return for "+need};
    }
    const i=options[(state.retries||0)%options.length];
    const goal=path[i], before=path.length;
    const r=await go(bot,data,goal,0.5,7000);
    const reachedGoal=r.ok && goal.equals(bot.entity.position.floored());
    if(reachedGoal) path.length=i;
    const trailStep=reachedGoal ? {from:here,to:goal,before,left:path.length} : null;
    return {...r,trailStep,message:"mine return for "+need+": "+r.message};
  } finally {
    if (m) Object.assign(m,saved);
  }
}
