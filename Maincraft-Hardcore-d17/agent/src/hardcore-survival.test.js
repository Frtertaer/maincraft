import test from "node:test";
import { prepareDigFixture } from "./hardcore-dig-fixture.mjs";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Vec3 } from "vec3";
import minecraftData from "minecraft-data";
import injectEntities from "mineflayer/lib/plugins/entities.js";
import pkgPathfinder from "mineflayer-pathfinder";
import pkgCollect from "mineflayer-collectblock";
import WorldSync from "prismarine-world/src/worldsync.js";
import makeBlock from "prismarine-block";
import { HardcoreSurvival, chooseFood, RecoveryMemory } from "./hardcore-survival.js";
import { CombatReflex, observeMobDamage } from "./combat-reflex.js";

function fixture(options={}) {
  const b = new EventEmitter(), terrain = new Map(), items = [], controls = {};
  prepareDigFixture(b);
  let time = 100;
  const logs = [];
  const registry = minecraftData("1.21.1");
  const place = (x,y,z,name)=>terrain.set(new Vec3(x,y,z).toString(), name);
  Object.assign(b,{
    game:{dimension:"overworld"},health:20,food:20,oxygenLevel:20,registry,
    entity:{position:new Vec3(0.5,64,0.5)},entities:{},tool:{},
    inventory:{items:()=>items,slots:[]},
    collectBlock:{movements:{original:true}},
    pathfinder:{
      movements:{blocksToAvoid:new Set([7]),maxDropDown:4,allowParkour:true},
      setGoal(goal){this.goal=goal;},
      async goto(g) {this.goal=g;b.entity.position = new Vec3(g.x+0.5,g.y,g.z+0.5);}
    },
    blockAt(p) {
      const key = p.toString();
      const name = terrain.has(key) ? terrain.get(key) : p.y < 64 ? "stone" : "air";
      if (!name) return null;
      return {name,position:p,biome:registry.biomesByName.plains,boundingBox:registry.blocksByName[name].boundingBox};
    },
    setControlState(k,v) {assert.equal(typeof v,"boolean"); controls[k]=v;},
    clearControlStates() {for (const k in controls) controls[k]=false;},
    async look(yaw){this.entity.yaw=yaw;},
    async dig(target){return target.name;},
    async equip(item,dest) {
      if(dest==="hand") b.heldItem=item;
      else b.inventory.slots[{head:5,torso:6,legs:7,feet:8,"off-hand":45}[dest]]=item;
    },
    async consume(){b.food=20;},
  });
  const combat = new CombatReflex({bot:b,cfg:{combat:{hardcoreGuard:true}},log:()=>{}});
  const guard = new HardcoreSurvival({bot:b,combat,now:()=>time,memoryPath:null,log:s=>logs.push(s),...options});
  const tick = (ms=150)=>{time+=ms;b.emit("physicsTick");};
  return {b,guard,items,controls,tick,logs,place,combat};
}

test("real 1.21.1 collectblock cannot replace the safe navigation profile",async()=>{
  const {b,guard,place}=fixture();
  const movements = b.pathfinder.movements = new pkgPathfinder.Movements(b);
  b.collectBlock = new pkgCollect.CollectBlock(b);
  const old = b.collectBlock.movements, original = b.dig;
  guard.start();
  await b.collectBlock.collect([]);
  assert.equal(movements.maxDropDown,2);
  assert.equal(movements.allowParkour,false);
  assert.equal(movements.dontMineUnderFallingBlock,true);
  assert.equal(movements.dontCreateFlow,true);
  assert.equal(movements.infiniteLiquidDropdownDistance,false);
  place(1,63,0,"magma_block");
  assert.ok(movements.exclusionStep(b.blockAt(new Vec3(1,64,0)))>=100);
  assert.ok(movements.blocksToAvoid.has(b.registry.blocksByName.powder_snow.id));
  guard.stop();
  assert.equal(movements.maxDropDown,4);
  assert.equal(movements.exclusionAreasStep.length,0);
  assert.equal(b.collectBlock.movements,old);
  assert.equal(b.dig,original);
});

test("digs are blocked over void, unloaded floor, lava and falling gravel but not on a safe stair",async()=>{
  const {b,guard,place}=fixture();
  guard.start();
  const below=b.blockAt(new Vec3(0,63,0));
  assert.equal(await b.dig(below),"stone");
  for (const n of ["air",null,"lava","magma_block"]) {
    place(0,62,0,n);
    await assert.rejects(b.dig(below),/unsafe dig/);
  }
  const adjacent=b.blockAt(new Vec3(1,63,0));
  place(2,63,0,"lava");
  await assert.rejects(b.dig(adjacent),/unsafe dig/);
  place(2,63,0,"stone");
  place(1,64,0,"gravel");
  await assert.rejects(b.dig(adjacent),/unsafe dig/);
  assert.equal(guard.stats().vetoes,6);
  guard.stop();
});

test("low air stops path and combat, surfaces, then relinquishes controls",async()=>{
  const {b,guard,place,tick,controls,combat}=fixture();
  guard.start(); b.pathfinder.goal={};
  b.entity.isInWater=true; b.oxygenLevel=12;
  place(0,65,0,"water");tick();
  assert.equal(b.pathfinder.goal,null);
  assert.equal(controls.jump,true);
  assert.equal(combat.survivalOverride,true);
  assert.equal(await guard.beforeStep("wood"),true);
  assert.equal(guard.status().emergency,"air");
  place(0,65,0,"air");tick();
  assert.equal(controls.jump,false);
  assert.equal(combat.survivalOverride,false);
  assert.equal(await guard.beforeStep("wood"),false);
  assert.equal(guard.stats().rescues,1);
  guard.stop();
});

test("visible creeper triggers only a supported route, never toward an unloaded edge",()=>{
  const {b,guard,tick,controls,place}=fixture();
  const mob={name:"creeper",position:new Vec3(-2,64,0.5)};
  guard.start();b.entities={mob};
  let rayLength;
  b.world={raycast:(_from,_dir,distance)=>{rayLength=distance;return {name:"stone"};}};
  tick();
  assert.ok(rayLength>2.5);
  assert.equal(guard.status().emergency,null);
  b.world.raycast=()=>null;
  for (const y of [62,63,64]) place(1,y,0,null);
  tick();
  assert.ok(!controls.forward || Math.abs(b.entity.yaw+Math.PI/2)>0.1);
  for (const y of [62,63,64]) place(1,y,0,y===64?"air":"stone");
  tick();
  assert.equal(controls.forward,true);
  assert.equal(b.entity.yaw,-Math.PI/2);
  b.entities={};tick();
  assert.equal(controls.forward,false);
  guard.stop();
});

test("critical lava contact finds the closest loaded exit shore",()=>{
  const {b,guard,tick,controls,place}=fixture();guard.start();
  for(let x=-3;x<=3;x++)for(let z=-3;z<=3;z++){
    place(x,64,z,"lava");place(x,63,z,"lava");
  }
  place(0,64,-2,"air"); place(0,63,-2,"stone");
  b.entity.isInLava=true;
  tick();
  assert.equal(guard.status().emergency,"lava");
  assert.equal(controls.forward,true);
  assert.equal(controls.jump,true);
  assert.equal(Math.abs(b.entity.yaw),0);
  guard.stop();
});

test("stalled paths are interrupted without interrupting an active dig",()=>{
  const {b,guard,tick}=fixture();guard.start();
  const goal = b.pathfinder.goal={};
  tick();b.targetDigBlock={};tick(10000);assert.equal(b.pathfinder.goal,goal);
  b.targetDigBlock=null;tick();tick(9010);
  assert.equal(guard.stats().stalls,1);
  assert.equal(b.pathfinder.goal,null);
  guard.stop();
});

test("API success is not a reward: adapt to failures and reward actual resources",async()=>{
  const {b,guard,items}=fixture();guard.start();
  async function fakeSuccess() {
    assert.equal(await guard.beforeStep("wood"),false);
    items.push({name:"dirt",count:1});
    guard.afterStep("wood",{ok:true});
  }
  for (let i=0;i<3;i++) await fakeSuccess();
  assert.equal(guard.status().stalledSteps,3);
  assert.equal(await guard.beforeStep("wood"),true);
  assert.equal(guard.status().pendingRecovery,"sidestep");
  await fakeSuccess();
  assert.deepEqual(guard.stats().experience["wood:sidestep:overworld:plains:open"],{trials:1,wins:0});
  await fakeSuccess();await fakeSuccess();
  assert.equal(await guard.beforeStep("wood"),true);
  assert.equal(guard.status().pendingRecovery,"explore");
  assert.equal(await guard.beforeStep("wood"),false);
  items.push({name:"spruce_log",count:1});
  guard.afterStep("wood",{ok:false});
  assert.deepEqual(guard.stats().experience["wood:explore:overworld:plains:open"],{trials:1,wins:1});
  assert.equal(guard.status().stalledSteps,0);
  assert.equal(guard.stats().improvements,1);
  guard.stop();
});

test("empty noPath success and bounded navigation timeout do not become progress",async()=>{
  const {b,guard}=fixture();guard.start();
  b.pathfinder.goto=async()=>{};
  assert.equal(await guard.navigate(new Vec3(9,64,0),1),false);
  b.pathfinder.goto=g=>{b.pathfinder.goal=g;return new Promise(()=>{});};
  assert.equal(await guard.navigate(new Vec3(9,64,0),1,10),false);
  assert.equal(b.pathfinder.goal,null);
  guard.stop();
});

test("corrupt memory is ignored; useful experience persists without coordinates",t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"recovery-"));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,"experience.json");
  fs.writeFileSync(file,"{broken");
  const m=new RecoveryMemory(file);
  assert.equal(m.counts.size,0);
  m.observe("wood","explore",true);
  m.observe("wood","sidestep",false);
  assert.deepEqual(JSON.parse(fs.readFileSync(file,"utf8")),{
    "wood:explore:unknown:unknown:unknown":{trials:1,wins:1},"wood:sidestep:unknown:unknown:unknown":{trials:1,wins:0}
  });
  const reread=new RecoveryMemory(file);
  assert.ok(reread.score("wood","explore")>reread.score("wood","sidestep"));
  assert.equal(reread.score("iron","explore"),reread.score("iron","sidestep"));
});

test("unsafe food is never selected; ordinary meals preserve golden apples and gear is not downgraded",async()=>{
  const {b,guard,items}=fixture();guard.start();
  items.push(...["chicken","pufferfish","rotten_flesh","poisonous_potato","spider_eye"].map(name=>({name,count:1})));
  assert.equal(chooseFood(items,1,7),null);
  items.push({name:"golden_apple",count:1},{name:"bread",count:1});
  assert.equal(chooseFood(items,16,15).name,"bread");
  assert.equal(chooseFood(items,20,4).name,"golden_apple");
  assert.equal(chooseFood(items,20,19),null);
  b.food=14;
  assert.equal(await guard.beforeStep("wood"),true);
  assert.equal(guard.stats().meals,1);
  items.push({name:"iron_helmet",count:1},{name:"leather_boots",count:1},{name:"shield",count:1});
  b.inventory.slots[8]={name:"diamond_boots",count:1};
  assert.equal(await guard.beforeStep("wood"),false);
  assert.equal(b.inventory.slots[5].name,"iron_helmet");
  assert.equal(b.inventory.slots[8].name,"diamond_boots");
  assert.equal(b.inventory.slots[45].name,"shield");
  guard.stop();
});

test("death is terminal, no leaked listeners or reactivation on later spawn",async()=>{
  const {b,guard,tick}=fixture();guard.start();guard.start();
  assert.equal(b.listenerCount("physicsTick"),1);
  b.emit("death");b.emit("spawn");guard.start();tick();
  assert.equal(guard.status().active,false);
  assert.equal(await guard.beforeStep("wood"),true);
  assert.equal(b.listenerCount("physicsTick"),0);
  assert.equal(b.listenerCount("death"),0);
  assert.equal(b.listenerCount("end"),0);
});

test("long stronghold travel and legitimate use of an eye do not trigger recovery; oscillation does",async()=>{
  const state={stronghold:{inserted:0}};
  const {b,guard,items}=fixture({state});guard.start();
  items.push({name:"ender_eye",count:14});
  for (let i=0;i<8;i++) {
    assert.equal(await guard.beforeStep("stronghold"),false);
    b.entity.position.x+=20;
    guard.afterStep("stronghold",{ok:true});
  }
  assert.equal(guard.status().stalledSteps,0);
  assert.equal(await guard.beforeStep("stronghold"),false);
  items[0].count--;
  state.stronghold.inserted++; // actual phase verifies the frame before incrementing
  guard.afterStep("stronghold",{ok:true});
  assert.equal(guard.status().stalledSteps,0);
  for (let i=0;i<3;i++) {
    assert.equal(await guard.beforeStep("stronghold"),false);
    b.entity.position.x+=i%2===0 ? -20 : 20;
    guard.afterStep("stronghold",{ok:true});
  }
  assert.equal(guard.status().stalledSteps,3);
  assert.equal(await guard.beforeStep("stronghold"),true);
  guard.stop();
});

test("enclosed shaft opens a safe horizontal pocket without excavating its support",async()=>{
  const {b,guard,items,place}=fixture();
  const originalBlockAt=b.blockAt;
  b.blockAt=p=>({...originalBlockAt(p),diggable:true,canHarvest:()=>true});
  b.canSeeBlock=b.canDigBlock=()=>true;
  b.tool.equipForBlock=async()=>{};
  b.dig=async ({position:p})=>{
    assert.ok(p.y>=64);
    place(p.x,p.y,p.z,"air");
    items.push({name:"cobblestone",count:1});
  };
  for (const [x,z] of [[1,0],[0,1],[-1,0],[0,-1]]) {
    place(x,64,z,"stone");place(x,65,z,"stone");
  }
  place(2,64,0,"lava"); // first direction is dangerous
  guard.start();
  assert.equal(await guard.recover("stone"),true);
  assert.equal(b.entity.position.floored().toString(),"(0, 64, 1)");
  assert.deepEqual(guard.stats().experience["stone:pocket:overworld:plains:confined"],{trials:1,wins:1});
  assert.equal(items.length,2);
  guard.stop();
});

test("a failed pickup that changed height does not earn credit or immediately retry the same item",async()=>{
  const {b,guard}=fixture();guard.start();
  b.entities[41]={name:"item",id:41,position:new Vec3(3.2,63,0.2),getDroppedItem:()=>({name:"cobblestone"})};
  b.pathfinder.goto=async()=>{b.entity.position.y-=1;};
  await guard.recover("stone");
  assert.deepEqual(guard.stats().experience["stone:pickup:overworld:plains:open"],{trials:1,wins:0});
  assert.ok(!guard.options("stone").some(o=>o.action==="pickup"));
  guard.stop();
});

test("transfer is opt-in and limited to valid aggregate counts for an exact matching context",t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"hardcore-learning-"));
  const old=process.env.HARDCORE_MEMORY_DIR;
  t.after(()=>{
    if (old===undefined) delete process.env.HARDCORE_MEMORY_DIR;
    else process.env.HARDCORE_MEMORY_DIR=old;
    fs.rmSync(dir,{recursive:true,force:true});
  });
  const ctx="overworld:plains:open";
  delete process.env.HARDCORE_MEMORY_DIR;
  const cold=new RecoveryMemory();
  cold.observe("wood","explore",true,ctx);
  assert.equal(new RecoveryMemory().counts.size,0);

  process.env.HARDCORE_MEMORY_DIR=dir;
  fs.writeFileSync(path.join(dir,"hardcore-recovery.json"),JSON.stringify({"wood:sidestep":{trials:99,wins:99}}));
  const memory=new RecoveryMemory();
  assert.equal(memory.counts.size,0);
  memory.observe("wood","explore",true,ctx);
  memory.observe("wood","sidestep",false,ctx);
  memory.observe("wood","sidestep",true,"overworld:plains:35,64,15");
  memory.observe("wood","sidestep",true,"overworld:server_secret:open");
  const file=path.join(dir,"hardcore-recovery-v2.json");
  assert.deepEqual(JSON.parse(fs.readFileSync(file,"utf8")),{
    "wood:explore:overworld:plains:open":{trials:1,wins:1},
    "wood:sidestep:overworld:plains:open":{trials:1,wins:0}
  });
  const {b,guard}=fixture({memoryPath:undefined});
  guard.start();
  assert.equal(guard.stats().transfer,true);
  assert.equal(guard.options("wood")[0].action,"explore");
  b.game.dimension="the_nether";
  assert.equal(guard.options("wood")[0].action,"sidestep");
  b.game.dimension="overworld"; b.food=6;
  assert.equal(guard.options("wood")[0].action,"sidestep");
  b.food=20;
  const blockAt=b.blockAt;
  b.blockAt=p=>({...blockAt(p),biome:b.registry.biomesByName.desert});
  assert.equal(guard.options("wood")[0].action,"sidestep");
  guard.stop();

  delete process.env.HARDCORE_MEMORY_DIR;
  const isolated=fixture({memoryPath:undefined}).guard;
  assert.equal(isolated.stats().transfer,false);
  assert.deepEqual(isolated.stats().experience,{});
});

test("an interrupted attempt is censored, but a death records failed recovery",async()=>{
  for (const reason of ["death","end"]) {
    const {b,guard}=fixture();guard.start();
    await guard.recover("wood");
    assert.equal(guard.status().pendingRecovery,"sidestep");
    b.emit(reason);
    const outcome=guard.stats().experience["wood:sidestep:overworld:plains:open"];
    assert.deepEqual(outcome,reason==="death" ? {trials:1,wins:0} : undefined);
  }
});

test("food recovery measures the edible pickup in inventory rather than the navigation callback", async()=>{
  const {b,guard,items}=fixture();guard.start();
  b.entities[32]={name:"item",id:32,position:new Vec3(1,64,0),getDroppedItem:()=>({name:"bread"})};
  const go=b.pathfinder.goto.bind(b.pathfinder);
  b.pathfinder.goto=async g=>{
    await go(g);
    items.push({name:"bread",count:3});
    delete b.entities[32];
  };
  assert.equal(await guard.beforeStep("stone"),true);
  assert.equal(guard.stats().forages,1);
  assert.equal(guard.stats().foodGained,15);
  assert.equal(await guard.beforeStep("stone"),false);
  guard.stop();
});

test("real raycast rejects hidden hostiles and disengages when they pass behind terrain",async()=>{
  const {b,guard,place,combat}=fixture();guard.start();
  const Block=makeBlock(b.registry);
  b.world=new WorldSync();
  b.world.getBlock=p=>{
    const point=p.floored();
    const name=b.blockAt(point).name;
    const block=Block.fromStateId(b.registry.blocksByName[name].defaultState,0);
    block.position=point;
    return block;
  };
  const enemy={id:6,name:"zombie",kind:"Hostile mobs",height:1.9,position:new Vec3(4.5,64,0.5)};
  b.entities[6]=enemy;
  place(3,65,0,"stone");
  assert.equal(combat.engage(),false);
  place(3,65,0,"air");
  assert.equal(combat.engage(),true);
  b.pathfinder.goal={entity:enemy};
  place(3,65,0,"stone");
  await combat._tick();
  assert.equal(combat.getStats().lockedId,null);
  assert.equal(b.pathfinder.goal,null);
  guard.stop();
});

test("full hunger bar is not a food supply: collect visible provisions while gathering wood",async()=>{
  const {b,guard,items,tick}=fixture();guard.start();
  const drop=(id,name)=>({name:"item",id,position:new Vec3(1.5,64,0.5),getDroppedItem:()=>({name})});
  b.entities[32]=drop(32,"bread");
  assert.equal(b.food,20);
  assert.equal(await guard.beforeStep("wood"),true);
  assert.equal(guard.stats().forages,1);
  assert.equal(guard.stats().successfulForages,0);
  assert.equal(guard.status().foodPoints,0);
  // The previous item is still visible but on cooldown. Try a new item.
  tick(3100);
  b.entities[33]=drop(33,"beef");
  const go=b.pathfinder.goto.bind(b.pathfinder);
  b.pathfinder.goto=async goal=>{
    await go(goal);
    items.push({name:"beef",count:4});
    delete b.entities[33];
  };
  assert.equal(await guard.beforeStep("wood"),true);
  assert.equal(guard.stats().successfulForages,1);
  assert.equal(guard.status().foodPoints,12);
  assert.equal(guard.stats().foodGained,12);
  assert.equal(await guard.beforeStep("wood"),false);
  guard.stop();
});

test("run06 hunger regression: no edible stock at 16 points requests supply, not a cheap unsafe meal",async()=>{
  const {b,guard,items}=fixture();guard.start();
  items.push({name:"rotten_flesh",count:16},{name:"chicken",count:6});
  b.food=16;
  assert.equal(await guard.beforeStep("iron"),false);
  assert.equal(guard.status().needsFood,true);
  assert.equal(guard.stats().meals,0);
  items.push({name:"bread",count:2});
  assert.equal(await guard.beforeStep("iron"),true);
  assert.equal(guard.stats().meals,1);
  assert.equal(guard.status().needsFood,false);
  guard.stop();
});

test("request a reserve only before committing a portal; do not abandon a partial frame or interfere with water collection",async()=>{
  const state={};
  const {b,guard,items}=fixture({state});guard.start();
  items.push({name:"diamond_pickaxe",count:1},{name:"flint_and_steel",count:1},
    {name:"obsidian",count:9},{name:"rotten_flesh",count:20});
  assert.equal(await guard.beforeStep("portal"),false);
  assert.equal(guard.status().needsFood,false);
  items.push({name:"obsidian",count:1});
  assert.equal(guard.status().needsFood,true);
  assert.equal(guard.status().needsProvisions,true);
  state.frame={};
  assert.equal(guard.status().needsFood,false);
  delete state.frame;
  state.portal=new Vec3(4,64,1);
  assert.equal(guard.status().needsFood,false);
  delete state.portal;
  b.game.dimension="the_nether";
  assert.equal(guard.status().needsFood,false);
  b.game.dimension="overworld";
  items.push({name:"bread",count:3});
  assert.equal(guard.status().foodPoints,15);
  assert.equal(guard.status().needsFood,false);
  guard.stop();
});

test("a stale crop target is rechecked after approach, not broken as a different block",async()=>{
  const {b,guard,place}=fixture();
  const p=new Vec3(2,64,1);
  const at=b.blockAt;
  let digs=0;
  place(2,64,1,"carrots");
  b.findBlocks=()=>[p];
  b.canSeeBlock=b.canDigBlock=()=>true;
  b.blockAt=q=>({...at(q),getProperties:()=>({age:7})});
  b.dig=async()=>{digs++;};
  b.pathfinder.goto=async goal=>{
    b.entity.position=p.clone();
    place(2,64,1,"crafting_table");
  };
  guard.start();
  assert.equal(await guard.beforeStep("wood"),true);
  assert.equal(digs,0);
  assert.equal(guard.stats().successfulForages,0);
  guard.stop();
});

test("a creeper outranks an earlier zombie but the escape still avoids running into that zombie",()=>{
  const {b,guard,controls,tick}=fixture();guard.start();
  b.health=10;
  b.entities={
    a:{name:"zombie",position:new Vec3(2.5,64,0.5)},
    b:{name:"creeper",position:new Vec3(-2,64,0.5)}
  };
  tick();
  assert.equal(guard.status().emergency,"creeper");
  assert.equal(controls.forward,true);
  assert.ok(Math.abs(Math.sin(b.entity.yaw))<0.0001);
  delete b.entities.b;
  b.entities.a.name="piglin_brute";
  tick();
  assert.equal(guard.status().emergency,"piglin_brute");
  assert.equal(b.entity.yaw,Math.PI/2);
  b.entities={};
  tick();
  assert.equal(controls.forward,false);
  guard.stop();
});

test("trapped by a visible creeper: stop digging, face it, hold the offhand shield once, release on clearance",()=>{
  const {b,guard,place,tick,controls,combat}=fixture();guard.start();
  for (const [x,z] of [[1,0],[0,1],[0,-1]]) for(const y of [64,65]) place(x,y,z,"stone");
  const operations=[];
  b.inventory.slots[45]={name:"shield"};
  b.activateItem=off=>operations.push(["shield",off]);
  b.deactivateItem=()=>operations.push(["release"]);
  b.targetDigBlock={};
  b.stopDigging=()=>{b.targetDigBlock=null;};
  b.pathfinder.goal={};
  b.entities={c:{name:"creeper",position:new Vec3(-1.5,64,0.5)}};
  tick();tick();
  assert.equal(guard.status().emergency,"creeper");
  assert.equal(b.pathfinder.goal,null);
  assert.equal(b.targetDigBlock,null);
  assert.equal(b.entity.yaw,Math.PI/2);
  assert.equal(combat.survivalOverride,true);
  assert.ok(!controls.forward);
  assert.equal(guard.stats().shieldHolds,1);
  b.entities={};
  tick();
  assert.deepEqual(operations,[["shield",true],["release"]]);
  assert.equal(combat.survivalOverride,false);
  guard.stop();
});

// Real phase events, simulated inventory; a lost eye, a measured bearing,
// and a verified insert are different outcomes even at the same position.
async function eyeGuardCase(mode, pending=false) {
  const { phaseStronghold } = await import("./hardcore-stronghold.js");
  const state={tracking:true,stronghold:{bearings:Array.from({length:8},(_,x)=>({x,z:0,dx:1,dz:0}))}};
  const {b,guard,items}=fixture({state});
  state.guard=guard;
  b.findBlocks=()=>[];
  b.entity.onGround=true;
  const stack={name:"ender_eye",count:16};
  items.push(stack);
  b.activateItem=()=>{
    stack.count--;
    const e={id:101,name:"eye_of_ender",position:b.entity.position.offset(0,1,0)};
    b.emit("entitySpawn",e);
    if(["bearing","shatter","dive"].includes(mode)) for (const n of [1,2,3]) {
      e.position=mode!=="dive" ? b.entity.position.offset(n*3,1+n,0) : b.entity.position.offset(0,-n,0);
      b.emit("entityMoved",e);
    }
    b.emit("entityGone",e);
    if (mode==="bearing") stack.count++; // inventory already restored on pickup
  };
  guard.start();
  try {
    for(let i=0;i<2;i++) {
      assert.equal(await guard.beforeStep("stronghold"),false);
      guard.afterStep("stronghold",{ok:false});
    }
    if(pending) {
      assert.equal(await guard.recover("stronghold"),true);
      assert.ok(guard.status().pendingRecovery);
    }
    assert.equal(await guard.beforeStep("stronghold"),false);
    const before=guard.status().stalledSteps;
    let r;
    if(mode==="unrelated") { stack.count--; r={ok:true}; }
    else if(mode==="insert") {
      const Block=makeBlock(b.registry),frame=b.registry.blocksByName.end_portal_frame;
      const p=b.entity.position.floored().offset(2,0,0);
      const old=b.blockAt;
      let id=frame.defaultState;
      b.findBlocks=({matching})=>matching.includes(frame.id)?[p]:[];
      b.blockAt=q=>{
        if(!q.floored().equals(p)) return old(q);
        return Object.assign(Block.fromStateId(id,0),{position:p});
      };
      b.world={raycast:()=>b.blockAt(p)};
      b.activateBlock=async()=>{id=frame.minStateId;}; // inventory isn't synced yet
      r=await phaseStronghold(b,b.registry,state);
      assert.equal(state.stronghold.inserted,1);
    } else r=await phaseStronghold(b,b.registry,state);
    guard.afterStep("stronghold",r);
    const out={mode,pending,ok:r.ok,before,after:guard.status().stalledSteps,
      improvements:guard.stats().improvements,eyes:stack.count};
    if (process.env.STRONGHOLD_TRACE==="1") console.log("guard-eye",JSON.stringify(out));
    return out;
  } finally {guard.stop();}
}

test("unobserved eye loss must not reset a stall",async()=>{
  const r=await eyeGuardCase("lost");
  assert.equal(r.ok,false);
  assert.equal(r.before,2);
  assert.equal(r.eyes,15);
  assert.equal(r.after,3);
});

test("unobserved eye loss must not reward a pending recovery",async()=>{
  const r=await eyeGuardCase("lost",true);
  assert.equal(r.ok,false);
  assert.equal(r.improvements,0);
  assert.equal(r.after,1);
});

test("an unrelated successful step plus inventory correction is not eye evidence",async()=>{
  const r=await eyeGuardCase("unrelated");
  assert.equal(r.after,3);
});

for (const mode of ["bearing","shatter","dive","insert"]) {
  test("a confirmed stronghold "+mode+" counts even with a full observation ring or delayed inventory",async()=>{
    for(const pending of [false,true]) {
      const r=await eyeGuardCase(mode,pending);
      assert.equal(r.ok,true);
      assert.equal(r.eyes,["shatter","dive"].includes(mode)?15:16);
      assert.equal(r.after,0);
      assert.equal(r.improvements,pending?1:0);
    }
  });
}

async function archerContact(t, variant) {
  const {b,guard,combat,controls}=fixture(), hits=[];
  const c=b._client=new EventEmitter();
  Object.assign(b,{version:"1.21.1",supportFeature:b.registry.supportFeature,isAlive:true,
    getControlState:()=>false,health:16,world:{raycast:()=>null}});
  const stopDamage=observeMobDamage(b);
  injectEntities(b);
  const registry={id:"minecraft:damage_type",entries:[{key:"minecraft:thorns"},{key:"minecraft:mob_attack"}]};
  if(variant==="duplicateType") registry.entries.unshift({key:"minecraft:mob_attack"});
  if(variant!=="missingRegistry") c.emit("registry_data",registry);
  b.entity.id=7; b.entity.eyeHeight=1.62;
  b.entities[7]=b.entity;
  const mob=b.entities[11]={id:11,name:"zombie",height:1.95,position:new Vec3(.5,64,2.3),isValid:true,uuid:"a"};
  b.entities[12]={id:12,name:"skeleton",height:1.99,position:new Vec3(5.6,64,.5),isValid:true,uuid:"b"};
  const route=new pkgPathfinder.goals.GoalNear(10,64,0,1);
  const packet={entityId:7,sourceTypeId:1,sourceCauseId:12,sourceDirectId:12}; // ID + 1
  c.write=(name,p)=>{ if(name==="use_entity" && p.mouse===1) hits.push(p.target); };
  b.lookAt=async()=>{
    if(variant==="lostDuringAim") delete b.entities[11];
    if(variant==="lateShield") b.inventory.slots[45]={name:"shield"};
    if(variant==="lateGoal") b.pathfinder.setGoal(route);
    if(variant==="lateOverride") combat.setSurvivalOverride(true);
    if(variant==="lateRegistry") c.emit("registry_data",{...registry,entries:[]});
    if(variant==="lateDamage") c.emit("damage_event",{...packet,sourceCauseId:0});
    if(variant==="lateTimeout") t.mock.timers.setTime(Date.now()+300);
  };
  Object.assign(combat.cfg,{autoEngageHostiles:false,engageDistance:6,intervalMs:100,
    jumpCrit:false,strafe:false,eatBelowHealth:0,eatBelowFood:0,fleeAtHealth:0});
  const listeners=c.listenerCount("damage_event");
  combat.start(); guard.start();
  try {
    await new Promise(resolve=>setImmediate(resolve));
    if(variant==="duplicateType") packet.sourceTypeId=0;
    if(variant==="foreignShield") {
      b.inventory.slots[45]={name:"shield"};
      b.activateItem=()=>{b.shieldRaised=true;};
      b.pathfinder.setGoal(route);
    }
    if(variant==="indirect") packet.sourceDirectId=14;
    if(variant==="thorns") packet.sourceTypeId=0;
    if(variant==="absent") packet.sourceCauseId=packet.sourceDirectId=0;
    if(variant==="other") packet.entityId=12;
    if(variant==="creeper") b.entities[12].name="creeper";
    if(variant==="shield") b.inventory.slots[45]={name:"shield"};
    if(variant==="foreign") b.pathfinder.setGoal(route);
    c.emit("damage_event",packet);
    if(variant==="gone") delete b.entities[11];
    if(variant==="reused") b.entities[11]={...mob};
    if(variant==="newUuid") mob.uuid="replaced";
    if(variant==="far") mob.position.z=5;
    if(variant==="hidden") b.world.raycast=(_o,d)=>d.z>0 ? {} : null;
    if(variant==="slab") b.world.raycast=(o,d)=>o.y>65.6 && d.z>0 ? {} : null;
    if(variant==="dead") c.emit("entity_status",{entityId:11,entityStatus:3});
    if(variant==="respawn") b.emit("respawn");
    if(variant==="low") b.health=10;
    if(variant==="override") combat.setSurvivalOverride(true);
    t.mock.timers.tick(100);
    await new Promise(resolve=>setImmediate(resolve));
    if(variant==="foreignShield") assert.equal(b.shieldRaised,true);
    if(["foreign","foreignShield","lateGoal"].includes(variant)) assert.equal(b.pathfinder.goal,route);
    if(["foreign","lateGoal","direct"].includes(variant)) assert.deepEqual(controls,{});
    return {hits,goal:b.pathfinder.goal?.entity?.id,lock:combat.getStats().lockedId};
  } finally {
    guard.stop(); combat.stop(); stopDamage();
    assert.equal(c.listenerCount("damage_event"),listeners);
    assert.equal(c.listenerCount("registry_data"),0);
  }
}

test("1.21.1 direct contact: answer the close attacker instead of chasing a distant archer",async t=>{
  t.mock.timers.enable({apis:["setTimeout","Date"],now:1700000000000});
  assert.deepEqual(await archerContact(t,"direct"),{hits:[11],goal:undefined,lock:12});
});

test("1.21.1 direct contact: retain ordinary selection when evidence is missing or stale",async t=>{
  t.mock.timers.enable({apis:["setTimeout","Date"],now:1700000000000});
  for(const key of ["indirect","thorns","missingRegistry","duplicateType","absent","gone","reused","far","hidden",
                    "newUuid","slab","dead","respawn","low","shield"])
    assert.deepEqual(await archerContact(t,key),{hits:[],goal:12,lock:12},key);
  for(const key of ["other","creeper","override"]) assert.deepEqual((await archerContact(t,key)).hits,[],key);
});

test("1.21.1 direct contact: preserve foreign routes and recheck authority after aiming",async t=>{
  t.mock.timers.enable({apis:["setTimeout","Date"],now:1700000000000});
  for(const key of ["foreign","foreignShield","lateGoal","lateShield","lateDamage","lateOverride","lateTimeout",
                    "lateRegistry","lostDuringAim"])
    assert.deepEqual(await archerContact(t,key),{hits:[],goal:undefined,lock:12},key);
});

async function retreatCase(t,variant) {
  const {b,guard,combat,tick,items}=fixture(), hits=[], goals=[];
  const c=b._client=new EventEmitter();
  Object.assign(b,{version:"1.21.1",supportFeature:b.registry.supportFeature,isAlive:true,
    getControlState:()=>false,health:9,world:{raycast:()=>null},usingHeldItem:false});
  const stop=observeMobDamage(b);
  injectEntities(b);
  c.emit("registry_data",{id:"minecraft:damage_type",entries:[{key:"minecraft:mob_attack"}]});
  b.entity.id=7; b.entity.eyeHeight=1.62; b.entities[7]=b.entity;
  const spawn=(id,x,z,name="zombie")=>b.entities[id]={id,name,uuid:"actor"+id,isValid:true,
    height:1.95,position:new Vec3(x,64,z)};
  const mob=spawn(11,.5,-1.3);
  const hurt=id=>c.emit("damage_event",{entityId:7,sourceTypeId:0,sourceCauseId:id+1,sourceDirectId:id+1});
  b.pathfinder.setGoal=g=>{b.pathfinder.goal=g; if(g?.entity) goals.push(g.entity.id);};
  c.write=(name,p)=>{if(name==="use_entity" && p.mouse===1) hits.push(p.target);};
  b.activateItem=off=>{b.usingHeldItem=off;};
  b.deactivateItem=()=>{b.usingHeldItem=false;};
  b.lookAt=async()=>{
    if(variant==="dead") c.emit("entity_status",{entityId:11,entityStatus:3});
    if(variant==="handoff") {combat.setSurvivalOverride(true);combat.setSurvivalOverride(false);}
  };
  Object.assign(combat.cfg,{autoEngageHostiles:false,engageDistance:6,intervalMs:100,
    jumpCrit:false,strafe:false,eatBelowHealth:0,eatBelowFood:0,fleeAtHealth:0});
  if(variant==="shield") {spawn(12,5.6,.5,"skeleton"); b.inventory.slots[45]={name:"shield"};}
  const transfer=variant.startsWith("transfer"), moves=[], uses=[];
  let frame=0;
  if(transfer) {
    spawn(12,5.6,.5,"skeleton");
    items.push({name:"shield",count:1});
    if(variant==="transferEquippedTotem") b.inventory.slots[45]={name:"totem_of_undying",count:1};
    b.equip=async(item,dest)=>{
      assert.equal(dest,"off-hand");
      moves.push(frame);
      if(variant!=="transferDeny") b.inventory.slots[45]=items.pop(); // prediction
    };
    b.activateItem=off=>{uses.push(frame);b.usingHeldItem=off;};
  }
  combat.start(); guard.start();
  try {
    await new Promise(resolve=>setImmediate(resolve));
    hurt(11); tick();
    assert.equal(guard.status().emergency,"zombie");
    b.entity.position.z=3.9; tick(); // runway exit, outside guard radius
    assert.equal(guard.status().emergency,null);
    const route=new pkgPathfinder.goals.GoalNear(10,64,0,1);
    if(variant==="route") b.pathfinder.setGoal(route);
    if(["close","dead","handoff","fresh"].includes(variant)) {
      b.health=16;
      if(variant==="fresh") {spawn(21,.5,2.1); hurt(21);}
      else mob.position.z=2.1;
    }
    const step=async()=>{t.mock.timers.tick(100);await new Promise(resolve=>setImmediate(resolve));};
    if(transfer) {
      for(frame=1;frame<=20;frame++) {
        // Late correction with an empty main hand: usingHeldItem stays set.
        if(frame===moves.at(-1)+2 && b.inventory.slots[45] &&
            (moves.length===1 || variant==="transferExternal")) {
          items.push(b.inventory.slots[45]); b.inventory.slots[45]=null;
        }
        if(frame===14 && variant==="transferExternal") {
          items.pop(); b.inventory.slots[45]={name:"shield",count:1};
        }
        if(frame===3 && variant==="transferTotem") b.inventory.slots[45]={name:"totem_of_undying",count:1};
        if(frame===3 && variant==="transferBread") b.inventory.slots[45]={name:"bread",count:1};
        if(frame===3 && variant==="transferGone") delete b.entities[12];
        if(frame===3 && variant==="transferWindow") b.currentWindow={};
        if(frame===5 && variant==="transferWindow") b.currentWindow=null;
        if(frame===3 && variant==="transferDig") b.targetDigBlock={};
        if(frame===5 && variant==="transferDig") b.targetDigBlock=null;
        await step();
        if(frame===3 && variant==="transferGone") break; // no stale use after losing the target
        if(!b.currentWindow && !b.targetDigBlock) await guard.gear(); // cannot bypass the retry cap
      }
      return {moves,uses,using:b.usingHeldItem};
    }
    await step();
    if(variant==="route") assert.equal(b.pathfinder.goal,route);
    if(variant==="shield") {
      assert.equal(b.usingHeldItem,true);
      t.mock.timers.setTime(Date.now()+17000); await step();
      assert.equal(b.usingHeldItem,false);
    }
    if(variant==="quiet") {c.emit("entity_status",{entityId:7,entityStatus:2}); await step();}
    return {hits,goals,lock:combat.getStats().lockedId};
  } finally {guard.stop();combat.stop();stop();}
}

test("committed retreat retires both automatic pursuit sources and respects a new route",async t=>{
  t.mock.timers.enable({apis:["setTimeout","Date"],now:1700000000000});
  for(const key of ["quiet","route","shield"])
    assert.deepEqual(await retreatCase(t,key),{hits:[],goals:[],lock:null},key);
});

test("committed retreat retains only valid close defense and accepts fresh aggression",async t=>{
  t.mock.timers.enable({apis:["setTimeout","Date"],now:1700000000000});
  for(const key of ["dead","handoff"])
    assert.deepEqual(await retreatCase(t,key),{hits:[],goals:[],lock:null},key);
  assert.deepEqual(await retreatCase(t,"close"),{hits:[11],goals:[],lock:null});
  assert.deepEqual(await retreatCase(t,"fresh"),{hits:[21],goals:[],lock:21});
});

test("retreat shield: bounded transfers, late rollback and an already equipped replacement",async t=>{
  t.mock.timers.enable({apis:["setTimeout","Date"],now:1700000000000});
  assert.deepEqual(await retreatCase(t,"transferDeny"),{moves:[1,6],uses:[],using:false});
  assert.deepEqual(await retreatCase(t,"transferOnce"),{moves:[1,6],uses:[2,7],using:true});
  assert.deepEqual(await retreatCase(t,"transferExternal"),{moves:[1,6],uses:[2,7,14],using:true});
  assert.deepEqual(await retreatCase(t,"transferGone"),{moves:[1],uses:[2],using:false});
  assert.deepEqual(await retreatCase(t,"transferEquippedTotem"),{moves:[],uses:[],using:false});
  assert.deepEqual(await retreatCase(t,"transferTotem"),{moves:[1],uses:[2],using:false});
  assert.deepEqual(await retreatCase(t,"transferBread"),{moves:[1],uses:[2],using:true}); // not ours
  for(const key of ["transferWindow","transferDig"])
    assert.deepEqual(await retreatCase(t,key),{moves:[1,6],uses:[2,7],using:true},key);
});
