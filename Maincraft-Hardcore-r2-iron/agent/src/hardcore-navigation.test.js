// Offline only. Real 1.21.1 shapes, movement rules and Mineflayer A*.
// The fixture advances to each planned node; it is not a physics/server run.
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import minecraftData from "minecraft-data";
import makeBlock from "prismarine-block";
import { Vec3 } from "vec3";
import Pathfinder from "mineflayer-pathfinder";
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
    m.scafoldingBlocks,m.blocksToAvoid,m.exclusionAreasStep,m.maxDropDown];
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
