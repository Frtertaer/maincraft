import test from "node:test";
import { prepareDigFixture } from "./hardcore-dig-fixture.mjs";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import minecraftData from "minecraft-data";
import minecraftProtocol from "minecraft-protocol";
import { Vec3 } from "vec3";
import WorldSync from "prismarine-world/src/worldsync.js";
import makeBlock from "prismarine-block";
import { countItem, planNext, detectPhase, progressionStep } from "./progression.js";
import { observeLanding, observeRun, verifiedClear } from "./hardcore-evidence.js";
import { tunnel, station } from "./hardcore-overworld.js";
import { framePlan, phasePortal } from "./hardcore-portal.js";
import { phaseEyes } from "./hardcore-nether.js";
import { visible, mine } from "./hardcore-primitives.js";

const data=minecraftData("1.21.1"),Block=makeBlock(data);
function fixture(items={},dimension="overworld") {
  const b=new EventEmitter(), terrain=new Map(),digs=[],writes=[];
  prepareDigFixture(b);
  const set=(p,name)=>terrain.set(p.floored().toString(),name);
  const at=p=>{
    const pt=p.floored();
    const name=terrain.get(pt.toString())??(pt.y===63?"grass_block":pt.y<63?"dirt":"air");
    const block=Block.fromStateId(data.blocksByName[name].defaultState,0);
    block.position=pt;
    return block;
  };
  Object.assign(b,{
    _client:Object.assign(new EventEmitter(),{write:(name,payload)=>writes.push({name,payload})}),
    username:"OpusBot",entity:{position:new Vec3(0.5,64,0.5),eyeHeight:1.62},entities:{},
    game:{dimension,gameMode:"survival"},inventory:{items:()=>Object.entries(items)
      .filter(([,n])=>n>0).map(([name,count])=>({name,count,type:data.itemsByName[name]?.id}))},
    health:20,food:20,world:new WorldSync(),blockAt:at,
    findBlocks:({matching})=>[...terrain].flatMap(([key,name])=>{
      if (!matching.includes(data.blocksByName[name].id)) return [];
      const [x,y,z]=key.slice(1,-1).split(", ").map(Number);
      return [new Vec3(x,y,z)];
    }),
    tool:{equipForBlock:async()=>{}},dig:async block=>{digs.push(block);set(block.position,"air");},
    equip:async item=>{b.heldItem=item;},
    placeBlock:async (ref,dir)=>{
      if (!items[b.heldItem.name]) throw Error("placing unavailable item");
      set(ref.position.plus(dir),b.heldItem.name);
      items[b.heldItem.name]--;
    },
    activateBlock:async ref=>{for(const z of [0,1]) for(const y of [1,2,3]) set(ref.position.offset(0,y,z),"nether_portal");},
    pathfinder:{setGoal(g){
      if (!g) return;
      b.entity.position=new Vec3(g.x+0.5,g.y,g.z+0.5);
      queueMicrotask(()=>b.emit("goal_reached"));
    }}
  });
  b.world.getBlock=at;
  return {b,items,digs,writes,set};
}

function liveEvidence() {
  const {b,writes}=fixture();
  const proof=observeRun(b);
  b._client.emit("login",{isHardcore:true,worldState:{gamemode:"survival"}});
  b._client.emit("difficulty",{difficulty:3});
  b.game.dimension="the_end";b.emit("game");
  return {b,writes,proof};
}
const kill=({b},reset=false)=>b._client.emit("advancements",{
  reset,progressMapping:[{key:"minecraft:end/kill_dragon",value:[{criterionIdentifier:"killed_dragon",criterionProgress:BigInt(Date.now())}]}]});
const credits=({b})=>b._client.emit("game_state_change",{reason:4,gameMode:0});

// Unframed 1.21.1 PLAY: 0x22, WIN_GAME byte, parameter float. The pinned
// Paper 133 ServerPlayer.showEndCredits sends 0.0F, not the legacy 1.0F.
test("credits: exact 1.21.1 win packet after the personal criterion; no outbound command",()=>{
  const read=minecraftProtocol.createDeserializer({state:"play",isServer:false,version:"1.21.1"});
  for(const [hex,expected] of [["220400000000",true],["22043f800000",false],["220480000000",false],["22047fc00000",false]]) {
    const {name,params}=read.parsePacketBuffer(Buffer.from(hex,"hex")).data;
    const t=liveEvidence();
    kill(t);
    t.b._client.emit(name,params);
    assert.equal(verifiedClear(t.proof),expected,hex);
    assert.equal(t.writes.length,0);
  }
  const t=liveEvidence();
  kill(t);
  t.b._client.emit("game_state_change",{reason:"win_game",gameMode:0});
  assert.equal(verifiedClear(t.proof),false);
});

test("no dragon loaded is not a win; require live kill and subsequent credits",()=>{
  const t=liveEvidence();
  assert.equal(detectPhase(t.b,{proof:t.proof}),"dragon");
  assert.equal(verifiedClear(t.proof),false);
  kill(t);
  assert.equal(verifiedClear(t.proof),false);
  assert.equal(planNext(t.b,{proof:t.proof}).need,"return portal");
  credits(t);
  assert.equal(verifiedClear(t.proof),true);
  assert.equal(detectPhase(t.b,{proof:t.proof}),"clear");
});

test("isolated credits, existing advancement, death or another player disqualify",()=>{
  for (const event of [credits,t=>kill(t,true),t=>t.b.emit("death"),t=>t.b.emit("playerJoined",{username:"not_bot"})]) {
    const t=liveEvidence();
    event(t);kill(t);credits(t);
    assert.ok(t.proof.invalid);
    assert.equal(verifiedClear(t.proof),false);
  }
});

test("fresh vanilla criterion, one login, matching identity and no death are mandatory",()=>{
  for (const bad of [
    t=>t.b._client.emit("login",{isHardcore:true,worldState:{gamemode:"survival"}}),
    t=>{ t.b._client.uuid="self";t.b.emit("playerJoined",{username:t.b.username,uuid:"other"}); },
    t=>t.b._client.emit("update_health",{health:0}),
    t=>{ t.b.entity.id=5;t.b._client.emit("death_combat_event",{playerId:5}); },
    ...[{criterionIdentifier:"other"},{criterionProgress:1n}].map(edit=>t=>
      t.b._client.emit("advancements",{reset:false,progressMapping:[{key:"minecraft:end/kill_dragon",
        value:[{criterionIdentifier:"killed_dragon",criterionProgress:BigInt(Date.now()),...edit}]}]}))
  ]) {
    const t=liveEvidence();
    bad(t);kill(t);credits(t);
    assert.ok(t.proof.invalid);
    assert.equal(verifiedClear(t.proof),false);
  }
  const t=liveEvidence();
  t.b.entity.id=5;
  t.b._client.emit("death_combat_event",{playerId:5});
  t.b._client.emit("update_health",{health:0});
  t.b.emit("death");
  assert.equal(t.proof.deaths,1);
});

test("non-hardcore or non-hard difficulty cannot clear",()=>{
  const t=liveEvidence();
  t.b._client.emit("login",{isHardcore:false,worldState:{gamemode:"creative"}});
  t.b._client.emit("difficulty",{difficulty:2});kill(t);credits(t);
  assert.equal(verifiedClear(t.proof),false);
});

test("no command packet reaches the server, normal walking passes",()=>{
  const t=liveEvidence();
  t.b._client.write("position",{});
  for (const name of ["chat","chat_message","chat_command","chat_command_signed","update_command_block"])
    t.b._client.write(name,{});
  assert.deepEqual(t.writes,[{name:"position",payload:{}}]);
  assert.equal(t.proof.commandsBlocked,5);
  assert.ok(t.proof.invalid);
});

test("exact item IDs and observation-driven transitions",()=>{
  const {b,items}=fixture({crying_obsidian:10,flint_and_steel:1,diamond_sword:1});
  assert.equal(countItem(b,"obsidian"),0);assert.equal(countItem(b,"flint"),0);
  assert.equal(countItem(b,"diamond"),0);assert.equal(detectPhase(b),"wood");
  items.wooden_pickaxe=1;assert.equal(detectPhase(b),"stone");
  items.stone_pickaxe=1;assert.equal(detectPhase(b),"iron");
  items.iron_pickaxe=1;items.diamond=3;assert.equal(detectPhase(b),"diamond");
  items.diamond_pickaxe=1;assert.equal(detectPhase(b),"portal");
  items.obsidian=10;assert.equal(detectPhase(b),"portal");
  b.game.dimension="the_nether";items.blaze_powder=7;
  assert.equal(planNext(b).amount,5);assert.equal(detectPhase(b),"blaze");
  items.blaze_rod=5;assert.equal(detectPhase(b),"nether");
  b.game.dimension="overworld";assert.equal(detectPhase(b),"pearls");
  items.ender_pearl=16;assert.equal(detectPhase(b),"eyes");
  items.ender_eye=16;assert.equal(detectPhase(b),"stronghold");
  items.ender_eye=10;assert.equal(detectPhase(b,{tracking:true}),"stronghold");
  assert.equal(detectPhase(b,{tracking:false,eyesNeeded:12}),"eyes");
});

test("the first emergency preempts every task, including crafting",async()=>{
  const {b}=fixture();
  const r=await progressionStep(b,data,{guard:{status:()=>({emergency:"lava"})}});
  assert.equal(r.phase,"interrupt");
});

test("real raycast reaches the adjacent floor; a staircase never digs its support",async()=>{
  const {b,digs}=fixture();
  assert.equal(visible(b,b.blockAt(new Vec3(1,63,0))),true);
  assert.equal(visible(b,b.blockAt(new Vec3(1,62,0))),false);
  assert.equal((await mine(b,data,b.blockAt(new Vec3(0,63,0)))).ok,false);
  const state={};
  for (let i=0;i<2;i++) assert.equal((await tunnel(b,data,state,16)).ok,true);
  assert.equal(b.entity.position.y,62);
  assert.equal(digs.length,3);
  assert.ok(digs.every(x=>x.position.x>0));
});

test("no adjacent landing over liquid is dug",async()=>{
  const {b,set,digs}=fixture();
  for (const [x,z] of [[1,0],[-1,0],[0,1],[0,-1]]) set(new Vec3(x,62,z),"lava");
  assert.equal((await tunnel(b,data,{},16)).ok,false);
  assert.equal(digs.length,0);
});

test("station placement verifies a real support and a visible table",async()=>{
  const {b}=fixture({crafting_table:1});
  const r=await station(b,data,"crafting_table");
  assert.equal(r.ok,true);
  assert.equal(r.block.name,"crafting_table");
  assert.equal(visible(b,r.block),true);
});

test("portal: ten obsidian, three ordinary supports, no imaginary transition",async()=>{
  const {b,items}=fixture({obsidian:10,cobblestone:3,flint_and_steel:1});
  const state={};
  assert.equal(framePlan().filter(x=>x.item==="obsidian").length,10);
  const r=await phasePortal(b,data,state);
  assert.equal(r.ok,true,r.message);
  assert.equal(items.obsidian,0);
  assert.equal(items.cobblestone,0);
  assert.equal(b.blockAt(state.portal).name,"nether_portal");
  assert.equal(detectPhase(b,state),"portal");
});

test("remaining rods become real powder before eyes; no stale material loop",async()=>{
  const {b,items}=fixture({blaze_rod:1,ender_pearl:2,ender_eye:14});
  b.recipesFor=(id)=>[{result:{id,count:id===data.itemsByName.blaze_powder.id?2:1}}];
  b.craft=async(recipe,reps)=>{
    const name=data.items[recipe.result.id].name;
    if (name==="blaze_powder") items.blaze_rod-=reps;
    else {items.blaze_powder-=reps;items.ender_pearl-=reps;}
    items[name]=(items[name]||0)+recipe.result.count*reps;
  };
  assert.equal((await phaseEyes(b,data,{})).ok,true);
  assert.equal(items.blaze_powder,2);assert.equal(items.blaze_rod,0);
  assert.equal((await phaseEyes(b,data,{})).ok,true);
  assert.equal(items.ender_eye,16);assert.equal(items.ender_pearl,0);
});

test("visible mob telemetry is passive, sampled once and excludes walls and rear view",async()=>{
  const {observeEncounters}=await import("./hardcore-evidence.js");
  const {b,set,writes}=fixture();
  b.entity.yaw=b.entity.pitch=0;
  b.entities={1:{name:"cow",position:new Vec3(0.5,64,-4)},2:{name:"zombie",position:new Vec3(0.5,64,3)}};
  const seen=observeEncounters(b,data);
  set(new Vec3(0,65,-2),"stone");
  seen.sample();assert.equal(Object.keys(seen.counts).length,0);
  set(new Vec3(0,65,-2),"air");
  seen.sample();seen.sample();
  assert.deepEqual({...seen.counts},{"overworld:cow":1});
  assert.equal(writes.length,0);
  seen.stop();assert.equal(b.listenerCount("physicsTick"),0);
});

test("broken pick reuses stone and surviving tools without returning to wood",async()=>{
  const {stoneBudget}=await import("./hardcore-overworld.js");
  const {b,items}=fixture({cobblestone:3,stick:2,stone_axe:1,stone_sword:1,furnace:1});
  assert.equal(detectPhase(b),"stone");
  assert.deepEqual(stoneBudget(b),{rocks:3,handles:2,extras:[]});
  items.cobblestone=0;assert.equal(detectPhase(b),"wood");
});

test("two closed crafting menus with zero actual items relocate the same table, not a third retry",async()=>{
  const {craft,tableRejected}=await import("./hardcore-primitives.js");
  const {b,items,set}=fixture({crafting_table:1,stick:2,cobblestone:3});
  const oldSite=new Vec3(1,65,0);
  set(oldSite.offset(0,-1,0),"stone");
  const first=await station(b,data,"crafting_table");
  assert.ok(first.block.position.equals(oldSite));
  const history=[],events=[];
  const dig=b.dig;
  b.dig=async block=>{
    assert.equal(block.name,"crafting_table");
    await dig(block);
    items.crafting_table++;
  };
  b.on("hardcoreCraft",event=>events.push(event));
  b.recipesFor=(id,metadata,count,table)=>table?[{result:{id,count:1}}]:[];
  b.craft=async(recipe,reps,table)=>{
    history.push(table.position);
    b.currentWindow={type:"minecraft:crafting",id:history.length};
    b.emit("windowOpen",b.currentWindow);
    // Simulate even a positive slot notification not surviving inventory sync.
    b._client.emit("set_slot",{windowId:history.length,slot:0,item:{itemId:recipe.result.id}});
    b.currentWindow=null;
    if (!table.position.equals(oldSite)) items.stone_pickaxe=1;
  };
  for (let i=0;i<2;i++) {
    assert.equal((await craft(b,data,"stone_pickaxe")).ok,false);
    assert.equal(tableRejected(b,oldSite),i===1);
  }
  const replacement=await station(b,data,"crafting_table");
  assert.equal(replacement.ok,true);
  assert.notDeepEqual(replacement.block.position,oldSite);
  assert.equal(b.blockAt(oldSite).name,"air");
  assert.equal((await craft(b,data,"stone_pickaxe")).ok,true);
  assert.deepEqual(history,[oldSite,oldSite,replacement.block.position]);
  assert.deepEqual(events.map(x=>x.changeStation),[false,true,false]);
  assert.equal(items.crafting_table,0);
  assert.equal(b.listenerCount("windowOpen"),0);
  assert.equal(b._client.listenerCount("set_slot"),0);
  assert.equal(tableRejected(fixture().b,oldSite),false);
});

test("iron survey turns after 16 dry advances, alternates sides and never walks its own loop",async()=>{
  const {phaseIron}=await import("./hardcore-overworld.js");
  const {b,set,items}=fixture({stone_pickaxe:1});
  b.entity.position=new Vec3(0.5,16,0.5);
  set(new Vec3(0,16,0),"air");set(new Vec3(0,17,0),"air");
  const state={},visited=new Set(["(0, 16, 0)"]),turns=[];
  for (let step=1;step<=81;step++) {
    if (step===12) {items.coal=3;items.cobblestone=100;}
    const r=await phaseIron(b,data,state);
    assert.ok(r.ok,r.message);
    const pos=b.entity.position.floored().toString();
    assert.equal(visited.has(pos),false,pos);
    visited.add(pos);
    if (r.message.includes("branch=")) turns.push([step,state.tunnelDir]);
    assert.equal(state.ironSurvey.dry,step);
  }
  assert.deepEqual(turns,[[17,1],[33,0],[49,1],[65,0],[81,1]]);
  assert.ok(state.ironSurvey.recent.length<=64);
});

test("unsafe branch and failed travel do not earn iron; confirmed iron stock resets the counter",async()=>{
  const {phaseIron}=await import("./hardcore-overworld.js");
  const {b,set,items}=fixture({stone_pickaxe:1});
  b.entity.position=new Vec3(0.5,16,0.5);
  set(new Vec3(0,16,0),"air");set(new Vec3(0,17,0),"air");
  const state={};
  for(let i=0;i<16;i++) await phaseIron(b,data,state);
  for(const [x,z] of [[1,0],[0,1],[0,-1]]) set(new Vec3(16+x,15,z),"lava");
  assert.equal((await phaseIron(b,data,state)).ok,false);
  assert.equal(state.ironSurvey.dry,16);
  set(new Vec3(16,15,-1),"dirt");
  const move=b.pathfinder.setGoal;
  b.pathfinder.setGoal=g=>{if(g)queueMicrotask(()=>b.emit("goal_reached"));};
  assert.equal((await phaseIron(b,data,state)).ok,false);
  assert.equal(state.ironSurvey.dry,16);
  b.pathfinder.setGoal=move;
  await phaseIron(b,data,state);
  assert.equal(state.tunnelDir,3);
  assert.equal(state.ironSurvey.dry,17);
  items.raw_iron=1;
  await phaseIron(b,data,state);
  assert.equal(state.ironSurvey.dry,1);
  assert.equal(state.ironSurvey.best,1);
  items.raw_iron=0;await phaseIron(b,data,state);
  items.raw_iron=1;await phaseIron(b,data,state);
  assert.equal(state.ironSurvey.dry,3);
});

// Real phase dispatcher and smelt action, simulated player inventory and
// furnace. The fixture records only items actually transferred by the bot.
function ironTrial(overrides={}) {
  const trial=fixture({raw_iron:5,coal:4,stick:3,jungle_planks:1,crafting_table:1,furnace:1,...overrides});
  const {b,items}=trial;
  const transfers=[];
  let output=null;
  b.openFurnace=async block=>{
    assert.equal(block.name,"furnace");
    return {
      inputItem:()=>null,fuelItem:()=>null,outputItem:()=>output,close(){},
      putFuel:async(type,metadata,count)=>{
        const name=data.items[type].name;
        assert.ok(items[name]>=count);
        items[name]-=count;transfers.push([name,count]);
      },
      putInput:async(type,metadata,count)=>{
        const name=data.items[type].name;
        assert.ok(items[name]>=count);
        items[name]-=count;transfers.push([name,count]);
        output={name:"iron_ingot",count};
      },
      takeOutput:async()=>{
        const ready=output;output=null;
        items.iron_ingot=(items.iron_ingot||0)+ready.count;
        return ready;
      }
    };
  };
  b.recipesFor=(id,metadata,count,table)=>table?[{result:{id,count:1}}]:[];
  b.craft=async(recipe,reps,table)=>{
    assert.equal(table.name,"crafting_table");
    const name=data.items[recipe.result.id].name;
    assert.equal(name,"iron_pickaxe");
    assert.ok(items.iron_ingot>=3 && items.stick>=2);
    items.iron_ingot-=3;items.stick-=2;items.iron_pickaxe=1;
    transfers.push([name,1]);
  };
  b.tool.equipForBlock=async()=>{b.heldItem=b.inventory.items().find(i=>i.name==="iron_pickaxe");};
  const dig=b.dig;
  b.dig=async block=>{await dig(block);items[block.name]=(items[block.name]||0)+1;};
  return {...trial,transfers};
}

test("five raw iron, broken stone pick and three sticks: smelt three, upgrade, defer bucket",async()=>{
  const {b,items,transfers}=ironTrial();
  const state={};
  assert.equal(detectPhase(b,state),"iron");
  const smelt=await progressionStep(b,data,state);
  assert.equal(smelt.milestone,"IRON_SMELT",smelt.message);
  assert.deepEqual(transfers,[["coal",1],["raw_iron",3]]);
  assert.equal(items.raw_iron,2);
  const upgrade=await progressionStep(b,data,state);
  assert.equal(upgrade.milestone,"IRON_GEAR",upgrade.message);
  assert.equal(items.iron_pickaxe,1);
  assert.equal(items.bucket,undefined);assert.equal(items.stick,1);
  assert.equal(items.crafting_table,1);assert.equal(items.furnace,1);
  assert.equal(detectPhase(b,state),"diamond");
});

test("one ingot and two raw outrank replacement stone tools; smelt only the shortfall",async()=>{
  const {b,items,transfers}=ironTrial({raw_iron:2,iron_ingot:1,stone_pickaxe:1});
  assert.equal((await progressionStep(b,data,{})).milestone,"IRON_SMELT");
  assert.deepEqual(transfers,[["coal",1],["raw_iron",2]]);
  assert.equal(items.iron_ingot,3);
});

test("with no safe fuel, preserve sticks and ore rather than claiming a smelt",async()=>{
  const {b,items,transfers}=ironTrial({raw_iron:3,stick:6,coal:0,jungle_planks:0});
  const r=await progressionStep(b,data,{});
  assert.notEqual(r.milestone,"IRON_SMELT");
  assert.deepEqual(transfers,[]);
  assert.equal(items.raw_iron,3);
  assert.equal(items.stick,6);
});

// No live server: actual client guard, dispatcher, 1.21.1 geometry and
// pathfinder A* over stairs dug by the skill. Only final movement is mocked.
async function emptyMine(setup=()=>{}) {
  const {HardcoreSurvival}=await import("./hardcore-survival.js");
  const {default:{Movements}}=await import("mineflayer-pathfinder");
  const {default:AStar}=await import("mineflayer-pathfinder/lib/astar.js");
  const {default:Move}=await import("mineflayer-pathfinder/lib/move.js");
  const t=fixture({stone_pickaxe:1,cobblestone:10,furnace:1,stone_axe:1,stone_sword:1});
  setup(t);
  const {b}=t;
  b.registry=data;b.inventory.slots=[];b.entity.yaw=0;b.game.minY=-64;
  const m=b.pathfinder.movements=new Movements(b);
  let now=100;
  const guard=new HardcoreSurvival({bot:b,memoryPath:null,now:()=>now});
  const state={guard};
  guard.start();
  for(let i=0;i<18;i++) {
    assert.equal(await guard.beforeStep(detectPhase(b,state)),false);
    const r=await progressionStep(b,data,state);
    guard.afterStep(detectPhase(b,state),r);
    assert.ok(r.ok,r.message);
  }
  assert.equal(b.entity.position.y,46);
  const legs=[];
  b.pathfinder.setGoal=g=>{
    if (!g) return;
    const here=b.entity.position.floored();
    const start=new Move(here.x,here.y,here.z,m.countScaffoldingItems(),0);
    const plan=new AStar(start,m,g,1000,1000,24).compute();
    legs.push({sprint:m.allowSprinting,dig:m.canDig,blocks:start.remainingBlocks,
      route:plan.path,goal:new Vec3(g.x,g.y,g.z),status:plan.status});
    if (plan.status==="success") {
      b.entity.position=new Vec3(g.x+0.5,g.y,g.z+0.5);
      queueMicrotask(()=>b.emit("goal_reached"));
    } else queueMicrotask(()=>b.emit("path_update",plan));
  };
  return {...t,state,guard,m,legs,tick:ms=>{now+=ms;}};
}

test("no food at 16/20 preempts tunnelling and walks the recorded staircase without digging or sprinting",async()=>{
  const {b,state,guard,digs,m,legs,items,tick}=await emptyMine();
  const before=digs.length;
  b.food=16;
  for(let i=0;i<3;i++) {
    assert.equal(await guard.beforeStep("iron"),false);
    const step=await progressionStep(b,data,state);
    assert.ok(step.ok,step.message);
    assert.match(step.message,/mine return for food/);
    guard.afterStep("iron",step);
    tick(3500);
    assert.equal(m.canDig,true);
    assert.equal(m.allowSprinting,true);
    assert.equal(m.countScaffoldingItems(),10);
  }
  assert.equal(digs.length,before);
  assert.deepEqual(legs.map(l=>l.goal.y),[54,62,64]);
  for(const leg of legs) {
    assert.equal(leg.sprint,false);assert.equal(leg.dig,false);assert.equal(leg.blocks,0);
    assert.ok(leg.route.every(x=>!x.toBreak.length && !x.toPlace.length && !x.parkour));
  }
  assert.equal((await progressionStep(b,data,state)).message.startsWith("search for visible food:"),true);
  assert.equal(digs.length,before);
  items.bread=1;b.consume=async()=>{b.food=20;items.bread=0;};
  assert.equal(await guard.beforeStep("iron"),true);
  assert.equal(guard.stats().meals,1);
  assert.equal(guard.status().needsFood,false);
  guard.stop();
});

test("broken pick with no sticks at food 17 returns for trees, not a tunnel sprint",async()=>{
  const {b,state,guard,items,digs,legs}=await emptyMine();
  b.food=17;
  items.stone_pickaxe=0;
  const before=digs.length;
  const r=await progressionStep(b,data,state);
  assert.equal(r.phase,"stone");assert.ok(r.ok,r.message);
  assert.match(r.message,/mine return for trees/);
  assert.equal(legs[0].sprint,false);
  assert.equal(b.entity.position.y,54);
  assert.equal(digs.length,before);
  guard.stop();
});

test("blocked return never consumes a breadcrumb or targets lava; movement restrictions are restored",async()=>{
  const {b,state,guard,digs,set,m,legs}=await emptyMine();
  b.food=0;
  const before=digs.length, trail=state.mineTrail.slice();
  set(trail.at(-8).offset(0,-1,0),"lava");
  set(trail.at(-1).offset(0,1,0),"stone");
  const first=await progressionStep(b,data,state);
  assert.equal(first.ok,false);assert.equal(legs[0].status,"noPath");
  assert.notDeepEqual(legs[0].goal,trail.at(-8));
  assert.deepEqual(state.mineTrail,trail);
  assert.equal(m.allowSprinting,true);
  assert.equal(m.canDig,true);
  assert.equal((await progressionStep(b,data,state)).ok,false);
  assert.notDeepEqual(legs[0].goal,legs[1].goal);
  assert.deepEqual(state.mineTrail,trail);
  assert.equal(digs.length,before);
  guard.stop();
});

// No live server. Normal iron-pick dispatcher, guard and 1.21.1 A*.
// Only movement to the goal and block changes are simulated.
async function hungryAfterIron() {
  const t=await emptyMine(), {b,guard,items,state}=t;
  b.entity.effects={};b.entity.onGround=true;b.food=16;
  b.pathfinder.bestHarvestTool=()=>null;
  items.iron_pickaxe=1;
  const step=async()=>{
    assert.equal(detectPhase(b,state),"diamond");
    assert.equal(await guard.beforeStep("diamond"),false);
    const r=await progressionStep(b,data,state);
    guard.afterStep("diamond",r);
    return r;
  };
  return {...t,step};
}

test("dry retreat: dry destination across a flooded stair is not a dry route",async()=>{
  const {b,state,guard,digs,m,legs,set,step}=await hungryAfterIron();
  try {
    const trail=state.mineTrail.slice(),start=b.entity.position.clone(),dug=digs.length;
    const flooded=trail.slice(-6,-2),avoided=m.blocksToAvoid,ids=new Set(avoided);
    const flood=name=>{
      for(const p of flooded) for(const dy of [0,1]) set(p.offset(0,dy,0),name);
    };
    flood("water");
    const r=await step(), first=legs[0];
    const submerged=first.route.filter(p=>flooded.some(q=>q.equals(p))).length;
    console.log("offline flooded stair",JSON.stringify({
      phase:r.phase,route:first.status,submerged,ok:r.ok,spent:trail.length-state.mineTrail.length}));
    assert.equal(first.status,"noPath");
    assert.equal(r.ok,false);assert.ok(!r.trailStep && !r.milestone);
    assert.deepEqual(b.entity.position,start);assert.deepEqual(state.mineTrail,trail);
    assert.equal(m.blocksToAvoid,avoided);assert.deepEqual(m.blocksToAvoid,ids);
    assert.ok(m.canDig && m.allowSprinting);
    flood("air");
    const dry=await step();
    assert.ok(dry.ok && dry.trailStep,dry.message);
    assert.ok(legs[1].route.every(p=>!p.toBreak.length && !p.toPlace.length && !p.parkour));
    assert.equal(digs.length,dug);assert.ok(state.mineTrail.length<trail.length);
    assert.equal(m.blocksToAvoid,avoided);assert.deepEqual(m.blocksToAvoid,ids);
  } finally {guard.stop();}
});

test("dry retreat: loss of dry footing during movement never spends the leg",async()=>{
  for(const kind of ["lava","water","bubble_column","air","unloaded","airborne"]) {
    const {b,state,guard,legs,m,set,step}=await hungryAfterIron();
    try {
      const trail=state.mineTrail.slice(),move=b.pathfinder.setGoal,avoided=m.blocksToAvoid;
      b.pathfinder.setGoal=goal=>{
        move(goal);
        if(!goal) return;
        const p=new Vec3(goal.x,goal.y,goal.z);
        if(kind==="airborne") b.entity.onGround=false;
        else if(kind==="unloaded") {
          const at=b.blockAt;
          b.blockAt=q=>q.equals(p.offset(0,-1,0))?null:at(q);
        } else set(kind==="air"?p.offset(0,-1,0):p,kind);
      };
      const r=await step();
      assert.equal(legs[0].status,"success");
      assert.ok(!r.ok && !r.trailStep && !r.milestone,kind+": "+r.message);
      assert.deepEqual(state.mineTrail,trail);
      assert.equal(m.blocksToAvoid,avoided);
      const again=await step();
      assert.equal(again.ok,false);
      assert.deepEqual(state.mineTrail,trail);assert.equal(legs.length,1);
    } finally {guard.stop();}
  }
});

test("dry retreat: choose a longer dry bypass; reject a lost route or empty callback",async()=>{
  for(const kind of ["bypass","unload","water","gap","unrelated","empty","preempted"]) {
    const {b,state,guard,step,set,m}=await hungryAfterIron();
    try {
      const trail=state.mineTrail.slice(),start=b.entity.position.floored(),wet=trail.at(-4);
      const oldAvoid=m.blocksToAvoid;
      // The dry bypass crosses into negative Z, then back, so unloading
      // its middle chunk does not touch either endpoint of the leg.
      for(const p of [start,...trail.slice(-8)]) {
        const edge=p.equals(start)||p.equals(trail.at(-8));
        for(const z of edge?[-1,-2]:[-2]) {
          set(p.offset(0,-1,z),"stone");
          for(const y of [0,1,2]) set(p.offset(0,y,z),"air");
        }
      }
      set(wet,"water");
      const {default:AStar}=await import("mineflayer-pathfinder/lib/astar.js");
      const {default:Move}=await import("mineflayer-pathfinder/lib/move.js");
      const counts=()=>["path_update","blockUpdate","chunkColumnUnload"].map(k=>b.listenerCount(k));
      const listeners=counts();
      let plan,cancelled=false;
      b.pathfinder.setGoal=g=>{
        b.pathfinder.goal=g;
        if(!g) {cancelled=true;return;}
        plan=new AStar(new Move(start.x,start.y,start.z,0,0),m,g,1000,1000,24).compute();
        queueMicrotask(()=>{
          b.emit("path_update",plan);
          const middle=plan.path.find(p=>p.z===-2 && p.x<16) ?? wet;
          if(kind==="preempted") b.pathfinder.goal={other:true};
          if(kind==="unload" || kind==="unrelated" || kind==="preempted") {
            const x=middle.x>>4,z=kind==="unrelated"?3:middle.z>>4,at=b.blockAt;
            b.blockAt=p=>(p.x>>4)===x && (p.z>>4)===z?null:at(p);
            b.emit("chunkColumnUnload",new Vec3(x*16,0,z*16));
          }
          if(kind==="gap" || kind==="water") {
            const p=kind==="gap"?middle.offset(0,-1,0):middle;
            const old=b.blockAt(p);
            set(p,kind==="gap"?"air":"water");
            b.emit("blockUpdate",old,b.blockAt(p));
          }
          if(!cancelled && kind!=="empty" && kind!=="preempted") b.entity.position=new Vec3(g.x+0.5,g.y,g.z+0.5);
          // Simulate even a stale arrival event after cancellation.
          b.emit("goal_reached",g);
        });
      };
      const r=await step();
      assert.equal(plan.status,"success");
      if(kind==="bypass") console.log("offline alternative",JSON.stringify({
        wet:plan.path.some(p=>p.equals(wet)),viaBypass:plan.path.some(p=>p.z===-2)}));
      assert.ok(plan.path.some(p=>p.z===-2) && !plan.path.some(p=>p.equals(wet)));
      assert.ok(plan.path.every(p=>!p.toBreak.length && !p.toPlace.length && !p.parkour));
      const clear=kind==="bypass" || kind==="unrelated";
      assert.equal(cancelled,!clear && kind!=="empty" && kind!=="preempted",kind);
      if(kind==="preempted") assert.ok(b.pathfinder.goal.other);
      assert.equal(r.ok,clear,kind+": "+r.message);
      assert.equal(!!r.trailStep,clear);
      assert.equal(r.milestone,undefined);
      if(!clear) {assert.deepEqual(state.mineTrail,trail);assert.deepEqual(b.entity.position.floored(),start);}
      assert.equal(m.blocksToAvoid,oldAvoid);
      assert.deepEqual(counts(),listeners);
    } finally {guard.stop();}
  }
});

// Real guard/dispatcher with scripted pathfinder events. No substitute
// goal_reached callback is sent after a handoff to rescue a stale request.
for(const mode of ["foreign_noPath","foreign_timeout","own_noPath","own_flood","own_cancel"]) {
  test("owned retreat: "+mode,async()=>{
    const {b,state,guard,step,set,m}=await hungryAfterIron();
    const trail=state.mineTrail.slice(),other={other:true},seen=[];
    const watch=()=>["goal_updated","goal_reached","path_update","blockUpdate","chunkColumnUnload","path_stop"]
      .map(k=>b.listenerCount(k));
    const listeners=watch(),old=m.blocksToAvoid;
    let cancels=0;
    try {
      b.pathfinder.setGoal=g=>{
        b.pathfinder.goal=g;
        b.emit("goal_updated",g,false);
        if(!g) {cancels++;return;}
        queueMicrotask(()=>{
          const p=trail.at(-3);
          b.emit("path_update",{status:"success",path:[p]});
          if(mode==="own_flood") {
            const was=b.blockAt(p);set(p,"water");
            b.emit("blockUpdate",was,b.blockAt(p));
          } else if(mode==="own_noPath") {
            b.emit("path_update",{status:"noPath",path:[]});
          } else {
            const next=mode==="own_cancel"?null:other;
            b.pathfinder.goal=next;
            b.emit("goal_updated",next,false);
            if(next) {
              seen.push(...watch());
              b.emit("path_update",{status:mode==="foreign_noPath"?"noPath":"success",path:[trail.at(-4)]});
            }
          }
        });
      };
      const start=performance.now(),r=await step(),ms=Math.round(performance.now()-start);
      console.log("offline ownership",JSON.stringify({mode,cancels,ms,foreign:b.pathfinder.goal===other}));
      assert.equal(cancels,["own_noPath","own_flood"].includes(mode)?1:0,mode);
      if(mode.startsWith("foreign")) {
        assert.equal(b.pathfinder.goal,other);
        assert.deepEqual(seen,listeners,"unsubscribe synchronously on goal handoff");
      }
      assert.ok(ms<3000,"must not wait for the old 7s deadline");
      assert.ok(!r.ok && !r.trailStep && !r.milestone);
      assert.deepEqual(state.mineTrail,trail);
      assert.deepEqual(watch(),listeners);assert.equal(m.blocksToAvoid,old);
    } finally {b.pathfinder.goal=null;guard.stop();}
  });
}

for(const dy of [0,1]) for(const wet of [false,true]) {
  test("owned retreat: "+(wet?"wet":"dry")+" lichen at height "+dy,async()=>{
    const {b,state,guard,step,m,legs}=await hungryAfterIron();
    try {
      const trail=state.mineTrail.slice(),cell=trail.at(-4),p=cell.offset(0,dy,0);
      // 1.21.1 registry pair with identical attachments, opposite liquid state.
      const id=data.blocksByName.glow_lichen.minStateId+(wet?0:2);
      const at=b.blockAt,checks=m.exclusionAreasStep;
      b.world.getBlock=b.blockAt=q=>{
        if(!p.equals(q.floored())) return at(q);
        const block=Block.fromStateId(id,0);block.position=p;return block;
      };
      assert.equal(b.blockAt(p).isWaterlogged,wet);
      const r=await step(),crossed=legs[0].route.some(q=>q.equals(cell));
      console.log("offline lichen",JSON.stringify({dy,wet,crossed,ok:r.ok,spent:trail.length-state.mineTrail.length}));
      assert.equal(crossed,!wet);assert.equal(r.ok,!wet);
      assert.equal(!!r.trailStep,!wet);assert.equal(r.milestone,undefined);
      if(wet) assert.deepEqual(state.mineTrail,trail);
      assert.equal(m.exclusionAreasStep,checks);
    } finally {guard.stop();}
  });
}

test("owned retreat: deadline cannot cancel a silently replaced goal",async t=>{
  for(const replace of [false,true]) {
    const {b,state,guard,step}=await hungryAfterIron();
    const trail=state.mineTrail.slice(),other={other:true};
    let started,cancels=0;
    const active=new Promise(resolve=>{started=resolve;});
    b.pathfinder.setGoal=g=>{
      b.pathfinder.goal=g;
      if(g) started();else cancels++;
    };
    t.mock.timers.enable({apis:["setTimeout","setInterval"]});
    try {
      const pending=step();
      await active;
      if(replace) b.pathfinder.goal=other; // even if goal_updated never arrived
      t.mock.timers.tick(7001);
      const r=await pending;
      assert.ok(!r.ok && !r.trailStep && !r.milestone);
      assert.deepEqual(state.mineTrail,trail);
      assert.equal(cancels,replace?0:1);
      assert.equal(b.pathfinder.goal,replace?other:null);
    } finally {t.mock.timers.reset();b.pathfinder.goal=null;guard.stop();}
  }
});


// In-memory 1.21.1 geometry, production guard, goal dispatcher and A*.
// The water interaction, inventory delta and final movement are simulated.
async function waterTrip(setup=()=>{},accepted=true) {
  const pos=new Vec3(-1,63,0);
  const t=await emptyMine(({set,b})=>{set(pos,"water");setup(set,b);});
  const {b,items}=t;
  b.pathfinder.bestHarvestTool=()=>null;b.entity.effects={};
  Object.assign(items,{diamond_pickaxe:1,iron_ingot:1,bucket:1});
  const actions=[];
  b.lookAt=async p=>{actions.push(["look",p]);};
  b.activateItem=()=>{
    actions.push(["use",b.heldItem?.name,b.entity.position.floored()]);
    if(accepted) {items.bucket--;items.water_bucket=1;}
  };
  b.deactivateItem=()=>actions.push(["release"]);
  const step=async()=>{
    assert.equal(await t.guard.beforeStep(detectPhase(b,t.state)),false);
    const result=await progressionStep(b,data,t.state);
    t.guard.afterStep(detectPhase(b,t.state),result);
    return result;
  };
  return {...t,pos,actions,step};
}

test("portal: retrace a walked staircase to an observed water source, fill, and resume the original depth",async()=>{
  const {b,state,guard,digs,legs,items,actions,pos,step}=await waterTrip();
  try {
    const start=digs.length, trail=state.mineTrail.slice();
    const reports=[];
    for (let i=0;i<7;i++) {
      const r=await step();
      assert.equal(guard.status().stalledSteps,0);
      reports.push(r);
      assert.ok(r.ok,r.message);
      assert.equal(r.phase,"portal");
      assert.equal(digs.length,start,"do not deepen the shaft when the bucket can be filled");
    }
    assert.deepEqual(legs.map(l=>l.goal.y),[54,62,64,56,48,46]);
    assert.ok(legs.every(l=>l.status==="success" && !l.dig && !l.sprint && !l.blocks &&
      l.route.every(m=>!m.toBreak.length && !m.toPlace.length && !m.parkour)));
    assert.deepEqual(actions,[["look",pos.offset(0.5,0.5,0.5)],["use","bucket",new Vec3(0,64,0)],["release"]]);
    assert.deepEqual(reports.map(r=>r.milestone).filter(Boolean),["WATER_BUCKET"]);
    assert.equal(items.water_bucket,1);assert.equal(items.bucket,0);
    assert.deepEqual(state.mineTrail,trail);
    assert.equal(b.entity.position.y,46);
    assert.equal(state.waterTrip,undefined);
    assert.equal(state.portal,undefined);
  } finally {guard.stop();}
});

test("portal: hidden and flowing water never become a remembered source",async()=>{
  for (const setup of [
    set=>set(new Vec3(-1,64,0),"stone"),
    (_,b)=>{
      const at=b.world.getBlock;
      b.world.getBlock=p=>{
        const block=at(p);
        if(block.name==="water") block.getProperties=()=>({level:"3"});
        return block;
      };
    }
  ]) {
    const {guard,state,actions}=await waterTrip(setup);
    try {assert.equal(state.waterSource,undefined);assert.deepEqual(actions,[]);}
    finally {guard.stop();}
  }
});

test("portal: a stale waypoint, a changed ray, or an unacknowledged use cannot earn a bucket",async()=>{
  for(const kind of ["stale","blocked during look","no transfer"]) {
    const {b,guard,state,actions,items,set,pos,step}=await waterTrip(undefined,kind!=="no transfer");
    try {
      assert.ok(state.waterSource);
      for(let i=0;i<3;i++) assert.equal((await step()).ok,true);
      if(kind==="stale") set(pos,"lava");
      if(kind==="blocked during look") {
        const look=b.lookAt;
        b.lookAt=async p=>{await look(p);set(pos.offset(0,1,0),"stone");};
      }
      const r=await step();
      assert.equal(r.ok,false);assert.equal(r.milestone,undefined);
      assert.equal(items.water_bucket,undefined);
      assert.equal(actions.filter(([a])=>a==="use").length,kind==="no transfer"?1:0);
      for(let i=0;i<3;i++) assert.equal((await step()).ok,true);
      assert.equal(b.entity.position.y,46);assert.equal(state.waterTrip,undefined);
      assert.equal(state.waterSource,undefined);
    } finally {guard.stop();}
  }
});

test("portal: hunger interrupts the water trip and takes the ordinary food retreat",async()=>{
  const {b,state,guard,step,actions}=await waterTrip();
  try {
    assert.equal((await step()).ok,true);assert.ok(state.waterTrip);
    b.food=16;
    const r=await step();
    assert.match(r.message,/mine return for food/);
    assert.equal(state.waterTrip,undefined);assert.deepEqual(actions,[]);
    assert.equal(b.entity.position.y,62);
  } finally {guard.stop();}
});

test("portal: three blocked legs still count as stalled, give up the detour and preserve the route",async()=>{
  const {b,state,guard,step,legs,set,actions}=await waterTrip();
  try {
    const original=state.mineTrail.slice();
    set(original.at(-1).offset(0,1,0),"stone");
    for(let i=1;i<=3;i++) {
      const r=await step();
      assert.equal(r.ok,false);
      assert.equal(guard.status().stalledSteps,i);
    }
    assert.equal(state.waterTrip,undefined);assert.equal(b.entity.position.y,46);
    assert.deepEqual(state.mineTrail,original);assert.deepEqual(actions,[]);
    assert.ok(legs.every(l=>l.status==="noPath"));
  } finally {guard.stop();}
});

// Offline regression: descend through the public phase dispatcher, exhausting
// the optional reserve survey. Fake the gear handoff; the approach and return
// use the real 1.21.1 A* over client block shapes. Movement is simulated.
async function depletedAtDepth() {
  const t=await emptyMine();
  const {b,guard,state,items,legs,digs}=t;
  b.entity.effects={};b.entity.onGround=true;
  b.pathfinder.bestHarvestTool=()=>null;
  Object.assign(items,{iron_pickaxe:1,iron_ingot:1,flint_and_steel:1,coal:3});
  const step=async()=>{
    assert.equal(await guard.beforeStep(detectPhase(b,state)),false);
    const r=await progressionStep(b,data,state);
    guard.afterStep(detectPhase(b,state),r);
    return r;
  };
  assert.equal(detectPhase(b,state),"diamond");
  for(let n=0;b.entity.position.y>-53 && n<120;n++) {
    const r=await step();
    assert.ok(r.ok,r.message);
  }
  assert.equal(b.entity.position.y,-53);
  assert.equal(state.portalReserveAttempts,16);
  assert.ok(state.mineTrail.some(p=>p.y===16));
  items.diamond_pickaxe=1;
  assert.equal(detectPhase(b,state),"portal");
  legs.length=0;digs.length=0;
  return {...t,step};
}

test("iron retreat: portal shortage after diamond descent reuses stairs to Y16 before seeking ore",async()=>{
  const {b,guard,state,items,legs,digs,step,set}=await depletedAtDepth();
  try {
    const trail=state.mineTrail.slice(), stock={...items}, results=[];
    for(let i=0;i<9 && b.entity.position.y<16;i++) results.push(await step());
    const levels=legs.map(l=>l.goal.y);
    console.log("offline iron retreat",JSON.stringify({levels,digs:digs.length,first:results[0]?.message}));
    assert.deepEqual(levels,[-45,-37,-29,-21,-13,-5,3,11,16]);
    assert.equal(guard.status().stalledSteps,0);
    assert.ok(results.every(r=>r.phase==="portal" && r.ok && !r.milestone &&
      r.trailStep?.left<r.trailStep?.before));
    assert.deepEqual(items,stock);
    assert.deepEqual(digs,[]);
    assert.deepEqual(state.mineTrail,trail.slice(0,trail.findLastIndex(p=>p.y===16)));
    assert.ok(legs.every(l=>l.status==="success" && !l.dig && !l.sprint && !l.blocks &&
      l.route.every(n=>!n.toBreak.length && !n.toPlace.length && !n.parkour)));
    // No ore existed on the way up. Only now expose one and simulate its drop.
    const ore=b.entity.position.floored().offset(0,1,1);
    set(ore,"iron_ore");
    assert.ok(visible(b,b.blockAt(ore)));
    b.tool.equipForBlock=async()=>{b.heldItem=b.inventory.items().find(i=>i.name==="diamond_pickaxe");};
    const dig=b.dig;
    b.dig=async block=>{await dig(block);if(block.name==="iron_ore") items.raw_iron=1;};
    const result=await step();
    assert.equal(result.milestone,"IRON_ORE",result.message);
    assert.equal(items.raw_iron,1);assert.equal(items.bucket,undefined);
  } finally {guard.stop();}
});

test("iron retreat: absent or obstructed stairs never spend the actual trail, dig sideways or claim arrival",async()=>{
  for(const reason of ["absent","blocked","false goal","landing changed"]) {
    const {b,guard,state,items,legs,digs,m,set}=await depletedAtDepth();
    try {
      if(reason==="absent") state.mineTrail=state.mineTrail.filter(p=>p.y<16);
      if(reason==="blocked") set(state.mineTrail.at(-1).offset(0,1,0),"stone");
      if(reason==="false goal") b.pathfinder.setGoal=g=>{
        if(g) {legs.push({});queueMicrotask(()=>b.emit("goal_reached",g));}
      };
      if(reason==="landing changed") {
        const move=b.pathfinder.setGoal;
        b.pathfinder.setGoal=g=>{move(g);if(g)set(new Vec3(g.x,g.y-1,g.z),"lava");};
      }
      const original=state.mineTrail.slice(), stock={...items};
      // Isolate this skill from the guard's separate third-stall recovery.
      for(let i=0;i<(reason==="landing changed"?1:6);i++) {
        const r=await progressionStep(b,data,state);
        assert.equal(r.ok,false,reason+": "+r.message);
        assert.equal(r.milestone,undefined);assert.ok(!r.trailStep);
      }
      assert.equal(legs.length,reason==="absent"?0:reason==="landing changed"?1:3,reason);
      if(reason==="blocked") assert.ok(legs.every(l=>l.status==="noPath"));
      assert.deepEqual(state.mineTrail,original);
      assert.deepEqual(items,stock);assert.deepEqual(digs,[]);
      assert.equal(m.canDig,true);assert.equal(m.allowSprinting,true);
    } finally {guard.stop();}
  }
});

test("iron retreat: the igniter alone can require iron, while hunger still preempts it",async()=>{
  const {b,guard,state,items,digs,step}=await depletedAtDepth();
  try {
    Object.assign(items,{bucket:1,iron_ingot:0,flint_and_steel:0});
    b.food=16;
    assert.match((await step()).message,/mine return for food/);
    b.food=20;
    const r=await step();
    assert.ok(r.ok,r.message);assert.match(r.message,/mine return for iron/);
    assert.equal(b.entity.position.y,-37);
    assert.equal(r.milestone,undefined);assert.deepEqual(digs,[]);
  } finally {guard.stop();}
});

test("start telemetry: first play login and spawn are distinct, native codes only and no raw data",async()=>{
  const {observeClientStart}=await import("./hardcore-evidence.js");
  const {b}=fixture(), read=observeClientStart(b);
  const marker="PRIVATE_MARKER";
  const refused=read("error",{code:"ECONNREFUSED",message:marker});
  assert.deepEqual(refused,{login:false,spawn:false,code:"ECONNREFUSED",stage:"joining"});
  b._client.emit("login",{name:marker});
  assert.deepEqual(read("kicked",marker),{login:true,spawn:false,code:null,stage:"joining"});
  b.emit("spawn");
  for(const code of ["ECONNREFUSED","ECONNRESET","ETIMEDOUT"])
    assert.deepEqual(read("error",{code,message:marker},"chunks"),{login:true,spawn:true,code,stage:"chunks"});
  assert.equal(refused.login,false);assert.equal(refused.spawn,false);
  for(const err of [Error("ECONNRESET"),{code:"ECONNRESET "+marker},{get code(){throw Error(marker);}}]) {
    const d=read("error",err,marker);
    assert.equal(d.code,null);assert.ok(!JSON.stringify(d).includes(marker));
  }
  for(const reason of ["timeout","interrupted","credits","death"]) assert.equal(read(reason),undefined);
});

// Short underground elbow. A wet, unloaded or blocked route is NOT a
// substitute. A* is real; player movement and the server drop are simulated.
async function ironElbow() {
  const t=await emptyMine();
  const {b,state,guard,legs,digs,items,set}=t;
  b.entity.effects={};b.entity.onGround=true;
  b.version="1.21.1";
  b.digTime=block=>block.digTime(b.heldItem?.type,false,false,false);
  b.pathfinder.bestHarvestTool=()=>null;
  const step=async()=>{
    t.tick(350);
    assert.equal(await guard.beforeStep(detectPhase(b,state)),false);
    const r=await progressionStep(b,data,state);
    guard.afterStep(detectPhase(b,state),r);
    return r;
  };
  for(let i=0;i<30;i++) assert.ok((await step()).ok);
  const fork=b.entity.position.floored().offset(1,0,0);
  assert.equal(fork.y,16);
  const dead=fork.offset(0,0,1), side=fork.offset(0,0,-1), ore=side.offset(3,1,0);
  // Gravel walls block excavation. Across the fork there is a blind,
  // already open gallery, not a hint about the position of iron.
  for(const p of [fork,dead,side,side.offset(1,0,0),side.offset(2,0,0)])
    for(const dy of [0,1]) set(p.offset(0,dy,0),"air");
  for(const p of [fork.offset(1,0,0),dead.offset(1,0,0),dead.offset(-1,0,0),dead.offset(0,0,1)])
    for(const dy of [0,1]) set(p.offset(0,dy,0),"gravel");
  set(ore,"iron_ore");
  const find=b.findBlocks;
  b.findBlocks=query=>find(query).filter(p=>!p.equals(ore) || visible(b,b.blockAt(p)));
  for(const p of [fork,dead]) {
    assert.ok(!visible(b,b.blockAt(ore)));
    const r=await step();
    assert.ok(r.ok,r.message);assert.deepEqual(b.entity.position.floored(),p);
  }
  assert.ok(!visible(b,b.blockAt(ore)));
  assert.deepEqual(guard.options("iron"),[]);
  b.tool.equipForBlock=async()=>{b.heldItem=b.inventory.items().find(i=>i.name==="stone_pickaxe");};
  const dig=b.dig;
  b.dig=async block=>{
    assert.ok(visible(b,block));await dig(block);
    if(block.name==="iron_ore") items.raw_iron=(items.raw_iron||0)+1;
  };
  legs.length=0;digs.length=0;
  return {...t,fork,dead,side,ore,step};
}

test("iron fork: one recent cell can be the only way to a fresh gallery",async()=>{
  const {b,guard,items,state,legs,digs,fork,side,ore,step}=await ironElbow();
  try {
    const results=[],dry=state.ironSurvey.dry;
    for(let i=0;i<250 && !items.raw_iron;i++) {
      results.push(await step());
      if(i===1) assert.equal(state.ironSurvey.dry,dry);
    }
    console.log("offline iron fork",JSON.stringify({steps:results.length,
      blocked:results.filter(r=>!r.ok).length,walks:legs.map(l=>l.goal.toString()),
      digs:digs.map(d=>d.name),raw:items.raw_iron??0,recoveries:guard.stats().recoveries}));
    assert.deepEqual(legs.map(l=>l.goal),[fork,side]);
    assert.deepEqual(digs.map(d=>d.position),[ore]);
    assert.equal(items.raw_iron,1);
    assert.deepEqual(results.map(r=>r.milestone).filter(Boolean),["IRON_ORE"]);
    assert.equal(results.length,4);
    assert.equal(results[0].ok,false);
    assert.ok(results[1].trailStep?.to.equals(fork));
    assert.equal(legs[0].status,"success");
    assert.ok(!legs[0].dig && !legs[0].sprint && !legs[0].blocks);
    assert.ok(legs[0].route.every(p=>!p.toBreak.length&&!p.toPlace.length&&!p.parkour));
    assert.equal(guard.stats().recoveries,0);
    assert.equal(state.ironSurvey.best,1);
  } finally {guard.stop();}
});

test("iron fork: no unseen, unsafe, pointless or unconfirmed rollback",async()=>{
  for(const kind of ["blocked","unknown","lava","partial","water","airborne","sealed side","false goal"]) {
    const {b,m,state,guard,legs,digs,fork,dead,side,items,set,step}=await ironElbow();
    try {
      if(kind==="blocked") set(fork.offset(0,1,0),"gravel");
      if(kind==="unknown") {
        const at=b.blockAt;
        b.blockAt=p=>p.equals(fork.offset(0,-1,0))?null:at(p);
      }
      if(kind==="lava") set(fork.offset(0,-1,0),"lava");
      if(kind==="partial") set(fork.offset(0,-1,0),"oak_fence");
      if(kind==="water") set(fork,"water");
      if(kind==="airborne") b.entity.onGround=false;
      if(kind==="sealed side") set(side,"gravel");
      if(kind==="false goal") b.pathfinder.setGoal=g=>{
        if(g) {legs.push({});queueMicrotask(()=>b.emit("goal_reached",g));}
      };
      assert.equal((await step()).ok,false);
      const trail=state.mineTrail.slice(),recent=state.ironSurvey.recent.slice();
      for(let i=0;i<6;i++) {
        const r=await step();
        assert.ok(!r.ok && !r.milestone && !r.trailStep,kind+": "+r.message);
      }
      assert.equal(legs.length,kind==="false goal"?3:0,kind);
      assert.deepEqual(state.mineTrail,trail);
      assert.deepEqual(state.ironSurvey.recent,recent);
      assert.deepEqual(b.entity.position.floored(),dead);
      assert.equal(items.raw_iron,undefined);assert.deepEqual(digs,[]);
      assert.equal(m.canDig,true);assert.equal(m.allowSprinting,true);
    } finally {guard.stop();}
  }
});

function arrival(t) {
  const {b,set,writes}=fixture(),columns=new Map();
  b.isAlive=true;b.entity.onGround=true;
  const ring=(x=0,z=0,r=1)=>{
    columns.clear();
    for(let i=-r;i<=r;i++) for(let j=-r;j<=r;j++) {
      b._client.emit("map_chunk",{x:x+i,z:z+j,chunkData:Buffer.of(1)});
      columns.set([x+i,z+j].join(),{});
      b.emit("chunkColumnLoad",new Vec3((x+i)*16,0,(z+j)*16));
    }
  };
  b.world.getColumn=(x,z)=>columns.get([x,z].join());
  const next=()=>b.emit("physicsTick");
  const place=(x=.5,y=64,z=.5)=>{
    b.entity.position=new Vec3(x,y,z);
    b.emit("forcedMove");next();
  };
  const gate=observeLanding(b);
  t.after(()=>{
    gate.stop();
    for(const k of ["forcedMove","physicsTick","chunkColumnUnload"]) assert.equal(b.listenerCount(k),0);
    for(const k of ["error","chunkColumnLoad"]) assert.equal(b.listenerCount(k),0);
    for(const k of ["map_chunk","update_light","unload_chunk","respawn"]) assert.equal(b._client.listenerCount(k),0);
    assert.deepEqual(writes,[]);
  });
  ring();
  return {b,set,columns,ring,next,place,gate};
}

test("landing: spawn, height, preloaded cache and stale tick cannot replace position",async t=>{
  const {b,gate,next}=arrival(t);
  b.entity.height=1.8;b.emit("spawn");next();assert.equal(gate.ready(),false);
  b.emit("forcedMove");assert.equal(gate.ready(),false);
  next();await gate.wait();assert.ok(gate.ready());
  b.emit("forcedMove");assert.equal(gate.ready(),false);
  next();assert.ok(gate.ready());
});

test("landing: current 3x3 suffices; missing center, unload or moved scope does not",t=>{
  const {b,columns,ring,place,gate,next}=arrival(t);
  place();assert.ok(gate.ready());
  ring(0,0,2);columns.delete("0,0");assert.equal(gate.ready(),false);
  b.emit("chunkColumnUnload");ring();assert.equal(gate.ready(),false);
  next();assert.ok(gate.ready());
  place(64.5);assert.equal(gate.ready(),false);
  ring(4);next();assert.ok(gate.ready());
  columns.delete("5,1");assert.equal(gate.ready(),false);
});

test("landing: chunk seams, negative fractions and support across an edge",t=>{
  const {b,ring,set,place,gate}=arrival(t);
  for(const x of [-16.5,-16,-.5,-.05,0,15.95,16]) {
    ring(Math.floor(x/16),-1);place(x,64,-.5);
    assert.ok(gate.ready());assert.deepEqual(b.entity.position,new Vec3(x,64,-.5));
  }
  ring(0);place(15.95);set(new Vec3(15,63,0),"air");
  assert.ok(gate.ready());set(new Vec3(16,65,0),"stone");assert.equal(gate.ready(),false);
});

test("landing: no support in a fall; accept landing, partial shapes and tall supports",t=>{
  const {b,place,gate,set}=arrival(t);
  place(.5,70);assert.equal(gate.ready(),false);
  b.entity.onGround=false;place();assert.equal(gate.ready(),false);
  b.entity.onGround=true;assert.ok(gate.ready());
  for(const [name,y] of [["oak_slab",63.5],["dirt_path",63.9375],["oak_fence",64.5]]) {
    set(new Vec3(0,63,0),name);place(.5,y);assert.ok(gate.ready(),name);
  }
  set(new Vec3(0,66,0),"stone");assert.equal(gate.ready(),false);
});

test("landing: liquid contact needs physics and present blocks; unknown body is not air",t=>{
  const {b,place,gate,set}=arrival(t);
  place(.5,75);b.entity.onGround=false;
  const p=new Vec3(0,75,0);
  set(p,"water");assert.equal(gate.ready(),false);
  b.entity.isInWater=true;
  for(const n of ["water","kelp","seagrass","bubble_column"]) {set(p,n);assert.ok(gate.ready());}
  set(p,"air");assert.equal(gate.ready(),false);
  set(p,"lava");b.entity.isInLava=true;assert.ok(gate.ready());
  const read=b.blockAt;
  for(const y of [74,75,76]) {b.blockAt=q=>q.y===y?null:read(q);assert.equal(gate.ready(),false);}
});

for(const mode of ["world","respawn","dimension","abort"]) test("landing: stop on "+mode,async t=>{
  const {b,place,gate}=arrival(t);
  place();await gate.wait();
  if (mode==="world") b.world={...b.world};
  if (mode==="respawn") b._client.emit("respawn");
  if (mode==="dimension") b.game.dimension="the_nether";
  if (mode==="abort") gate.stop();
  assert.throws(gate.ready);await assert.rejects(gate.wait());
});

for(const age of [11000,19999,20000,20800]) test("landing: fixed deadline at "+age,async t=>{
  const {b,place,gate,ring,columns,next}=arrival(t);
  let now=0;
  t.mock.method(performance,"now",()=>now);
  t.mock.timers.enable({apis:["setTimeout"]});
  place();columns.delete("0,0");
  const waiting=gate.wait();
  now=9000;place(32.5);
  for(let i=0;i<5000;i++) b.emit("chunkColumnLoad");
  t.mock.timers.tick(now);await Promise.resolve();
  ring(2);next();now=age;t.mock.timers.tick(age-9000);
  if(age<20000) {await waiting;assert.ok(gate.ready());}
  else await assert.rejects(waiting,/landing unavailable/);
});

test("landing: no physics tick or chunk required to cancel pending timer",async t=>{
  const {gate}=arrival(t);
  const waiting=gate.wait();gate.stop();await assert.rejects(waiting,{name:"AbortError"});
});

for(const kind of ["edge","all edges","center","wire unload","negative unload"]) {
  test("landing: light-only terrain denied: "+kind,t=>{
    const {b,ring,place,gate,next}=arrival(t);
    const x=kind==="negative unload"?-2:0;
    ring(x);place(x*16+.5);assert.ok(gate.ready());
    const missing=[];
    for(let i=-1;i<=1;i++) for(let j=-1;j<=1;j++) {
      if (kind==="all edges"?(!i&&!j):kind==="center"?(i||j):(i!==1||j!==1)) continue;
      const p={chunkX:x+i,chunkZ:j};missing.push({x:x+i,z:j});
      if(kind==="wire unload") b._client.emit("unload_chunk",p);
      else b.emit("chunkColumnUnload",new Vec3((x+i)*16,0,j*16));
      b._client.emit("update_light",p);b.emit("chunkColumnLoad");
    }
    b._client.emit("block_change",{});next();assert.equal(gate.ready(),false);
    for(const chunkData of [null,"private",Buffer.alloc(0)]) {
      for(const p of missing)b._client.emit("map_chunk",{...p,chunkData});
      next();assert.equal(gate.ready(),false);
    }
    for(const p of missing) {
      b._client.emit("map_chunk",{...p,chunkData:Buffer.of(1)});
      b.emit("chunkColumnLoad",new Vec3(p.x*16,0,p.z*16));
    }
    assert.equal(gate.ready(),false);
    next();assert.ok(gate.ready());
  });
}

for(const cause of ["update_light","error","substitute"]) test("landing: no terrain proof from "+cause,t=>{
  const {b,columns,place,next,gate}=arrival(t);
  place();assert.ok(gate.ready());
  const pkt={x:0,z:0,chunkData:Buffer.of(1)},corner=new Vec3(0,0,0);
  b._client.emit("map_chunk",pkt);
  next();assert.equal(gate.ready(),false);
  if(cause==="error") b.emit("error",Error("bad data"));
  if(cause==="update_light") b._client.emit("update_light",{chunkX:0,chunkZ:0});
  b.emit("chunkColumnLoad",corner);
  if(cause==="substitute") columns.set("0,0",{});
  next();assert.equal(gate.ready(),false);
  b._client.emit("map_chunk",pkt);b.emit("chunkColumnLoad",corner);
  next();assert.ok(gate.ready());
});

// Same-level natural ledge: one full block hides the centre of the diamond.
// Its top-centre ray comes in over the shoulder, and the ore is not our floor.
function diamondLedge() {
  const {b,items,digs,set}=fixture({iron_pickaxe:1,stone_pickaxe:1,bread:4,diamond:2,bucket:1,fire_charge:1});
  const p=new Vec3(0,-53,0), ore=p.offset(-1,0,1), shoulder=p.offset(-1,0,0), screen=shoulder.offset(0,1,0);
  for(const [x,z] of [[0,0],[0,1],[-1,0],[-1,1]]) {
    for(let y=0;y<3;y++)set(p.offset(x,y,z),"air");
  }
  set(ore,"deepslate_diamond_ore");set(shoulder,"deepslate");
  const from=p.offset(.5,0,.2),top=ore.offset(.5,1,.5),aims=[],calls=[],goals=[];
  const state={phase:"diamond",proof:{deaths:0,invalid:null}};
  b.version="1.21.1";
  Object.assign(b.entity,{position:from.clone(),onGround:true,yaw:0,pitch:0});
  b.digTime=()=>100;
  b.tool.equipForBlock=async target=>{b.heldItem=b.inventory.items().find(i=>
    i.name.endsWith("_pickaxe") && target.canHarvest(i.type));};
  b.lookAt=async point=>{
    aims.push(point);
    const d=point.minus(b.entity.position.offset(0,b.entity.eyeHeight,0));
    b.entity.yaw=Math.atan2(-d.x,-d.z);b.entity.pitch=Math.atan2(d.y,Math.hypot(d.x,d.z));
  };
  b.waitForTicks=async n=>assert.equal(n,1);
  b.dig=async (target,force)=>{
    digs.push(target);calls.push(force);set(target.position,"air");
    b._client.emit("block_change",{location:target.position,type:data.blocksByName.air.defaultState});
    if(target.name==="deepslate_diamond_ore" || target.name==="diamond_ore")items.diamond++;
  };
  b.pathfinder.setGoal=g=>{
    if(!g)return;
    goals.push(g);
    b.entity.position=new Vec3(g.x+0.5,g.y,g.z+0.5);
    queueMicrotask(()=>b.emit("goal_reached",g));
  };
  const cast=point=>{
    const eye=b.entity.position.offset(0,b.entity.eyeHeight,0), d=point.minus(eye);
    return b.world.raycast(eye,d.unit(),d.norm()+0.01);
  };
  return {b,state,items,digs,set,ore,shoulder,screen,from,top,aims,calls,goals,cast,
    step:()=>progressionStep(b,data,state)};
}
test("diamond ledge: an unobstructed native top dig before tunnelling",async()=>{
  const {b,ore,top,cast,step,items,digs,aims,calls,goals}=diamondLedge();
  assert.equal(visible(b,b.blockAt(ore)),false);
  assert.ok(cast(top).position.equals(ore));
  assert.equal(cast(top).face,1);
  const r=await step();
  assert.equal(r.milestone,"DIAMOND_ORE");
  assert.equal(items.diamond,3);
  assert.deepEqual(aims,[top]);
  assert.deepEqual(calls,["ignore"]); // pinned Mineflayer keeps native TOP after our look
  assert.deepEqual(digs.map(x=>x.position),[ore]);
  assert.deepEqual(goals,[]);
});
test("diamond ledge: opaque, thin and unknown ray cells are not visibility",async()=>{
  for(const mode of ["solid","thin","unknown"]) {
    const {b,ore,screen,set,cast,top,step,digs,items}=diamondLedge();
    if(mode==="solid")set(screen,"deepslate");
    else {
      const trap=Block.fromProperties(data.blocksByName.oak_trapdoor.id,{open:true,facing:"west",
        half:"bottom",powered:false,waterlogged:false},0);
      trap.position=screen;
      const at=b.blockAt;
      b.blockAt=p=>p.floored().equals(screen)?(mode==="unknown"?null:trap):at(p);
      b.world.getBlock=b.blockAt;
    }
    const hit=cast(top);
    if(mode==="unknown")assert.ok(hit.position.equals(ore)); // raw WorldSync skips unknown cells
    else assert.ok(hit.position.equals(screen));
    assert.equal((await step()).milestone,undefined,mode);
    assert.ok(!digs.some(x=>x.position.equals(ore)),mode);
    assert.equal(items.diamond,2,mode);
  }
});
test("diamond ledge: no top dig from/on unsafe support, or beside lava",async()=>{
  for(const mode of ["player slab","ore slab","lava","airborne"]) {
    const {b,ore,from,step,digs,set}=diamondLedge();
    if(mode==="player slab")set(from.floored().offset(0,-1,0),"deepslate_tile_slab");
    if(mode==="ore slab")set(ore.offset(0,-1,0),"deepslate_tile_slab");
    if(mode==="lava")set(ore.offset(0,0,1),"lava");
    if(mode==="airborne")b.entity.onGround=false;
    assert.equal((await step()).milestone,undefined,mode);
    assert.ok(!digs.some(x=>x.position.equals(ore)),mode);
  }
});
test("diamond ledge: abort a stale observation after the look tick",async()=>{
  for(const mode of ["cover","ore","dimension","position","aim"]) {
    const {b,ore,screen,set,step,digs,top,aims,goals}=diamondLedge();
    b.waitForTicks=async()=>{
      if(mode==="cover")set(screen,"deepslate");
      if(mode==="ore")set(ore,"dirt");
      if(mode==="dimension")b.game.dimension="the_nether";
      if(mode==="position")b.entity.position=b.entity.position.offset(.1,0,0);
      if(mode==="aim")b.entity.pitch=0;
    };
    const r=await step();
    assert.equal(r.ok,false,mode);
    assert.equal(r.milestone,undefined,mode);
    assert.deepEqual(aims,[top],mode);
    assert.deepEqual(goals,[],mode);
    assert.deepEqual(digs,[],mode);
  }
});
test("diamond ledge: preserve another action which takes ownership during the look",async()=>{
  for(const mode of ["menu","dig","use","goal","guard","hunger"]) {
    const {b,state,step,digs,top,aims,goals}=diamondLedge();
    const foreign={external:true};
    const status={};
    state.guard={status:()=>status};
    const field={menu:"currentWindow",dig:"targetDigBlock",use:"usingHeldItem",goal:"goal"}[mode];
    const owner=mode==="goal"?b.pathfinder:b;
    b.waitForTicks=async()=>{
      if(field)owner[field]=foreign;
      if(mode==="guard")status.emergency="lava";
      if(mode==="hunger")status.needsFood=true;
    };
    const r=await step();
    assert.equal(r.ok,false,mode);
    assert.equal(r.milestone,undefined,mode);
    assert.deepEqual(aims,[top],mode);
    assert.deepEqual(digs,[],mode);
    assert.deepEqual(goals,[],mode);
    if(field)assert.equal(owner[field],foreign,mode);
  }
});
test("diamond ledge: preserve the existing centre-ray target choice",async()=>{
  const {b,set,ore,step,digs,aims,calls,goals}=diamondLedge();
  const ordinary=new Vec3(0,-53,-1);
  set(ordinary,"deepslate_diamond_ore");
  set(ordinary.offset(0,1,0),"air");
  assert.equal(visible(b,b.blockAt(ore)),false);
  assert.equal(visible(b,b.blockAt(ordinary)),true);
  assert.equal((await step()).milestone,"DIAMOND_ORE");
  assert.deepEqual(digs.map(x=>x.position),[ordinary]);
  assert.deepEqual(calls,[undefined]);
  assert.deepEqual(aims,[]);
  assert.deepEqual(goals,[]);
});
