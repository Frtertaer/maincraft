/** Offline: actual 1.21.1 registry, protocol serializer, tool, raycast and
 * Mineflayer dig plugin, with an in-memory wire and (optionally) virtual time. */
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { setImmediate as turn } from "node:timers/promises";
import { Vec3 } from "vec3";
import WorldSync from "prismarine-world/src/worldsync.js";
import makeBlock from "prismarine-block";
import minecraftData from "minecraft-data";
import minecraftProtocol from "minecraft-protocol";
import digging from "./hardcore-digging.cjs";
import stockDigging from "mineflayer/lib/plugins/digging.js";
import tools from "mineflayer-tool";
import { observeMiningTags, miningTarget } from "./hardcore-mining.js";
import { mine } from "./hardcore-primitives.js";

const version="1.21.1", data=minecraftData(version), Block=makeBlock(data);
const at=new Vec3(-2,64,-1);
const id=name=>data.itemsByName[name].id;
const block=(name,pos=at)=>{
  const b=Block.fromStateId(data.blocksByName[name].defaultState,0);
  b.position=pos;
  return b;
};

function rig(name="obsidian",pick="diamond_pickaxe",bind=digging) {
  const b=new EventEmitter(), wire=new EventEmitter(), actions=[];
  const target=block(name);
  const items=[{name:pick,type:id(pick),count:1,enchants:[]}];
  let predicted=false;
  wire.write=(kind,packet)=>actions.push([kind,packet.status]);
  Object.assign(b,{
    _client:wire,version,registry:data,game:{dimension:"overworld",gameMode:"survival"},
    entity:{position:at.offset(1.5,0,0.5),eyeHeight:1.62,onGround:true,effects:{}},
    health:20,world:new WorldSync(),inventory:{items:()=>items,slots:[],emptySlotCount:()=>30},
    lookAt:async()=>{},swingArm(){},getEquipmentDestSlot:slot=>slot==="head"?5:36,
    equip:async item=>{b.inventory.slots[36]=b.heldItem=item;},
    blockAt:p=>p.floored().equals(at)&&!predicted ? target : block("air",p.floored()),
    // The dependency predicts air itself. Do not mix this with server evidence.
    _updateBlockState(p,stateId) {
      assert.equal(stateId,0);
      predicted=true;
      b.emit("blockUpdate:"+p,target,b.blockAt(p));
    }
  });
  b.world.getBlock=b.blockAt;
  b.tool=new tools.Tool(b);
  bind(b);
  const stop=observeMiningTags(b);
  function tags(ids=[target.type],state="configuration") {
    const opts={version,state};
    const payload={name:"tags",params:{tags:[{tagType:"minecraft:block",
      tags:[{tagName:"minecraft:mineable/pickaxe",entries:ids}]}]}};
    const buf=minecraftProtocol.createSerializer({...opts,isServer:true}).createPacketBuffer(payload);
    const decoded=minecraftProtocol.createDeserializer({...opts,isServer:false}).parsePacketBuffer(buf).data;
    wire.emit(decoded.name,decoded.params);
  }
  return {b,wire,actions,target,tags,stop,items};
}

test("correct only a server-tagged material, preserving tier, shared registry, effects and reloads",()=>{
  const {b,wire,target,tags,stop}=rig();
  assert.equal(target.material,"incorrect_for_wooden_tool");
  assert.equal(miningTarget(b,target),target);
  tags();
  const qualified=miningTarget(b,target);
  assert.notEqual(qualified,target);
  assert.equal(qualified.material,"mineable/pickaxe");
  assert.equal(target.material,"incorrect_for_wooden_tool");
  assert.equal(data.blocksByName.obsidian.material,target.material);
  assert.equal(qualified.hardness,target.hardness);
  assert.deepEqual(qualified.harvestTools,target.harvestTools);
  assert.ok(!qualified.canHarvest(id("iron_pickaxe")));
  assert.ok(qualified.canHarvest(id("diamond_pickaxe")));
  const duration=(t,water=false,air=false)=>t.digTime(id("diamond_pickaxe"),false,water,air,[],{});
  assert.equal(duration(target),75000);
  // Independently checked: ordinary correct-tool speed 8, hardness 50,
  // denominator 30, no enchantments, 20 ticks/s. Not an override.
  assert.equal(duration(qualified),50*Math.ceil(50*30/8));
  assert.ok(duration(qualified,true)>duration(qualified)*4);
  assert.ok(duration(qualified,false,true)>duration(qualified)*4);
  const fatigue={[data.effectsByName.MiningFatigue.id]:{amplifier:0}};
  assert.ok(qualified.digTime(id("diamond_pickaxe"),false,false,false,[],fatigue)>duration(qualified));
  b.version="1.21.4";assert.equal(miningTarget(b,target),target);b.version=version;
  tags([],"play");assert.equal(miningTarget(b,target),target);
  tags();stop();
  assert.equal(miningTarget(b,target),target);
  assert.equal(wire.listenerCount("tags"),0);
});

test("ore reference durations use the same tool requirement, not a blanket delay reduction",()=>{
  for (const [resource,pick,speed] of [["iron_ore","stone_pickaxe",4],
    ["deepslate_iron_ore","stone_pickaxe",4],["diamond_ore","iron_pickaxe",6],
    ["deepslate_diamond_ore","iron_pickaxe",6]]) {
    const {b,target,tags,stop}=rig(resource,pick);tags();
    const qualified=miningTarget(b,target);
    const time=t=>t.digTime(id(pick),false,false,false,[],{});
    const ticks=Math.ceil(target.hardness*30/speed);
    // Library rounding can add one tick, never subtract one.
    assert.ok(time(qualified)>=ticks*50 && time(qualified)<=(ticks+1)*50);
    assert.ok(time(target)>time(qualified));
    assert.deepEqual(qualified.harvestTools,target.harvestTools);
    stop();
  }
});

test("an iron pick cannot collect tagged obsidian; no dig even starts",async()=>{
  const {b,target,tags,actions,stop}=rig("obsidian","iron_pickaxe");tags();
  assert.equal((await mine(b,data,target)).ok,false);
  assert.deepEqual(actions,[]);
  stop();
});

test("dig owner module must be installed; legacy builtin cannot receive or start a leased action",async()=>{
  const {b,wire,actions,target,tags,stop}=rig("obsidian","diamond_pickaxe",stockDigging);
  try {
    tags();
    const result=await mine(b,data,target);
    assert.equal(result.ok,false);
    assert.equal(result.message,"Owned digging plugin is not installed");
    assert.deepEqual(actions,[]);
    assert.equal(b.targetDigBlock,null);
    assert.equal(wire.listenerCount("block_change"),0);
    assert.equal(wire.listenerCount("multi_block_change"),0);
  } finally {stop();}
});

async function fullTimer(t,tagged,report) {
  t.mock.timers.enable({apis:["setTimeout","setInterval"]});
  const trial=rig(), {b,target,tags,wire,actions,stop}=trial;
  if (tagged) tags();
  const expected=tagged?9400:75000;
  const pending=mine(b,data,target);
  await turn();
  assert.deepEqual(actions,[["block_dig",0]]);
  t.mock.timers.tick(expected-1);
  await turn();
  assert.deepEqual(actions,[["block_dig",0]]);
  t.mock.timers.tick(1);
  assert.deepEqual(actions,[["block_dig",0],["block_dig",2]]);
  report(trial);
  const result=await pending;
  for (const name of ["block_change","multi_block_change"]) assert.equal(wire.listenerCount(name),0);
  stop();
  return result;
}

test("native dig completes only at 188 ticks; a matching server update verifies the break",async t=>{
  const result=await fullTimer(t,true,({wire})=>wire.emit("block_change",{location:at,type:0}));
  assert.equal(result.ok,true);
});

test("without tags the native full 75s estimate survives the former 15s timeout",async t=>{
  const result=await fullTimer(t,false,({wire})=>wire.emit("multi_block_change",{
    chunkCoordinates:{x:-1,y:4,z:-1},records:[(14<<8)|(15<<4)]}));
  assert.equal(result.ok,true);
});

test("local predicted air and an unrelated server update cannot confirm obsidian",async t=>{
  const result=await fullTimer(t,true,({wire})=>{
    wire.emit("block_change",{location:at.offset(1,0,0),type:0});
    wire.emit("multi_block_change",{chunkCoordinates:{x:-1,y:4,z:-1},records:[0]});
  });
  assert.equal(result.ok,false);assert.match(result.message,/unconfirmed/);
});

test("physical obsidian gain also verifies the break when a block packet is absent",async t=>{
  const result=await fullTimer(t,true,({items})=>items.push({name:"obsidian",count:1}));
  assert.equal(result.ok,true);
});
