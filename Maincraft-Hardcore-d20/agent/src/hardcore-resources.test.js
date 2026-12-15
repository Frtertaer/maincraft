// Offline only. Real 1.21.1 recipes, visibility, planner and guard. Player
// movement, inventory transfers, block drops and furnace output are simulated.
import test from "node:test";
import { prepareDigFixture } from "./hardcore-dig-fixture.mjs";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { Vec3 } from "vec3";
import WorldSync from "prismarine-world/src/worldsync.js";
import makeBlock from "prismarine-block";
import dataFor from "minecraft-data";
import crafting from "mineflayer/lib/plugins/craft.js";
import pf from "mineflayer-pathfinder";
import entities from "prismarine-entity";
import itemsFor from "prismarine-item";
import { phaseIron, phaseDiamond, ironStock } from "./hardcore-overworld.js";
import { detectPhase, progressionStep } from "./progression.js";
import { HardcoreSurvival } from "./hardcore-survival.js";
import { pickup } from "./hardcore-primitives.js";

const data=dataFor("1.21.1"),Block=makeBlock(data);
const pos=(x,y=16,z=0)=>new Vec3(x,y,z);
function rig(items={},y=16) {
  const b=new EventEmitter(), terrain=new Map(),digs=[],goals=[],made=[];
  prepareDigFixture(b);
  const set=(p,name)=>terrain.set(p.toString(),{p,name});
  const at=p=>{
    const point=p.floored();
    const name=terrain.get(point.toString())?.name ?? (point.y<y?"dirt":"air");
    const block=Block.fromStateId(data.blocksByName[name].defaultState,0);
    block.position=point;
    return block;
  };
  const change=(name,n)=>{items[name]=(items[name]||0)+n;assert.ok(items[name]>=0,name);};
  Object.assign(b,{
    _client:new EventEmitter(),registry:data,version:"1.21.1",world:new WorldSync(),
    health:20,food:19,entities:{},entity:{position:pos(0.5,y,0.5),eyeHeight:1.62,effects:{},yaw:0},
    game:{dimension:"overworld",gameMode:"survival",minY:-64},blockAt:at,
    inventory:{slots:[],count:id=>items[data.items[id]?.name]||0,
      items:()=>Object.entries(items).filter(([,n])=>n>0)
        .map(([name,count])=>({name,count,type:data.itemsByName[name].id}))},
    findBlocks:({matching,maxDistance})=>[...terrain.values()]
      .filter(({p,name})=>matching.includes(data.blocksByName[name].id) &&
        p.distanceTo(b.entity.position.floored())<=maxDistance).map(({p})=>p),
    equip:async i=>{b.heldItem=i;},
    tool:{equipForBlock:async block=>{b.heldItem=b.inventory.items().find(i=>block.canHarvest(i.type));}},
    digTime:block=>block.digTime(b.heldItem?.type,false,false,false,[],{}),
    dig:async block=>{
      digs.push(block.name);set(block.position,"air");
      const drop=({iron_ore:"raw_iron",deepslate_iron_ore:"raw_iron",diamond_ore:"diamond"})[block.name]||block.name;
      change(drop,1);
    },
    placeBlock:async (ref,dir)=>{change(b.heldItem.name,-1);set(ref.position.plus(dir),b.heldItem.name);},
    pathfinder:{setGoal(g) {
      if(!g) return;
      goals.push({dig:b.pathfinder.movements?.canDig,run:b.pathfinder.movements?.allowSprinting});
      b.entity.position=pos(g.x+0.5,g.y,g.z+0.5);
      queueMicrotask(()=>b.emit("goal_reached"));
    }}
  });
  b.world.getBlock=at;
  crafting(b); // retain Mineflayer's real recipesFor stack/count/table checks
  b.craft=async(recipe,times,table)=>{
    if(recipe.requiresTable) assert.equal(table?.name,"crafting_table");
    for(const d of recipe.delta) change(data.items[d.id].name,times*d.count);
    made.push(data.items[recipe.result.id].name);
  };
  let output;
  b.openFurnace=async block=>{
    assert.equal(block.name,"furnace");
    return {inputItem:()=>null,fuelItem:()=>null,outputItem:()=>output,close(){},
      putFuel:async(id,meta,count)=>{assert.equal(data.items[id].name,"coal");change("coal",-count);},
      putInput:async(id,meta,count)=>{
        assert.equal(data.items[id].name,"raw_iron");change("raw_iron",-count);
        output={name:"iron_ingot",count};
      },
      takeOutput:async()=>{const result=output;output=null;change("iron_ingot",result.count);return result;}
    };
  };
  return {b,items,set,digs,goals,made};
}

const equipped=()=>({iron_pickaxe:1,stone_pickaxe:1,crafting_table:1,stick:2});
const Entity=entities("1.21.1"), Item=itemsFor("1.21.1");
function spawnedDrop(bot,id,p,name) {
  const e=bot.entities[id]=new Entity(id);
  e.name="item";e.position=p;
  if(name) e.metadata[8]=Item.toNotch(new Item(data.itemsByName[name].id,1));
  return e;
}

test("item observation: a spawned drop without its slot cannot mask visible wood",async()=>{
  const {b,items,set,digs,goals}=rig();
  spawnedDrop(b,1,pos(2));
  set(pos(1),"oak_log");
  const r=await progressionStep(b,data,{});
  assert.ok(r.ok,r.message);
  assert.equal(items.oak_log,1);
  assert.deepEqual(digs,["oak_log"]);
  assert.deepEqual(goals,[]);
});

test("item observation: do not decode out-of-range or invalid drops",async()=>{
  const {b,goals}=rig();
  const invalid=spawnedDrop(b,1,pos(2));
  invalid.isValid=false;
  const edge=spawnedDrop(b,2,b.entity.position.offset(5,0,0));
  const far=spawnedDrop(b,3,b.entity.position.offset(25,0,0));
  let decoded=0;
  for(const e of [invalid,edge,far]) e.getDroppedItem=()=>{decoded++;throw Error("decoder should not run");};
  assert.equal(await pickup(b,data,()=>true),false);
  assert.equal(decoded,0);
  assert.deepEqual(goals,[]);
});

test("item observation: a later valid slot is picked up even beside another incomplete entity",async()=>{
  const {b,goals,items}=rig();
  const late=spawnedDrop(b,1,pos(1));
  spawnedDrop(b,2,pos(2));
  assert.equal(await pickup(b,data,()=>true),false);
  late.metadata[8]=Item.toNotch(new Item(data.itemsByName.oak_log.id,1));
  const step=b.pathfinder.setGoal;
  b.pathfinder.setGoal=g=>{
    if(g) {delete b.entities[1];items.oak_log=1;}
    step(g);
  };
  assert.equal(await pickup(b,data,i=>i.name==="oak_log"),true);
  assert.equal(items.oak_log,1);
  assert.equal(goals.length,1);
  assert.ok(b.entities[2]);
});

test("item observation: do not hide caller predicate failures",async()=>{
  const {b}=rig();
  spawnedDrop(b,1,pos(1),"oak_log");
  await assert.rejects(pickup(b,data,()=>{throw Error("selector failed");}),/selector failed/);
});

test("collect only the still-missing exposed iron before descending",async()=>{
  const {b,items,set,digs}=rig({...equipped(),raw_iron:3});
  const state={};
  set(pos(-1),"iron_ore");
  const gain=await progressionStep(b,data,state);
  assert.equal(gain.milestone,"IRON_ORE",gain.message);
  assert.equal(ironStock(b),4);
  assert.equal(b.entity.position.y,16);
  set(pos(-1),"deepslate_iron_ore");
  await progressionStep(b,data,state);
  assert.equal(b.entity.position.y,15);
  assert.equal(digs.filter(s=>s.includes("iron_ore")).length,1);
  assert.equal(items.raw_iron,4);
});

test("bounded Y16 reserve: do not target concealed side ore, reset on movement, or linger at other depths",async()=>{
  const {b,set,digs}=rig(equipped());
  const state={};
  set(pos(-1),"stone");set(pos(-2),"iron_ore");
  for(let i=0;i<16;i++) {
    const r=await progressionStep(b,data,state);
    assert.ok(r.ok,r.message);assert.equal(b.entity.position.y,16);
  }
  assert.equal(state.portalReserveAttempts,16);
  assert.deepEqual(digs,[]);
  assert.equal(b.entity.position.x,16.5);
  await progressionStep(b,data,state);
  assert.equal(b.entity.position.y,15);
  const deep=rig(equipped(),-53);
  const deepState={};
  await progressionStep(deep.b,data,deepState);
  assert.equal(deep.b.entity.position.y,-53);
  assert.equal(deepState.portalReserveAttempts,undefined);
});

test("a visible diamond takes precedence over the optional reserve",async()=>{
  const {b,set,items,digs}=rig(equipped());
  set(pos(-1),"iron_ore");set(pos(1),"diamond_ore");
  const state={};
  const r=await progressionStep(b,data,state);
  assert.equal(r.milestone,"DIAMOND_ORE",r.message);
  assert.deepEqual(digs,["diamond_ore"]);assert.equal(items.diamond,1);
  assert.equal(state.portalReserveAttempts,undefined);
});

test("pre-descent budget uses exact igniter, obsidian, filled/empty bucket and iron counts",async()=>{
  const cases=[
    [{iron_ingot:1,raw_iron:3},false], [{iron_ingot:1,bucket:1},false],
    [{iron_ingot:1,water_bucket:1},false], [{raw_iron:1,obsidian:10},false],
    [{raw_iron:3,flint_and_steel:1},false], [{fire_charge:1,bucket:1},false],
    [{raw_iron:3,flint:1},true], [{iron_ingot:1,crying_obsidian:10},true],
    [{iron_ingot:1,lava_bucket:1},true], [{water_bucket:1},true]
  ];
  for (const [stock,missing] of cases) {
    const {b}=rig({...equipped(),...stock});
    const state={};
    const r=await phaseDiamond(b,data,state);
    assert.ok(r.ok,r.message);
    assert.equal(b.entity.position.y,missing?16:15,JSON.stringify(stock));
  }
});

test("depleted handles at iron and diamond: call actual wood recovery rather than retrying planks",async()=>{
  for(const [stage,tools] of [[phaseIron,{raw_iron:5,stone_pickaxe:2}],
    [phaseDiamond,{iron_pickaxe:1,diamond:3}]]) {
    const {b,goals}=rig({...tools,stick:1,jungle_planks:1,coal:2,furnace:1,crafting_table:1});
    const r=await stage(b,data,{mineTrail:[pos(-1)]});
    assert.ok(r.ok,r.message);
    assert.match(r.message,/mine return for trees/);
    assert.equal(goals.length,1);
  }
});

// Resource counts from a reported post-mining inventory; coordinates are a
// separate synthetic staircase. No world, player data or log read by the test.
const exhausted=()=>({andesite:56,coal:4,cobblestone:348,crafting_table:1,diorite:68,
  dirt:10,furnace:1,granite:32,jungle_planks:1,raw_copper:11,raw_iron:5,stick:1,
  stone_axe:1,stone_pickaxe:2,stone_sword:1,wooden_pickaxe:1});

test("stock with five raw iron and one plank: direct call, dispatcher and production guard hooks use a safe retreat",async()=>{
  for (const mode of ["direct","dispatch","guard"]) {
    const {b,goals,set,items,digs}=rig(exhausted());
    const m=b.pathfinder.movements=new pf.Movements(b);
    const guard=mode==="guard"?new HardcoreSurvival({bot:b,memoryPath:null}):null;
    const target=pos(-1,17),state={mineTrail:[target],guard};
    set(pos(-1),"stone");set(pos(-1,18),"stone");
    guard?.start();
    const step=async()=>{
      if(guard) assert.equal(await guard.beforeStep(detectPhase(b,state)),false);
      const r=await (mode==="direct"?phaseIron:progressionStep)(b,data,state);
      guard?.afterStep(detectPhase(b,state),r);
      return r;
    };
    try {
      assert.equal(detectPhase(b,state),"iron");
      const blocked=await step();
      assert.equal(blocked.ok,false);assert.match(blocked.message,/blocked mine return for trees/);
      assert.deepEqual(goals,[]);assert.deepEqual(state.mineTrail,[target]);
      set(pos(-1,18),"air");
      const safe=await step();
      assert.ok(safe.ok,safe.message);assert.match(safe.message,/mine return for trees/);
      assert.equal(b.entity.position.floored().equals(target),true);
      assert.deepEqual(goals,[{dig:false,run:false}]);assert.deepEqual(digs,[]);
      assert.equal(m.canDig,true);assert.equal(m.allowSprinting,true);
      assert.deepEqual(items,exhausted());assert.equal(state.mineTrail.length,0);
      if(guard) assert.equal(guard.status().stalledSteps,0);
    } finally {guard?.stop();}
  }
});

test("1.21.1 recipe ledger: six logs, stone kit, first three iron, diamond pick and four spare iron",async()=>{
  const {b,items,made}=rig({oak_log:6});
  const state={};
  const expect=async milestone=>{
    const r=await progressionStep(b,data,state);
    assert.ok(r.ok,r.message);assert.equal(r.milestone,milestone,r.message);
  };
  await expect("WOOD_TOOLS");
  assert.equal(items.wooden_pickaxe,1);assert.equal(items.crafting_table,1);
  items.cobblestone=16;
  await expect("STONE_TOOLS");
  for(const name of ["stone_pickaxe","stone_axe","stone_sword","furnace"]) assert.equal(items[name],1,name);
  assert.equal(items.cobblestone,0);
  Object.assign(items,{raw_iron:3,coal:2});
  await expect("IRON_SMELT");assert.equal(items.iron_ingot,3);
  await expect("IRON_GEAR");assert.equal(items.iron_ingot,0);assert.equal(items.iron_pickaxe,1);
  assert.equal(items.bucket,undefined);assert.equal(detectPhase(b,state),"diamond");
  Object.assign(items,{diamond:3,raw_iron:4});
  await expect("DIAMOND_GEAR");assert.equal(items.diamond_pickaxe,1);
  await expect("IRON_SMELT");assert.equal(items.iron_ingot,4);
  items.flint=1;
  const lighter=await progressionStep(b,data,state);
  assert.ok(lighter.ok,lighter.message);assert.equal(items.flint_and_steel,1);assert.equal(items.iron_ingot,3);
  const kit=await progressionStep(b,data,state);
  assert.ok(kit.ok,kit.message);assert.equal(items.bucket,1);
  assert.equal(items.iron_ingot,0);assert.equal(items.flint,0);
  assert.equal(items.coal,0);assert.equal(items.flint_and_steel,1);
  assert.equal(made.filter(x=>x==="crafting_table").length,1);
  assert.equal(detectPhase(b,state),"portal");
});

test("the reserve limit survives denied steps and no inventory gain is credited",async()=>{
  const {b,items,set}=rig(equipped());
  const state={};
  for(const [x,z] of [[0,1],[0,-1],[1,0],[-1,0]]) set(pos(x,15,z),"lava");
  for(let i=0;i<16;i++) {
    const r=await phaseDiamond(b,data,state);
    assert.equal(r.ok,false);assert.equal(state.portalReserveAttempts,i+1);
    assert.match(r.message,/portal reserve/);
  }
  set(pos(1,15),"dirt");
  await phaseDiamond(b,data,state);
  assert.equal(b.entity.position.y,15);assert.equal(state.portalReserveAttempts,16);
  assert.equal(items.raw_iron,undefined);
});

test("an unconfirmed bucket recipe cannot consume the reserved iron in a shield or report the kit ready",async()=>{
  const {b,items}=rig({...equipped(),iron_ingot:4,oak_planks:6});
  const attempts=[];
  b.craft=async r=>{attempts.push(data.items[r.result.id].name);};
  const r=await phaseIron(b,data,{});
  assert.equal(r.ok,false);assert.match(r.message,/bucket/);
  assert.deepEqual(attempts,["bucket"]);assert.equal(items.iron_ingot,4);
});

test("disappearing iron entity is not a collected reserve without inventory gain",async()=>{
  const {b,set,items}=rig(equipped());
  const state={};
  set(pos(-1),"iron_ore");
  b.dig=async block=>{
    set(block.position,"air");
    b._client.emit("block_change",{location:block.position,type:0});
    b.entities[7]={name:"item",id:7,position:pos(-0.5,16,0.5),getDroppedItem:()=>({name:"raw_iron"})};
  };
  const walk=b.pathfinder.setGoal;
  b.pathfinder.setGoal=g=>{delete b.entities[7];walk(g);};
  const r=await progressionStep(b,data,state);
  assert.equal(r.ok,false);assert.equal(r.milestone,undefined);
  assert.equal(b.entities[7],undefined);assert.equal(items.raw_iron,undefined);
  assert.equal(state.portalReserveAttempts,1);
});

// Synthetic inventory and station transfers through the normal guarded path.
// The portal task delegates the missing three ingots to phaseIron().
test("portal: after a recorded retreat two ore gains, smelt and bucket are not stalls",async()=>{
  for (const phase of ["iron","portal"]) {
    const portal=phase==="portal";
    const {b,items,set}=rig({[portal?"diamond_pickaxe":"stone_pickaxe"]:1,
      flint_and_steel:1,iron_ingot:1,coal:3,stick:2,crafting_table:1,furnace:1},portal?15:16);
    const state={mineTrail:portal?[pos(-1)]:[]};
    b.pathfinder.movements=new pf.Movements(b);
    const guard=state.guard=new HardcoreSurvival({bot:b,state,memoryPath:null});
    guard.start();
    const step=async()=>{
      assert.equal(detectPhase(b,state),phase);
      assert.equal(await guard.beforeStep(phase),false);
      const r=await progressionStep(b,data,state);
      guard.afterStep(detectPhase(b,state),r);
      assert.ok(r.ok,r.message);
      return r;
    };
    try {
      if(portal) {
        set(pos(-1,15),"stone");
        assert.match((await step()).message,/mine return for iron/);
        assert.equal(b.entity.position.y,16);
      }
      const start=b.entity.position.floored();
      const stalls=[];
      for(const [x,z] of [[-1,0],[0,1]]) {
        set(start.offset(x,0,z),"iron_ore");
        assert.equal((await step()).milestone,"IRON_ORE");
        assert.equal(items.raw_iron,stalls.length+1);
        stalls.push(guard.status().stalledSteps);
      }
      assert.equal((await step()).milestone,"IRON_SMELT");
      assert.equal(items.iron_ingot,3);assert.equal(items.raw_iron,0);
      assert.ok(start.equals(b.entity.position.floored()));
      stalls.push(guard.status().stalledSteps);
      assert.deepEqual(stalls,[0,0,0],phase+" stalls "+stalls);
      if(portal) {
        await step();
        assert.equal(items.bucket,1);assert.equal(items.iron_ingot,0);
        assert.equal(guard.status().stalledSteps,0);
        assert.equal(guard.stats().recoveries,0);
      }
    } finally {guard.stop();}
  }
});


// All callbacks claim success deliberately. Only inventory changes should
// reset the stale counter. Each trace uses a new bot with no persistent state.
async function portalStalls(start,changes,state={}) {
  const {b,items}=rig({diamond_pickaxe:1,bread:8,...start});
  b.pathfinder.movements=new pf.Movements(b);
  const guard=new HardcoreSurvival({bot:b,state,memoryPath:null});
  const result=[];
  guard.start();
  try {
    for(const delta of changes) {
      assert.equal(await guard.beforeStep("portal"),false);
      Object.assign(items,delta);
      guard.afterStep("portal",{ok:true,milestone:"IRON_SMELT"});
      result.push(guard.status().stalledSteps);
    }
    return result;
  } finally {guard.stop();}
}

test("portal: cap progress at actual bucket/igniter requirements, not item names or step flags",async()=>{
  const gains=[{raw_iron:3},{iron_ingot:3},{bucket:1}];
  for (const flags of [{frame:{}},{portal:pos(1)}])
    assert.deepEqual(await portalStalls({},gains,flags),[1,2,3]);
  for (const stock of [{bucket:1,fire_charge:1},{water_bucket:1,flint_and_steel:1},
    {obsidian:10,fire_charge:1}])
    assert.deepEqual(await portalStalls(stock,gains),[1,2,3]);
  assert.deepEqual(await portalStalls({},[{}, {raw_copper:1,coal:2},{iron_nugget:9}]),[1,2,3]);
  assert.deepEqual(await portalStalls({bucket:1},
    [{iron_ore:1},{iron_ore:0,deepslate_iron_ore:1},{deepslate_iron_ore:0,iron_ingot:1}]),[0,1,0]);
  assert.deepEqual(await portalStalls({fire_charge:1,raw_iron:3},
    [{raw_iron:4},{raw_iron:1,iron_ingot:3},{iron_ingot:4}]),[1,0,1]);
});

test("portal: returned furnace input, re-smelted stock and recycled empty buckets do not reset stalls",async()=>{
  assert.deepEqual(await portalStalls({},[{raw_iron:1},{raw_iron:0},{raw_iron:1}]),[0,1,2]);
  assert.deepEqual(await portalStalls({raw_iron:3},
    [{raw_iron:0,iron_ingot:3},{raw_iron:3,iron_ingot:0},{raw_iron:0,iron_ingot:3}]),[0,1,2]);
  assert.deepEqual(await portalStalls({iron_ingot:3},
    [{iron_ingot:0,bucket:1},{bucket:0},{bucket:1}]),[0,1,2]);
  assert.deepEqual(await portalStalls({water_bucket:1},[{water_bucket:0,bucket:1}]),[1]);
});

// Vanilla's shaped recipes accept either tag in each slot; the pinned
// Mineflayer registry lists only same-ID variants. Exercise its real lookup.
function ironRecipeRig(t,stock) {
  const trial=rig({raw_iron:3,stick:1,coal:2,furnace:1,stone_pickaxe:1,crafting_table:1,...stock});
  const {b}=trial, state={mineTrail:[pos(-1)]};
  b.pathfinder.movements=new pf.Movements(b);
  const guard=state.guard=new HardcoreSurvival({bot:b,state,memoryPath:null});
  guard.start();t.after(()=>guard.stop());
  const step=async()=>{
    assert.equal(detectPhase(b,state),"iron");
    assert.equal(await guard.beforeStep("iron"),false);
    const r=await progressionStep(b,data,state);
    guard.afterStep(detectPhase(b,state),r);
    return r;
  };
  return {...trial,guard,state,step};
}

test("iron recipe: mixed planks plus a log yield a handle or table, three ingots, then a pick",async t=>{
  for (const [stock,recipe,planks] of [
    [{jungle_planks:1,oak_planks:1,birch_log:1},"stick","birch_planks"],
    [{stick:2,oak_planks:2,birch_planks:3,jungle_log:1,crafting_table:0},"crafting_table","jungle_planks"]
  ]) {
    const {b,items,made,goals,step,guard,state}=ironRecipeRig(t,stock);
    assert.deepEqual(b.recipesFor(data.itemsByName[recipe].id,null,1,null),[]);
    const smelt=await step();
    assert.equal(smelt.milestone,"IRON_SMELT",smelt.message);
    assert.deepEqual(made,[planks,recipe]);assert.deepEqual(goals,[]);
    assert.equal(items[planks],recipe==="stick"?2:0);
    assert.equal(items.oak_planks,stock.oak_planks);
    assert.equal(items.raw_iron,0);assert.equal(items.iron_ingot,3);assert.equal(items.coal,1);
    const pick=await step();
    assert.equal(pick.milestone,"IRON_GEAR",pick.message);
    assert.equal(items.iron_pickaxe,1);assert.equal(items.iron_ingot,0);
    assert.equal(detectPhase(b,state),"diamond");assert.equal(guard.stats().recoveries,0);
  }
});

test("iron recipe: unsupported wood mixtures without spare logs retreat safely instead of retrying",async t=>{
  for (const stock of [{oak_planks:1,jungle_planks:1},{stick:2,oak_planks:3,birch_planks:1,crafting_table:0}]) {
    const {items,made,goals,digs,step,set}=ironRecipeRig(t,stock), before={...items};
    set(pos(-1,17),"stone");
    const denied=await step();
    assert.equal(denied.ok,false);assert.match(denied.message,/blocked mine return for trees/);
    set(pos(-1,17),"air");
    assert.match((await step()).message,/mine return for trees/);
    assert.deepEqual(goals,[{run:false,dig:false}]);assert.deepEqual(digs,[]);
    assert.deepEqual(made,[]);assert.deepEqual(items,before);
  }
});

test("iron recipe: an unconfirmed plank transfer cannot spend iron or claim progress",async t=>{
  const {b,items,step,guard}=ironRecipeRig(t,{oak_planks:1,birch_planks:1,jungle_log:1});
  const before={...items},attempts=[];
  b.craft=async r=>{attempts.push(data.items[r.result.id].name);};
  const r=await step();
  assert.deepEqual(attempts,["jungle_planks"]);
  assert.equal(r.ok,false);assert.equal(r.milestone,undefined);
  assert.deepEqual(items,before);assert.equal(guard.status().stalledSteps,1);
});

test("iron recipe: 6 cobblestone + 4 deepslate need two more exposed cobbles for this furnace",async t=>{
  const {b,items,made,digs,set,step,guard}=ironRecipeRig(t,{stick:2,cobblestone:6,cobbled_deepslate:4,furnace:0});
  assert.deepEqual(b.recipesFor(data.itemsByName.furnace.id,null,1,true),[]);
  for (const [count,p] of [[7,pos(-1)],[8,pos(0,16,1)]]) {
    set(p,"cobblestone");
    const r=await step();
    assert.equal(r.milestone,"STONE_GATHER",r.message);
    assert.equal(items.cobblestone,count);assert.equal(items.raw_iron,3);
  }
  assert.deepEqual(digs,["cobblestone","cobblestone"]);
  const smelt=await step();
  assert.equal(smelt.milestone,"IRON_SMELT",smelt.message);
  assert.deepEqual(made,["furnace"]);assert.equal(items.cobblestone,0);
  assert.equal(items.cobbled_deepslate,4);assert.equal(items.iron_ingot,3);
  assert.equal(guard.stats().recoveries,0);
});

test("iron recipe: valid plank pair, reachable table and blackstone need no wood detour",async t=>{
  const {items,step,goals,digs,set,made}=ironRecipeRig(t,{
    crafting_table:0,furnace:0,blackstone:8,oak_planks:2,birch_planks:1
  });
  set(pos(0,16,1),"crafting_table");
  const smelt=await step();
  assert.equal(smelt.milestone,"IRON_SMELT",smelt.message);
  assert.deepEqual(made,["stick","furnace"]);
  assert.equal(items.blackstone,0);assert.equal(items.oak_planks,0);
  assert.equal(items.birch_planks,1);assert.equal(items.iron_ingot,3);
  assert.deepEqual(goals,[]);assert.deepEqual(digs,[]);
});

// Exhausting the optional axe must not spend the last two diamond handles.
test("post-iron spare pick: keep two sticks for the exposed third diamond", async t=>{
  const {b,items,made,goals,set}=rig({iron_pickaxe:1,diamond:2,raw_iron:4,coal:2,furnace:1,
    stone_sword:1,stick:4,cobblestone:6,crafting_table:1,bread:3});
  const state={mineTrail:[pos(-1)]};
  b.pathfinder.movements=new pf.Movements(b);
  const guard=state.guard=new HardcoreSurvival({bot:b,state,memoryPath:null});
  guard.start();t.after(()=>guard.stop());
  for (const milestone of ["STONE_TOOLS","DIAMOND_ORE","DIAMOND_GEAR"]) {
    if (milestone==="DIAMOND_ORE") set(pos(-1),"diamond_ore");
    assert.equal(detectPhase(b,state),"diamond");
    assert.equal(await guard.beforeStep("diamond"),false);
    const r=await progressionStep(b,data,state);
    guard.afterStep(detectPhase(b,state),r);
    assert.equal(r.milestone,milestone,r.message);
    if (milestone==="STONE_TOOLS") assert.equal(items.stick,2);
  }
  assert.deepEqual(made,["stone_pickaxe","diamond_pickaxe"]);
  assert.equal(items.diamond_pickaxe,1);assert.equal(items.raw_iron,4);
  assert.deepEqual(goals,[]);assert.equal(detectPhase(b,state),"portal");
});

// After finding flint away from the smelter, three ingots bypass phaseIron.
// The direct bucket path still needs a table recipe the client can execute.
function bucketRig(t,stock) {
  const trial=rig({diamond_pickaxe:1,flint_and_steel:1,iron_ingot:3,bread:3,...stock});
  const {b}=trial,state={mineTrail:[pos(-1)]};
  b.pathfinder.movements=new pf.Movements(b);
  const guard=state.guard=new HardcoreSurvival({bot:b,state,memoryPath:null});
  guard.start();t.after(()=>guard.stop());
  const step=async()=>{
    assert.equal(detectPhase(b,state),"portal");
    assert.equal(await guard.beforeStep("portal"),false);
    const r=await progressionStep(b,data,state);
    guard.afterStep(detectPhase(b,state),r);
    return r;
  };
  return {...trial,guard,state,step};
}

test("portal bucket: no viable table recipe retreats on a dry breadcrumb, not a phantom craft",async t=>{
  for (const stock of [{},{oak_planks:3,birch_planks:1}]) {
    const {b,set,goals,digs,items,made,state,step,guard}=bucketRig(t,stock);
    const before={...items};
    assert.deepEqual(b.recipesFor(data.itemsByName.crafting_table.id,null,1,null),[]);
    set(pos(-1,17),"stone");
    const denied=await step();
    assert.equal(denied.ok,false);assert.match(denied.message,/blocked mine return for trees/);
    assert.deepEqual(state.mineTrail,[pos(-1)]);assert.deepEqual(goals,[]);
    set(pos(-1,17),"air");
    const returned=await step();
    assert.ok(returned.ok,returned.message);assert.match(returned.message,/mine return for trees/);
    assert.deepEqual(goals,[{dig:false,run:false}]);assert.deepEqual(digs,[]);
    assert.deepEqual(items,before);assert.deepEqual(made,[]);
    assert.equal(guard.status().stalledSteps,0);
  }
});

test("portal bucket: use a spare log for mixed planks, but prefer a ready table or valid recipe",async t=>{
  for (const [stock,near,expected] of [
    [{oak_planks:3,birch_planks:1,jungle_log:1},false,["jungle_planks","crafting_table","bucket"]],
    [{oak_planks:4,jungle_log:1},false,["crafting_table","bucket"]],
    [{crafting_table:1},false,["bucket"]],[{},true,["bucket"]]
  ]) {
    const {step,items,made,set,goals,digs,guard}=bucketRig(t,stock);
    if(near) set(pos(1),"crafting_table");
    const r=await step();
    assert.ok(r.ok,r.message);assert.deepEqual(made,expected);
    assert.equal(items.iron_ingot,0);assert.equal(items.bucket,1);
    assert.deepEqual(goals,[]);assert.deepEqual(digs,[]);
    assert.equal(guard.status().stalledSteps,0);
  }
});

test("portal bucket: an unconfirmed plank transfer stops before table or bucket",async t=>{
  const {b,step,items,guard}=bucketRig(t,{oak_planks:3,birch_planks:1,jungle_log:1});
  const before={...items},attempts=[];
  b.craft=async r=>{attempts.push(data.items[r.result.id].name);};
  const r=await step();
  assert.equal(r.ok,false);assert.equal(r.milestone,undefined);
  assert.deepEqual(attempts,["jungle_planks"]);assert.deepEqual(items,before);
  assert.equal(guard.status().stalledSteps,1);
});
