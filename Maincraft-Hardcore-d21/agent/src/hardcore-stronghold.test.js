import test from "node:test";
import { prepareDigFixture } from "./hardcore-dig-fixture.mjs";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import pathfinder from "mineflayer-pathfinder";
import minecraftData from "minecraft-data";
import makeBlock from "prismarine-block";
import WorldSync from "prismarine-world/src/worldsync.js";
import { Vec3 } from "vec3";
import {
  crossing, eyeBearing, recordBearing, observeThrow, insertEye, safeStep, phaseStronghold
} from "./hardcore-stronghold.js";

const data = minecraftData("1.21.1"), Block = makeBlock(data);
const xyz = (x,y,z)=>new Vec3(x,y,z);
const pos = (x,z)=>xyz(x,64,z);
const frameName = "end_portal_frame";
const frame = data.blocksByName[frameName];
const flight = [xyz(1,65,3),xyz(4,67,7),xyz(7,70,11),xyz(6,70,10)];

// Mineflayer events and actions are simulated; block states, collision shapes
// and raycasts use the same 1.21.1 data as the client.
function fixture() {
  const b = new EventEmitter(), terrain = new Map(), state = {};
  prepareDigFixture(b);
  const items = [{name:"ender_eye",count:16},{name:"iron_pickaxe",count:1},{name:"cobblestone",count:48}];
  const calls = {throw:0,click:0,walk:0,controls:[],digs:[]};
  const set = (p,name,stateId)=>terrain.set(p.toString(),{p,name,stateId});
  const blockAt = position=>{
    const p = position.floored();
    const o = terrain.get(p.toString());
    const name = o ? o.name : p.y<=63 ? "stone" : "air";
    if (!name) return null;
    const block = Block.fromStateId(o?.stateId ?? data.blocksByName[name].defaultState,0);
    block.position = p;
    return block;
  };
  Object.assign(b,{
    health:20,food:20,game:{dimension:"overworld",minY:-64},isAlive:true,
    entity:{position:pos(0.5,0.5),eyeHeight:1.62,onGround:true,yaw:0},entities:{},
    world:new WorldSync(),blockAt,inventory:{items:()=>items.filter(i=>i.count)},
    findBlocks({matching,maxDistance,count}) {
      return [...terrain.values()].filter(o=>matching.includes(data.blocksByName[o.name]?.id) &&
        o.p.distanceTo(this.entity.position)<=maxDistance).slice(0,count).map(o=>o.p);
    },
    async equip(item){this.heldItem=item;},
    async look(){},async lookAt(){},
    async activateBlock(f){calls.click++; set(f.position,frameName,frame.minStateId);},
    activateItem(){calls.throw++;},
    async dig(f){calls.digs.push(f.position); set(f.position,"air");},
    tool:{async equipForBlock(){ b.heldItem = {type:data.itemsByName.iron_pickaxe.id}; }},
    setControlState(k,v){calls.controls.push([k,v]);},
    pathfinder:{
      movements:{canDig:true,maxDropDown:3,scafoldingBlocks:[1]},goal:null,
      async goto(g){calls.walk++; this.goal=g;}, setGoal(g){this.goal=g;}
    }
  });
  b.world.getBlock = blockAt;
  return {b,state,items,calls,set,step:()=>phaseStronghold(b,data,state)};
}

test("eye trajectory uses actual displacement, not the last turn or a single packet",()=>{
  const bearing = eyeBearing(flight);
  assert.deepEqual(bearing,{x:1,z:3,dx:0.6,dz:0.8});
  assert.equal(eyeBearing(flight.slice(0,2)),null);
  assert.equal(eyeBearing([...flight,xyz(Infinity,0,0)]),null);
  assert.equal(eyeBearing([pos(0,0),pos(0,0),pos(0,0)]),null);
  const dive = eyeBearing([pos(0,0),xyz(0,62,0),xyz(0,61,0)]);
  assert.deepEqual(dive.dive,{x:0,z:0});
  const s = {destination:{x:52,z:0}};
  recordBearing(s,dive);
  assert.deepEqual(s.descent,dive.dive);
  assert.equal(s.destination,undefined);
});

test("lateral baseline triangulates in every quadrant; reject backwards, parallel and tiny baselines",()=>{
  for (let i=0;i<64;i++) {
    const theta=i*Math.PI/32, range=320+i*61;
    const a={x:-53,z:296,dx:Math.cos(theta),dz:Math.sin(theta)},s={};
    const target={x:a.x+range*a.dx,z:a.z+range*a.dz};
    recordBearing(s,a);
    const {x,z}=s.destination, d=Math.hypot(target.x-x,target.z-z);
    recordBearing(s,{x,z,dx:(target.x-x)/d,dz:(target.z-z)/d});
    assert.ok(Math.hypot(s.destination.x-target.x,s.destination.z-target.z)<1e-6);
  }
  const along={x:0,z:0,dx:1,dz:0};
  assert.equal(crossing(along,{...along,z:100}),null);
  assert.equal(crossing(along,{x:20,z:30,dx:0,dz:1}),null);
  assert.equal(crossing(along,{x:2,z:3,dx:0,dz:-1}),null);
  const s={};
  recordBearing(s,along);
  recordBearing(s,{x:100,z:0,dx:-1,dz:0});
  assert.deepEqual(s.destination,{x:50,z:0});
});

test("only a newly launched nearby eye is tracked; listeners clear on completion, timeout and exception",async()=>{
  const {b}=fixture();
  const old = {id:1,name:"eye_of_ender",position:pos(0,0)};
  b.entities[1]=old;
  b.activateItem=()=>{
    for(const entity of [old,{id:2,name:"ender_pearl",position:pos(0,0)},{id:3,name:"eye_of_ender",position:pos(99,99)}])
      b.emit("entitySpawn",entity);
    const e={id:4,name:data.entitiesByName.eye_of_ender.name,position:flight[0].clone()};
    b.emit("entitySpawn",e);
    for(const p of flight.slice(1)) { e.position.set(p.x,p.y,p.z); b.emit("entityMoved",e); }
    b.emit("entityGone",e);
  };
  assert.deepEqual((await observeThrow(b,100)).bearing,eyeBearing(flight));
  assert.deepEqual(b.eventNames(),[]);
  b.activateItem=()=>{};
  assert.equal((await observeThrow(b,3)).bearing,null);
  assert.deepEqual(b.eventNames(),[]);
  b.activateItem=()=>{throw Error("cancel");};
  await assert.rejects(observeThrow(b,3),/cancel/);
  assert.deepEqual(b.eventNames(),[]);
});

test("dive sets tracking and descent; preserve all twelve sockets on a long hunt",async()=>{
  const {b,calls,items,state,step}=fixture();
  items[0].count=12;
  assert.equal((await step()).ok,false);
  assert.equal(calls.throw,0);
  assert.equal(state.tracking,false);
  assert.equal(state.eyesNeeded,16);
  items[0].count=16;
  b.activateItem=()=>{
    const e={id:7,name:"eye_of_ender",position:xyz(0.5,65,0.5)};
    b.emit("entitySpawn",e);
    for(const y of [63,62,61]){ e.position=xyz(1.5,y,0.5); b.emit("entityMoved",e); }
    b.emit("entityGone",e);
  };
  assert.equal((await step()).ok,true);
  assert.equal(state.tracking,true);
  assert.deepEqual(state.stronghold.descent,{x:1.5,z:0.5});
});

test("empty path is not a successful walk; retain observations, recover movement profile and detour",async()=>{
  const {b,state,step,calls}=fixture();
  state.stronghold={destination:{x:190,z:2}};
  const before=structuredClone(b.pathfinder.movements);
  const r=await step();
  assert.equal(r.ok,false);
  assert.equal(calls.walk,1);
  assert.equal(calls.throw,0);
  assert.equal(state.stronghold.detours,1);
  assert.deepEqual(b.pathfinder.movements,before);
  assert.equal(b.pathfinder.goal,null);
});

test("stair rejects lava, falling ceiling, missing floor, self support and underfoot overlap",()=>{
  const {b,set}=fixture();
  const q=xyz(1,63,0);
  assert.equal(safeStep(b,q),true);
  assert.equal(safeStep(b,xyz(0,63,0)),false);
  b.entity.position.x=0.92;
  assert.equal(safeStep(b,q),false);
  b.entity.position.x=0.5;
  for (const [pos,name] of [[q.offset(1,0,0),"lava"],[q.offset(0,3,0),"gravel"],
    [q.offset(0,-1,0),"air"],[q.offset(0,-1,0),null],[q.offset(1,0,0),"water"]]) {
    const old=b.blockAt(pos).name;
    set(pos,name);
    assert.equal(safeStep(b,q),false,name);
    set(pos,old);
  }
});

test("one downward step mines only adjacent space and verifies arrival with actual movement",async()=>{
  const {b,calls,state,step}=fixture();
  state.stronghold={descent:{x:1,z:0}};
  b.pathfinder.goto=async g=>{
    assert.equal(b.pathfinder.movements.canDig,false);
    b.entity.position=xyz(g.x+0.5,g.y,g.z+0.5);
  };
  const r=await step();
  assert.equal(r.ok,true,r.message);
  assert.deepEqual(calls.digs,[xyz(1,63,0)]);
  assert.equal(b.entity.position.y,63);
});

test("real collision ray rejects a hidden socket; fill and verify exactly once after reveal",async()=>{
  const {b,set,calls,step,state}=fixture();
  const q=pos(3,0);
  set(q,frameName);
  set(pos(1,0),"stone"); set(xyz(1,65,0),"stone");
  assert.equal(await insertEye(b,b.blockAt(q)),false);
  assert.equal(calls.click,0);
  set(pos(1,0),"air"); set(xyz(1,65,0),"air");
  const r=await step();
  assert.equal(r.ok,true,r.message);
  assert.equal(state.stronghold.inserted,1);
  assert.equal(await insertEye(b,b.blockAt(q)),false);
  assert.equal(calls.click,1);
  assert.equal(calls.throw,0);
  assert.equal(r.milestone,undefined);
});

test("stale frame, interrupted action, dead run, insufficient stock cannot produce End evidence",async()=>{
  const {b,set,calls,step,state,items}=fixture();
  const q=pos(1,0);
  set(q,frameName);
  items[0].count=0;
  assert.equal((await step()).ok,false);
  assert.equal(state.eyesNeeded,1);
  items[0].count=1;
  b.activateBlock=async()=>{b.health=4;};
  assert.equal(await insertEye(b,b.blockAt(q)),false);
  assert.equal(calls.controls.length,0);
  state.proof={deaths:1};
  b.game.dimension="the_end";
  assert.equal((await step()).milestone,undefined);
});

test("active portal requires bridge reserve, a verified strip, and an actual dimension change",async()=>{
  const {b,set,calls,step,items}=fixture();
  b.entity.position=xyz(0.5,65,0.5);
  set(pos(0,0),frameName,frame.minStateId);
  set(pos(1,0),"end_portal");
  items[2].count=47;
  assert.equal((await step()).ok,false);
  items[2].count=48;
  assert.equal((await step()).ok,false);
  assert.equal(calls.controls.length,0);
  set(pos(2,0),"end_portal");
  b.setControlState=(k,v)=>{calls.controls.push([k,v]); if(v) b.game.dimension="the_end";};
  const r=await step();
  assert.equal(r.milestone,"END_ENTER",r.message);
  assert.deepEqual(calls.controls,[["forward",true],["forward",false]]);
  assert.equal(calls.throw,0);
});

test("full visible ring with two pre-filled eyes: ten unique clicks, then hand off to End",async()=>{
  const {b,state,items,set,step,calls}=fixture();
  const rim=[];
  for (const i of [-1,0,1]) for (const sign of [-1,1]) {
    rim.push(pos(i,2*sign),pos(2*sign,i));
  }
  for(const [i,p] of rim.entries()) set(p,frameName,i<2 ? frame.minStateId : frame.defaultState);
  for(const x of [-1,0,1]) for(const z of [-1,0,1]) set(pos(x,z),"lava");
  b.entity.position=rim[0].offset(0.5,1,0.5);
  items[0].count=12;
  const clicked=new Set();
  b.activateBlock=async block=>{
    const p=block.position;
    assert.equal(block.getProperties().eye,false);
    assert.ok(!clicked.has(p.toString()));
    clicked.add(p.toString());
    set(p,frameName,frame.minStateId);
    items[0].count--;
    if(clicked.size===10) {
      for(const x of [-1,0,1]) for(const z of [-1,0,1]) set(pos(x,z),"end_portal");
    }
  };
  // Only move the simulated player to already filled rim blocks satisfying
  // the actual mineflayer-pathfinder goal, not onto the lava in the middle.
  b.pathfinder.goto=async goal=>{
    const q=rim.find(p=>b.blockAt(p).getProperties().eye && goal.isEnd(p.offset(0,1,0)));
    if (q) b.entity.position=q.offset(0.5,1,0.5);
  };
  b.setControlState=(_,v)=>{if(v) b.game.dimension="the_end";};
  const trace=[];
  for(let n=0;n<36 && b.game.dimension==="overworld";n++) trace.push((await step()).message);
  assert.equal(clicked.size,10,trace.join("; "));
  assert.equal(state.stronghold.inserted,10);
  assert.equal(items[0].count,2);
  assert.equal(calls.throw,0);
  assert.equal(b.game.dimension,"the_end",trace.join("; "));
});

test("corridor trail returns to unvisited branch after a dead end, without mining through walls",async()=>{
  const {b,state,set,calls,step}=fixture();
  state.stronghold={exploring:true};
  const route=[];
  for (const [x,z] of [[-1,0],[0,-1],[2,0],[1,-1],[1,1]]) {
    set(pos(x,z),"stone"); set(xyz(x,65,z),"stone");
  }
  b.pathfinder.goto=async g=>{
    assert.equal(b.pathfinder.movements.canDig,false);
    b.entity.position=xyz(g.x+0.5,g.y,g.z+0.5);
    route.push([g.x,g.z]);
  };
  for (let i=0;i<3;i++) assert.equal((await step()).ok,true);
  assert.deepEqual(route,[[1,0],[0,0],[0,1]]);
  assert.equal(calls.digs.length,0);
});

test("bypass a hollow roof horizontally instead of digging through the unsupported floor",async()=>{
  const {b,state,calls,set,step}=fixture();
  state.stronghold={descent:{x:1,z:0}};
  for (const [x,z] of [[1,0],[-1,0],[0,1],[0,-1]]) {
    set(xyz(x,62,z),"air");
    set(xyz(x,64,z),"stone");
    set(xyz(x,65,z),"stone");
  }
  b.pathfinder.goto=async g=>{b.entity.position=xyz(g.x+0.5,g.y,g.z+0.5);};
  const r=await step();
  assert.equal(r.ok,true,r.message);
  assert.match(r.message,/bypass/);
  assert.deepEqual(calls.digs,[xyz(1,65,0),xyz(1,64,0)]);
  assert.equal(b.entity.position.y,64);
});

// A dry ledge five blocks above the surrounding floor. The first projectile
// disappears before its movement packets arrive. Use real path search; only
// completed test paths may update the simulated player's position.
function lostFlight({measure=2,restoreOn=Infinity,stock=16}={}) {
  const f=fixture(), {b,items,calls}=f;
  items[0].count=stock;
  const ground=b.blockAt;
  b.blockAt=p=>calls.walk>=restoreOn || (p.x===0 && p.z===0) || p.y<=58 ?
    ground(p) : Object.assign(ground(p.offset(0,20,0)),{position:p.floored()});
  b.world.getBlock=b.blockAt;
  b.registry=data;
  b.entity.effects={};
  b.clearControlStates=()=>{};
  b.activateItem=()=>{
    items[0].count--;
    const e={id:100+(++calls.throw),name:"eye_of_ender",position:b.entity.position.offset(0,1,0)};
    b.emit("entitySpawn",e);
    if(calls.throw===measure) for (const dy of [-1,-2,-3]) {
      e.position=b.entity.position.offset(0,dy,0);
      b.emit("entityMoved",e);
    }
    b.emit("entityGone",e);
  };
  pathfinder.pathfinder(b);
  const pf=b.pathfinder;
  calls.results=[];
  pf.goto=async goal=>{
    calls.walk++;
    const path=pf.getPathTo(pf.movements,goal,500);
    calls.results.push([path.status,path.path.length]);
    if (path.status==="success" && path.path.length) {
      const q=path.path.at(-1);
      b.entity.position=xyz(q.x,q.y,q.z);
    }
  };
  return f;
}

test("lost first flight: a clear stationary launch gets a second observation after four rejected routes",async()=>{
  const {step,state,calls,items}=lostFlight();
  for(let i=0;i<4;i++) assert.equal((await step()).ok,false);
  assert.equal(calls.throw,1);
  assert.equal(state.stronghold.descent,undefined);
  const r=await step();
  assert.deepEqual(calls.results,Array(4).fill(["noPath",0]));
  assert.equal(r.ok,true,r.message);
  assert.deepEqual(state.stronghold.descent,{x:0.5,z:0.5});
  assert.equal(calls.throw,2);
  assert.equal(items[0].count,14);
  assert.equal(r.milestone,undefined);
});

test("repeated loss: no fabricated progress or third throw while stranded",async()=>{
  const {step,state,items,calls}=lostFlight({measure:Infinity});
  for(let i=0;i<57;i++) {
    const r=await step();
    assert.equal(r.ok,false);
    assert.equal(r.milestone,undefined);
  }
  assert.equal(calls.throw,2);
  assert.equal(items[0].count,14);
  assert.equal(state.stronghold.bearings,undefined);
  assert.equal(state.stronghold.descent,undefined);
  assert.equal(state.stronghold.destination,undefined);
  assert.equal(state.stronghold.blind,true);
});

test("a real route on the fourth attempt takes priority over a stationary retry",async()=>{
  const {step,state,calls,b}=lostFlight({restoreOn:4});
  for(let i=0;i<4;i++) await step();
  const r=await step();
  assert.equal(calls.results[3][0],"success");
  assert.ok(b.entity.position.distanceTo(pos(0.5,0.5))>1);
  assert.equal(r.ok,true,r.message);
  assert.equal(calls.throw,1);
  assert.equal(state.stronghold.descent,undefined);
  assert.equal((await step()).ok,true);
  assert.equal(calls.throw,2);
  assert.deepEqual(state.stronghold.descent,{x:b.entity.position.x,z:b.entity.position.z});
});

test("last 12 eyes remain untouched after one or two inconclusive flights",async()=>{
  for (const stock of [13,14]) {
    const {step,state,calls,items}=lostFlight({measure:Infinity,stock});
    for(let i=0;i<9;i++) assert.equal((await step()).ok,false);
    assert.equal(calls.throw,stock-12);
    assert.equal(items[0].count,12);
    assert.equal(state.tracking,false);
    assert.equal(state.eyesNeeded,16);
  }
});

test("a blocked launch or a still-live eye vetoes a stationary retry",async()=>{
  const {step,calls,b,state,set}=lostFlight();
  await step();
  set(xyz(0,67,0),"stone");
  for(let i=0;i<6;i++) await step();
  assert.equal(calls.throw,1);
  set(xyz(0,67,0),"air");
  b.entities[101]={name:"eye_of_ender",id:101,isValid:true,position:xyz(0.5,66,0.5)};
  for(let i=0;i<6;i++) await step();
  assert.equal(calls.throw,1);
  assert.equal(state.stronghold.descent,undefined);
  delete b.entities[101];
  assert.equal((await step()).ok,true);
  assert.equal(calls.throw,2);
});
