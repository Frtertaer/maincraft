// Offline only. Real 1.21.1 shapes, movement rules and Mineflayer A*.
// The fixture advances to each planned node; it is not a physics/server run.
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import minecraftData from "minecraft-data";
import makeBlock from "prismarine-block";
import { Vec3 } from "vec3";
import Pathfinder from "mineflayer-pathfinder";
import goto from "mineflayer-pathfinder/lib/goto.js";
import AStar from "mineflayer-pathfinder/lib/astar.js";
import Move from "mineflayer-pathfinder/lib/move.js";
import { explore, fit } from "./hardcore-primitives.js";

const data=minecraftData("1.21.1"), Block=makeBlock(data);
const pos=(x,z=0,y=15)=>new Vec3(x,y,z);
const here=b=>b.entity.position.floored();
function client(cells) {
  const b=new EventEmitter(), terrain=new Map(), legs=[];
  const set=(p,name)=>terrain.set(p.toString(),name);
  for(const p of cells) {
    set(p.offset(0,-1,0),"stone");
    for(const dy of [0,1,2]) set(p.offset(0,dy,0),"air");
  }
  Object.assign(b,{
    game:{dimension:"overworld",minY:-64}, registry:data, entities:{},
    entity:{position:pos(0).offset(.5,0,.5),yaw:0,onGround:true,effects:{}},
    inventory:{items:()=>[{name:"dirt",type:data.itemsByName.dirt.id,count:12}],slots:[]},
    blockAt(point) {
      const p=point.floored(), k=p.toString();
      const name=terrain.has(k)?terrain.get(k):"bedrock";
      if(name===null) return null;
      const block=Block.fromStateId(data.blocksByName[name].defaultState,0);
      block.position=p;
      return block;
    }
  });
  const m=new Pathfinder.Movements(b);
  const original=()=>[m.canDig,m.allowSprinting,m.allowParkour,m.allow1by1towers,
    m.scafoldingBlocks,m.blocksToAvoid,m.exclusionAreasStep,m.maxDropDown,
    m.canOpenDoors,m.getNeighbors,Object.hasOwn(m,"getNeighbors")];
  const saved=original();
  const plan=goal=>{
    const p=here(b);
    return new AStar(new Move(p.x,p.y,p.z,m.countScaffoldingItems(),0),m,goal,500,500,24).compute();
  };
  b.pathfinder={movements:m,bestHarvestTool:()=>null,setGoal(goal){
    if(!goal) return;
    const target=pos(goal.x,goal.z,goal.y);
    const result=plan(goal);
    legs.push({target,status:result.status,path:result.path,dig:m.canDig,sprint:m.allowSprinting,
      blocks:m.countScaffoldingItems(),parkour:m.allowParkour});
    queueMicrotask(()=>{
      if(result.status!=="success") return b.emit("path_update",result);
      if(!b.noMotion) for(const q of result.path){
        b.entity.position=q.offset(.5,0,.5);
        b.emit("physicsTick");
      }
      b.emit("goal_reached",goal);
    });
  }};
  const state={heading:0};
  const scout=()=>explore(b,data,state,"search for visible trees");
  const restored=()=>{
    assert.deepEqual(original(),saved);
    assert.equal(b.listenerCount("physicsTick"),0);
    assert.equal(b.listenerCount("goal_reached"),0);
    assert.equal(b.listenerCount("path_update"),0);
  };
  return {b,m,set,legs,scout,restored,plan,state};
}

test("a geometrically valid but disconnected 15-block waypoint loses to a connected bend",async()=>{
  const {b,m,legs,scout,restored,plan}=client([pos(0),pos(1),pos(1,1),pos(1,2),pos(1,3),pos(1,4),pos(15)]);
  // The retired selector takes the first endpoint passing fit, here +15 X.
  assert.ok(fit(b,pos(15)));
  m.canDig=false;
  assert.equal(plan(new Pathfinder.goals.GoalNear(15,15,0,1)).status,"noPath");
  m.canDig=true;
  const r=await scout();
  assert.ok(r.ok,r.message);
  assert.deepEqual(here(b),pos(1,4));
  assert.equal(legs.length,1);
  assert.equal(legs[0].status,"success");
  assert.ok(!legs[0].dig && !legs[0].sprint && !legs[0].parkour && !legs[0].blocks);
  assert.ok(legs[0].path.every(n=>!n.toBreak.length&&!n.toPlace.length&&!n.parkour));
  restored();
});

test("run 06 loop pattern: cross familiar cells only to reach a fresh branch, then stop",async()=>{
  // The recorded repeated goals at Y=15 motivate a synthetic blind alley;
  // the original trial did not log its collision map.
  const {b,legs,scout,restored}=client([
    ...Array.from({length:7},(_,i)=>pos(i)),pos(1,1),pos(1,2)
  ]);
  assert.equal((await scout()).ok,true);
  assert.deepEqual(here(b),pos(6));
  assert.equal((await scout()).ok,true);
  assert.deepEqual(here(b),pos(1,2));
  assert.ok(legs[1].path.some(q=>q.x===3 && q.z===0));
  for(let n=0;n<6;n++) assert.equal((await scout()).ok,false);
  assert.equal(legs.length,2);
  restored();
});

test("an unknown cell, gap, partial support or hazard cannot become a bridge",async()=>{
  for(const [dy,name] of [[-1,null],[0,null],[1,null],[-1,"air"],[-1,"oak_fence"],
    [-1,"magma_block"],[0,"fire"],[0,"water"],[0,"powder_snow"],[0,"sweet_berry_bush"]]) {
    const {set,legs,scout,restored}=client(Array.from({length:7},(_,i)=>pos(i)));
    set(pos(1,0,15+dy),name);
    if(name==="air") set(pos(1,0,13),"air"); // a real gap, not a shallow step
    assert.equal((await scout()).ok,false,String(name));
    assert.equal(legs.length,0,String(name));
    restored();
  }
});

test("a false path completion does not earn discovery or repeat the failed endpoint",async()=>{
  const {b,legs,scout,restored}=client(Array.from({length:7},(_,i)=>pos(i)));
  b.noMotion=true;
  assert.equal((await scout()).ok,false);
  assert.deepEqual(here(b),pos(0));
  restored();
  b.noMotion=false;
  const step=await scout();
  assert.ok(step.ok,step.message);
  assert.notDeepEqual(legs[1].target,legs[0].target);
  assert.notDeepEqual(here(b),pos(0));
  restored();
});

test("only loaded steps with headroom connect levels, and visits do not cross dimensions",async()=>{
  const {b,set,legs,scout,restored}=client([pos(0),pos(1,0,16),pos(2,0,16),pos(3,0,16)]);
  set(pos(0,0,17),"stone");
  assert.equal((await scout()).ok,false);
  assert.equal(legs.length,0);
  set(pos(0,0,17),"air");
  assert.ok((await scout()).ok);
  assert.deepEqual(here(b),pos(3,0,16));
  assert.equal((await scout()).ok,false);
  b.game.dimension="the_nether";
  assert.ok((await scout()).ok);
  assert.deepEqual(here(b),pos(0));
  restored();
});

// Additional offline case. The cross-dimensional event and movement are
// simulated; real scout, guard, registry, WorldSync visibility and A*.
import WorldSync from "prismarine-world/src/worldsync.js";
import {HardcoreSurvival} from "./hardcore-survival.js";
import {progressionStep,detectPhase} from "./progression.js";

function arrival(axis=0,dy=-1){
  const front=(x,z=0,h=0)=>[pos(x,z,15+h),pos(-z,x,15+h),pos(-x,-z,15+h),pos(z,-x,15+h)][axis];
  const start=front(0), far=front(2,2,dy);
  const c=client([start,front(0,1),front(1,0,dy),front(2,0,dy),front(2,1,dy),far]);
  const {b,state,set}=c;
  const cells=[];
  for(const z of [0,1]) {
    set(front(0,z,-1),"obsidian");
    for(const y of [0,1,2]) {
      const p=front(0,z,y);
      set(p,"nether_portal");
      cells.push(p);
    }
    set(front(0,z,3),"obsidian");
  }
  for(const z of [-1,2]) for(const y of [0,1,2]) set(front(0,z,y),"obsidian");
  Object.assign(b,{version:"1.21.1",isAlive:true,health:20,food:20,oxygenLevel:20,world:new WorldSync(),
    findBlocks:({matching})=>matching.includes(data.blocksByName.nether_portal.id)?cells:[],
    clearControlStates(){}});
  b.world.getBlock=b.blockAt;
  b.pathfinder.goto=g=>goto(b,g);
  b.entity.eyeHeight=1.62;
  b.game.dimension="the_nether";
  state.proof={deaths:0};
  state.portal=start;
  state.heading=axis*Math.PI/2;
  const logs=[];
  const guard=state.guard=new HardcoreSurvival({bot:b,state,log:s=>logs.push(s),memoryPath:null});
  guard.start();
  async function step(){
    if(await guard.beforeStep(detectPhase(b,state))) return {ok:false,message:"guard preempted"};
    const r=await progressionStep(b,data,state);
    guard.afterStep(detectPhase(b,state),r);
    return r;
  }
  async function enter(){
    b.game.dimension="overworld";
    b.on("newListener",function trigger(name){
      if(name!=="game") return;
      b.off("newListener",trigger);
      queueMicrotask(()=>{b.game.dimension="the_nether";b.emit("game");});
    });
    const transition=await step();
    assert.equal(transition.milestone,"NETHER",transition.message);
    assert.equal(detectPhase(b,state),"blaze");
    assert.ok(here(b).equals(start));
  }
  return {...c,front,start,far,guard,step,enter,logs};
}

test("Nether pad: active origin can be left on the first scout, without enabling excavation",async()=>{
  for(const axis of [0,1,2,3]) for(const dy of [-1,0]){
    const {b,legs,m,start,far,state,guard,step,enter,logs,restored,plan}=arrival(axis,dy);
    try {
      if(!axis && dy===-1) await enter();
      const saved=[m.canDig,m.scafoldingBlocks];
      m.canDig=false;m.scafoldingBlocks=[];
      const available=plan(new Pathfinder.goals.GoalNear(far.x,far.y,far.z,0.5));
      [m.canDig,m.scafoldingBlocks]=saved;
      assert.equal(available.status,"success");
      assert.ok(available.path.every(q=>!q.toBreak.length&&!q.toPlace.length&&!q.parkour));
      const r=await step();
      assert.ok(r.ok,r.message);
      assert.equal(r.phase,"blaze");assert.equal(r.milestone,undefined);
      assert.ok(here(b).equals(far));assert.ok(state.netherGate.equals(start));
      assert.ok(state.netherTrail[0].equals(start));
      assert.equal(legs.length,1);const [leg]=legs;
      assert.ok(!leg.dig&&!leg.blocks&&!leg.sprint&&!leg.parkour);
      assert.ok(leg.path.every(q=>!q.toBreak.length&&!q.toPlace.length&&!q.parkour&&
        b.blockAt(q).name==="air"&&b.blockAt(q.offset(0,1,0)).name==="air"));
      assert.deepEqual(logs,[]);assert.equal(guard.stats().recoveries,0);
    } finally {guard.stop();restored();}
  }
});

test("Nether pad: missing or unsafe support, blocked headroom or incomplete pad keeps the scout still",async()=>{
  for(const [x,z,h,block] of [[0,0,-1,null],[0,0,-1,"magma_block"],[0,0,-1,"dirt"],
      [0,1,2,"air"],[0,1,-1,"air"],[0,0,1,"lava"],
      [1,0,-2,null],[1,0,-2,"lava"],[1,0,-2,"magma_block"],[1,0,-2,"oak_fence"],
      [1,0,-1,"fire"],[1,0,0,null],[1,0,1,"bedrock"]]) {
    const {b,set,front,legs,start,guard,step,restored}=arrival();
    try {
      set(front(x,z,h),block);
      const r=await step();
      assert.equal(r.ok,false,[x,z,h,block,r.message].join(":"));
      assert.equal(r.milestone,undefined);assert.equal(legs.length,0);
      assert.ok(here(b).equals(start));
    } finally {guard.stop();restored();}
  }
});

test("Nether pad: an adjacent second gateway cannot become a goal or a shortcut",async()=>{
  for(const beyond of [false,true]) {
    const {b,set,front,legs,start,guard,step,restored}=arrival();
    try {
      for(const z of [-1,0]) {
        set(front(1,z,-2),"obsidian");
        for(const y of [-1,0,1]) set(front(1,z,y),"nether_portal");
        set(front(1,z,2),"obsidian");
      }
      if(!beyond) set(front(2,0,-1),"bedrock");
      for(let i=0;i<5;i++){
        const r=await step();
        assert.equal(r.ok,false,r.message);
        assert.equal(r.milestone,undefined);
      }
      assert.equal(legs.length,0);assert.ok(here(b).equals(start));
    } finally {guard.stop();restored();}
  }
});

test("Nether pad: a path completion without physical movement does not confirm departure",async()=>{
  const {b,start,legs,guard,step,restored}=arrival();
  try {
    b.noMotion=true;
    const r=await step();
    assert.equal(r.ok,false);assert.equal(r.milestone,undefined);
    assert.ok(here(b).equals(start));assert.equal(legs.length,1);
    b.noMotion=false;
    const next=await step();
    assert.ok(next.ok,next.message);assert.equal(next.milestone,undefined);
    assert.equal(legs.length,2);assert.ok(!legs[0].target.equals(legs[1].target));
    assert.ok(!here(b).equals(start));
  } finally {guard.stop();restored();}
});

test("Nether pad: no general portal permission, no emergency, wrong dimension or dead run bypass",async()=>{
  for(const mode of ["normalScout","overworld","end","invalid","dead","lava","airborne","emergency"]) {
    const {b,legs,guard,state,restored}=arrival();
    try {
      if(mode==="overworld") b.game.dimension="overworld";
      if(mode==="end") b.game.dimension="the_end";
      if(mode==="invalid") state.proof.invalid="interrupted";
      if(mode==="dead") state.proof.deaths=1;
      if(mode==="lava") b.entity.isInLava=true;
      if(mode==="airborne") b.entity.onGround=false;
      if(mode==="emergency") guard.emergency="lava";
      const r=await explore(b,data,state,"search fortress",{leaveNetherPad:mode!=="normalScout"});
      assert.equal(r.ok,false,mode);assert.equal(legs.length,0);
    } finally {guard.stop();restored();}
  }
});

test("Nether pad: check landing again after the route, not just at plan time",async()=>{
  for(const mode of ["unloaded","newDimension","emergency","lava","death"]) {
    const {b,set,legs,far,guard,step,state,restored}=arrival();
    try {
      b.once("goal_reached",()=>{
        if(mode==="unloaded") set(far.offset(0,-1,0),null);
        if(mode==="newDimension") b.game.dimension="overworld";
        if(mode==="emergency") guard.emergency="lava";
        if(mode==="lava") b.entity.isInLava=true;
        if(mode==="death") state.proof.deaths=1;
      });
      const r=await step();
      assert.equal(legs.length,1,mode);assert.equal(r.ok,false,mode);
      assert.equal(r.milestone,undefined);
    } finally {guard.stop();restored();}
  }
});

function guarded(axis=0,{portalAt,kind="nether_portal",dy=0}={}) {
  const c=arrival(axis,dy);
  const {b,front,set}=c;
  for(const x of [1,2,3]){
    set(front(x,0,dy-1),"stone");
    for(const y of [0,1,2])set(front(x,0,dy+y),"air");
  }
  if(portalAt) {
    for(const z of [-1,0]) {
      for(const y of [0,1,2]) set(front(portalAt,z,dy+y),kind);
      for(const y of [-1,3]) set(front(portalAt,z,dy+y),"obsidian");
    }
    for(const z of [-2,1]) for(const y of [0,1,2]) set(front(portalAt,z,dy+y),"obsidian");
  }
  return c;
}
function perturb(c,mode) {
  const {b,front,set,start}=c;
  if(mode==="incomplete") set(front(0,1,2),"air");
  if(mode==="airborne") b.entity.onGround=false;
  if(mode==="water") b.entity.isInWater=true;
  if(mode==="lava") b.entity.isInLava=true;
  if(mode==="feetMissing") set(front(0,0,-1),null);
  if(["oak_fence","stone_stairs","magma_block","unknown"].includes(mode))
    set(front(1,0,-1),mode==="unknown"?null:mode);
}
function rejectLate(c,lag=4) {
  const {b,start}=c;
  b.once("goal_reached",()=>{
    const later=n=>{
      if(n) return queueMicrotask(()=>later(n-1));
      b.entity.position=start.offset(.5,0,.5);
      b.emit("forcedMove");
    };
    later(lag);
  });
}
function corridor(axis=0,{portalAt,kind,brick,spawner}={}) {
  const c=guarded(axis,{portalAt,kind});
  const {b,front,set}=c;
  for(let x=4;x<=10;x++) {
    set(front(x,0,-1),"stone");
    for(const dy of [0,1,2])set(front(x,0,dy),"air");
  }
  if(brick||spawner) {
    const name=spawner?"spawner":"nether_bricks";
    const find=b.findBlocks;
    set(front(9,0,1),name);
    b.findBlocks=args=>args.matching.includes(data.blocksByName[name].id)?[front(9,0,1)]:find(args);
  }
  return c;
}
const entersPortal=(c,leg)=>leg.path.some(q=>[0,1].some(h=>
  ["nether_portal","end_portal"].includes(c.b.blockAt(q.offset(0,h,0))?.name)));
const cleanRoute=(c,l)=>!l.dig && !l.sprint && !l.blocks && !l.parkour &&
  !entersPortal(c,l) && l.path.every(q=>!q.toBreak.length && !q.toPlace.length && !q.parkour);

test("Nether guard: the fourth decision cannot sidestep through a second gate",async()=>{
  for(const axis of [0,1,2,3]) {
    const c=guarded(axis,{portalAt:1});
    const {b,legs,guard,step,enter,restored,start,logs}=c;
    try {
      await enter();
      for(let i=0;i<4;i++)assert.equal((await step()).ok,false);
      assert.equal(guard.stats().recoveries,1);
      assert.ok(logs.some(m=>m.includes("sidestep reached=false")));
      assert.ok(here(b).equals(start));
      assert.ok(legs.length && legs.every(l=>l.status!=="success" && cleanRoute(c,l)));
    } finally {guard.stop();restored();}
  }
});

test("Nether guard: neither dry approach nor GoalNear tolerance permits a portal",async()=>{
  for(const mode of ["dry","boundary","target"]) {
    const c=corridor(0,{portalAt:2});
    const {b,guard,step,front,legs,logs,restored,start}=c;
    try {
      if(mode==="target") {
        assert.equal(await guard.navigate(front(2),1),false);
        assert.equal(legs.length,0);
      } else {
        for(let i=0;i<(mode==="dry"?5:4);i++){
          b.noMotion=mode==="boundary" && i<3;
          assert.equal((await step()).milestone,undefined);
        }
        assert.ok(logs.some(m=>m.includes("sidestep reached=false")));
      }
      assert.ok(here(b).equals(mode==="dry"?front(1):start));
      assert.ok(legs.every(l=>cleanRoute(c,l)));
    } finally {guard.stop();restored();}
  }
});

test("Nether guard: blocked or open approaches to visible bricks and spawners",async()=>{
  for(const marker of ["brick","spawner"]) for(const route of ["blocked","open","around"]) {
    const c=corridor(0,{[marker]:true,portalAt:route==="open"?null:2});
    const {b,guard,step,front,set,legs,restored}=c;
    try {
      if(route==="around") for(const x of [1,2,3])for(const z of [1,2]){
        if(x===2 && z===1)continue; // intact frame
        set(front(x,z,-1),"netherrack");
        for(const y of [0,1,2])set(front(x,z,y),"air");
      }
      const r=await step();
      assert.equal(r.ok,route!=="blocked",marker+":"+route);
      assert.equal(r.milestone,marker==="brick" && route!=="blocked"?"FORTRESS":undefined);
      assert.equal(legs.length,1);assert.ok(cleanRoute(c,legs[0]));
      if(route==="around") assert.ok(legs[0].path.some(p=>p.equals(front(2,2))));
      if(r.ok)assert.ok(here(b).distanceTo(front(9,0,1))<=(marker==="brick"?3:5));
    } finally {guard.stop();restored();}
  }
});

test("Nether guard: the third decision cannot bypass invalid footing via tunnel",async()=>{
  for(const mode of ["incomplete","airborne","water","lava","feetMissing","oak_fence",
      "stone_stairs","unknown","magma_block"]) {
    const c=arrival(0,0);
    const {b,guard,step,start,legs,restored}=c;
    try {
      perturb(c,mode);
      for(let i=0;i<3;i++)assert.equal((await step()).ok,false,mode);
      assert.ok(here(b).equals(start));
      assert.ok(legs.every(l=>l.status!=="success" && cleanRoute(c,l)));
    } finally {guard.stop();restored();}
  }
});

test("Nether guard: real goto requires a dry arrival, no digging or building",async()=>{
  for(const mode of ["ok","still","corrected","support","dimension","door","solid"]) {
    const c=guarded();
    const {b,set,front,guard,legs,restored,logs}=c;
    try {
      if(mode==="still")b.noMotion=true;
      if(mode==="corrected")rejectLate(c);
      if(mode==="support")b.once("goal_reached",()=>set(here(b).offset(0,-1,0),"lava"));
      if(mode==="dimension")b.once("goal_reached",()=>{b.game.dimension="overworld";});
      if(mode==="door"||mode==="solid")set(front(1),mode==="door"?"oak_door":"cobblestone");
      assert.ok(await guard.recover("blaze"));
      assert.ok(logs.some(m=>m.includes("sidestep reached="+(mode==="ok"))),mode+":"+logs);
      assert.equal(guard.stats().improvements,0);
      assert.ok(legs.length && legs.every(l=>cleanRoute(c,l)));
      if(mode==="ok")assert.ok(here(b).equals(front(2)));
    } finally {guard.stop();restored();}
  }
});

test("Nether guard: reject corrections between go and the final check",async()=>{
  for(const [kind,lag] of [["scout",4],["scout",5],["scout",6],["brick",4],["brick",5]]) {
    const c=kind==="scout"?arrival():corridor(0,{brick:true});
    try {
      rejectLate(c,lag);
      const r=await c.step();
      assert.equal(r.ok,false);assert.equal(r.milestone,undefined);
      assert.ok(here(c.b).equals(c.start));
    } finally {c.guard.stop();c.restored();}
  }
});

test("Nether guard: no diagonal clips at the inside corner of the first bend",async()=>{
  for(const dy of [-1,0])for(const name of ["fire","cobweb","lava","soul_fire"]) {
    const c=arrival(0,dy);
    const {b,front,set,legs,step,guard,start,far,restored}=c;
    try {
      set(front(1,1,dy-1),"netherrack");
      set(front(1,1,dy),name);
      for(const h of [1,2]) set(front(1,1,dy+h),"air");
      assert.ok((await step()).ok);
      assert.ok(here(b).equals(far));
      let p=start;
      for(const q of legs[0].path) {
        assert.equal(Math.abs(p.x-q.x)+Math.abs(p.z-q.z),1);
        assert.notEqual(b.blockAt(q)?.name,name);
        p=q;
      }
    } finally {guard.stop();restored();}
  }
});

test("Nether guard: after scouting, an intentional return can still enter the gate",async()=>{
  const {b,step,guard,legs,start,restored}=guarded();
  try {
    assert.ok((await step()).ok);assert.ok(!here(b).equals(start));
    b.inventory.items=()=>[{name:"blaze_rod",count:8,type:data.itemsByName.blaze_rod.id}];
    b.once("goal_reached",()=>{
      if(here(b).equals(start)){b.game.dimension="overworld";b.emit("game");}
    });
    const r=await step();
    assert.equal(r.phase,"nether");assert.equal(r.milestone,"RETURN_OVERWORLD");
    assert.equal(b.game.dimension,"overworld");
    assert.equal(legs.at(-1).status,"success");assert.ok(here(b).equals(start));
  } finally {guard.stop();restored();}
});

import {noteMineStep} from "./hardcore-resupply.js";
import {observeTurns} from "./hardcore-stall.js";

// A walked U interrupted in two places, with a much shorter newly open
// passage back to its entrance. Actual A*, movement simulated as above.
function foodLoop(t,obstacle="stone") {
  const trail=[...[0,1,2,3,4,5,6,7].map(x=>pos(x,-2)),pos(7,-1),pos(7),
    ...[7,6,5,4,3,2].map(x=>pos(x,1)),pos(2),pos(1)];
  const link=pos(0,-1), entry=trail[0];
  const c=client([pos(0),link,...trail]), {b,state,set}=c;
  Object.assign(b,{version:"1.21.1",isAlive:true,health:20,food:16,oxygenLevel:20,world:new WorldSync(),
    findBlocks:()=>[],clearControlStates(){},dig:async()=>assert.fail("no digging")});
  b.inventory.items=()=>[{name:"iron_pickaxe",type:data.itemsByName.iron_pickaxe.id,count:1}];
  b.world.getBlock=b.blockAt;
  b.entity.eyeHeight=1.62;
  b.pathfinder.goto=g=>goto(b,g);
  state.proof={deaths:0};
  for(const p of trail) {
    b.entity.position=p.offset(.5,0,.5);
    noteMineStep(b,state,data);
  }
  b.entity.position=pos(0).offset(.5,0,.5);
  for(const p of [trail[1],trail.at(-1)]) for(const y of [0,1]) set(p.offset(0,y,0),"gravel");
  set(link.offset(0,-1,0),obstacle);
  let now=100000;
  const logs=[],guard=state.guard=new HardcoreSurvival({bot:b,state,log:s=>logs.push(s),memoryPath:null,now:()=>now});
  guard.start();
  t.after(()=>{guard.stop();c.restored();});
  const turns=observeTurns(b,guard);
  async function step() {
    turns.begin();
    const before=detectPhase(b,state);
    assert.equal(before,"diamond");
    assert.equal(await guard.beforeStep(before),false);
    const r=await progressionStep(b,data,state);
    guard.afterStep(detectPhase(b,state),r);
    turns.complete(false);now+=350;
    assert.equal(guard.status().needsFood,true);
    assert.equal(guard.status().foodPoints,0);
    assert.equal(guard.data.successfulForages,0);
    assert.deepEqual(logs,[]);
    return r;
  }
  return {...c,entry,link,trail,turns,guard,step};
}

test("food loop: a nearby older stand is usable after observed route failures, not food",async t=>{
  const {step,trail,state,turns,b,entry,legs}=foodLoop(t);
  let result;
  for(let n=0;n<32;n++) {
    result=await step();
    if(result.ok) break;
    assert.deepEqual(state.mineTrail,trail);
  }
  console.log("offline food return",JSON.stringify({legs:legs.length,targets:new Set(legs.map(l=>l.target.toString())).size,
    statuses:[...new Set(legs.map(l=>l.status))],summary:turns.summary()}));
  assert.ok(result.ok,result.message);
  assert.ok(legs.length<=4 && legs[0].status==="noPath");
  assert.ok(legs.at(-1).target.equals(entry) && here(b).equals(entry));
  assert.ok(legs.every(l=>!l.dig && !l.sprint && !l.blocks && !l.parkour &&
    l.path.every(p=>!p.toBreak.length && !p.toPlace.length)));
  assert.equal(result.trailStep.before,trail.length);
  assert.equal(result.trailStep.left,0);
  assert.equal(state.mineTrail.length,0);
  assert.equal(result.milestone,undefined);
});

test("food loop: no dry route stays blocked, even across a full diagnostics window",async t=>{
  const {step,trail,state,turns,b,legs}=foodLoop(t,"magma_block");
  for(let n=0;n<32;n++) {
    const result=await step();
    assert.equal(result.ok,false);
    assert.equal(result.trailStep,undefined);
    assert.deepEqual(state.mineTrail,trail);
  }
  assert.ok(here(b).equals(pos(0)));
  assert.ok(legs.every(l=>!l.dig && !l.sprint && !l.blocks && !l.parkour));
  assert.deepEqual(turns.summary(),{ore:"unsearched",smelt:"not_tried",nav:"blocked",
    guard:"none",food:"needed",action:"food",repeat:"16_plus"});
});

test("food loop: exclude stale earlier stands on a client-world replacement",async t=>{
  const {step,state,legs,b,trail}=foodLoop(t);
  assert.equal((await step()).ok,false);
  const old=state.mineTrail;
  b.world=new WorldSync(); b.world.getBlock=b.blockAt;
  const r=await step();
  assert.equal(r.ok,false);
  assert.equal(r.trailStep,undefined);
  assert.equal(legs.length,1);
  assert.equal(state.mineTrail,undefined);
  assert.deepEqual(old,trail);
  noteMineStep(b,state,data);
  assert.deepEqual(state.mineTrail,[pos(0)]);
});

test("food loop: do not replace a previously owned path",async t=>{
  const {step,state,legs,b,trail,m}=foodLoop(t);
  const old=m.exclusionAreasStep;
  assert.equal((await step()).ok,false);
  const owner=b.pathfinder.goal={foreign:true};
  let changed=0;b.on("goal_updated",()=>changed++);
  const x=await step();
  assert.equal(x.ok,false);
  assert.equal(x.trailStep,undefined);
  assert.equal(legs.length,1);
  assert.equal(b.pathfinder.goal,owner);
  assert.equal(changed,0);
  assert.equal(m.exclusionAreasStep,old);
  assert.deepEqual(state.mineTrail,trail);
  b.pathfinder.goal=null;
});

function wetRoots(c) {
  const pos=c.link.offset(0,-1,0), at=c.b.blockAt;
  const wet=Block.fromProperties(data.blocksByName.mangrove_roots.id,{waterlogged:true},0);
  wet.position=pos;
  assert.equal(wet.isWaterlogged,true);
  assert.deepEqual(wet.shapes,[[0,0,0,1,1,1]]);
  c.b.blockAt=p=>p.floored().equals(pos)?wet:at(p);
  return wet;
}
for(const mode of ["wet","gap","partial","unloaded","dynamic","airborne"]) {
  test("food loop: no shortcut on "+mode+" support",async t=>{
    const c=foodLoop(t), {b,state,legs,trail,step,set,link,entry}=c;
    assert.equal((await step()).ok,false);
    if(mode==="dynamic") {
      let cancelled=false;
      b.pathfinder.setGoal=g=>{
        b.pathfinder.goal=g;
        if(!g){cancelled=true;return;}
        assert.ok(entry.equals(pos(g.x,g.z,g.y)));
        const result=c.plan(g);
        assert.equal(result.status,"success");
        queueMicrotask(()=>{
          b.emit("path_update",result);
          const old=b.blockAt(link.offset(0,-1,0));
          b.emit("blockUpdate",old,wetRoots(c));
          b.emit("goal_reached",g);
        });
      };
      t.after(()=>assert.equal(cancelled,true));
    } else if(mode==="wet") wetRoots(c);
    else if(mode==="airborne") b.entity.onGround=false;
    else set(link.offset(0,-1,0),mode==="partial"?"oak_slab":mode==="gap"?"air":null);
    const x=await step();
    assert.equal(x.ok,false);
    assert.equal(x.trailStep,undefined);
    assert.deepEqual(state.mineTrail,trail);
    assert.ok(legs.every(l=>!l.target.equals(entry)));
    assert.ok(here(b).equals(pos(0)));
  });
}

test("food loop: first route timeout with no noPath is not a shortcut trigger",async t=>{
  const c=foodLoop(t), {b,legs,step,state,trail,entry}=c;
  const go=b.pathfinder.setGoal;
  b.pathfinder.setGoal=g=>{if(g)queueMicrotask(()=>b.emit("path_update",{status:"timeout",path:[]}));};
  assert.equal((await step()).ok,false);
  b.pathfinder.setGoal=go;
  assert.equal((await step()).ok,false);
  assert.equal(legs.length,1);
  assert.ok(!legs[0].target.equals(entry));
  assert.deepEqual(state.mineTrail,trail);
});

for(const veto of ["static","dynamic"]) test("food loop: "+veto+" shortcut denial must not skip the last ordinary target",async t=>{
  const c=foodLoop(t),{b,step,link,entry,trail,set,m,legs,state}=c;
  for(const dy of [0,1]) {
    set(pos(1).offset(0,dy,0),"air");
    for(const z of [0,1]) set(pos(2,z).offset(0,dy,0),"gravel");
  }
  const ordinary=trail.slice(-16).filter(p=>fit(b,p)), attempts=[];
  assert.equal(ordinary.length,14);
  if(veto==="static") m.exclusionAreasStep.push(bl=>bl.position.equals(link)?101:0);
  const move=b.pathfinder.setGoal;
  b.pathfinder.setGoal=g=>{
    b.pathfinder.goal=g;
    if(!g) return;
    const goal=pos(g.x,g.z,g.y);
    attempts.push(goal);
    if(veto==="static" || !goal.equals(entry)) {
      move(g);
      // The fixture's normal A* movement emits goal_reached; a real
      // pathfinder clears its goal after that synchronous event.
      queueMicrotask(()=>{if(b.pathfinder.goal===g) b.pathfinder.goal=null;});
      return;
    }
    const plan=c.plan(g);
    assert.equal(plan.status,"success");
    queueMicrotask(()=>{
      b.emit("path_update",plan);
      const old=b.blockAt(link);
      set(link,"water");
      b.emit("blockUpdate",old,b.blockAt(link));
    });
  };
  let r;
  for(let n=0;n<32;n++) {
    r=await step();
    set(link,"air");
    if(r.ok) break;
    assert.deepEqual(state.mineTrail,trail);
    assert.ok(here(b).equals(pos(0)));
  }
  assert.ok(r.ok,r.message);
  assert.deepEqual(attempts,[ordinary[0],entry,...ordinary.slice(1)]);
  assert.ok(here(b).equals(pos(1)));
  assert.equal(r.trailStep.left,trail.length-1);
  assert.ok(legs.every(l=>!l.dig && !l.sprint && !l.blocks));
});
