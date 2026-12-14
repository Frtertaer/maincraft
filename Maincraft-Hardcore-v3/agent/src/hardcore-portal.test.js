import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import minecraftData from "minecraft-data";
import { Vec3 } from "vec3";
import WorldSync from "prismarine-world/src/worldsync.js";
import makeBlock from "prismarine-block";
import pathfinder from "mineflayer-pathfinder";
import { phasePortal, transit } from "./hardcore-portal.js";
import { phaseReturn } from "./hardcore-nether.js";
import { progressionStep, detectPhase } from "./progression.js";

const data=minecraftData("1.21.1"),Block=makeBlock(data);
const directions=[[1,0],[0,1],[-1,0],[0,-1]];

// LABEL: synthetic client fixture, not a Paper run. Collision shapes, cursor
// raycasts and A* are real; player movement, item consumption, portal creation
// and incoming dimension events are simulated only after their preconditions.
function world(index=0, settings={}) {
  const b=new EventEmitter(), map=new Map(), actions=[], moves=[];
  const inventory={obsidian:10,cobblestone:3,flint_and_steel:1};
  const state={boss:{},proof:{deaths:0}};
  const [dx,dz]=directions[index];
  const base=new Vec3(0,64,0);
  const local=(u,y,front=0)=>base.offset(dx*(1-front)-dz*(u-1),y-1,dz*(1-front)+dx*(u-1));
  const set=(p,name)=>map.set(p.toString(),{p,name});
  // Force this orientation without changing any sensor response on demand.
  for (const [x,z] of directions) if(x!==dx || z!==dz) set(base.offset(x,-1,z),"bedrock");
  const blockAt=pos=>{
    const p=pos.floored();
    const name=map.get(p.toString())?.name ?? (p.y<64?"dirt":"air");
    const block=Block.fromStateId(data.blocksByName[name].defaultState,0);
    block.position=p;
    return block;
  };
  const requireFace=(ref,dir)=>{
    const from=b.entity.position.offset(0,1.62,0);
    const cursor=ref.position.offset(0.5,0.5,0.5).plus(dir.scaled(0.5));
    const delta=cursor.minus(from);
    assert.ok(delta.norm()<=4.5, "out of reach "+cursor);
    const hit=b.world.raycast(from,delta.unit(),delta.norm()+0.01);
    assert.ok(hit?.position.equals(ref.position),"occluded support "+ref.position);
    assert.deepEqual([[0,-1,0],[0,1,0],[0,0,-1],[0,0,1],[-1,0,0],[1,0,0]][hit.face],
      [dir.x || 0,dir.y || 0,dir.z || 0],"wrong support face");
    assert.ok(hit.intersect.distanceTo(cursor)<0.02);
  };
  const obsidian=[local(1,0),local(2,0),local(1,4),local(2,4)];
  const inside=[];
  for (const y of [1,2,3]) {
    obsidian.push(local(0,y),local(3,y));
    inside.push(local(1,y),local(2,y));
  }
  Object.assign(b,{
    version:"1.21.1",registry:data,game:{dimension:"overworld",gameMode:"survival",minY:-64},
    health:20,food:20,isAlive:true,entities:{},world:new WorldSync(),
    entity:{position:base.offset(0.5,0,0.5),eyeHeight:1.62,onGround:true,effects:{}},
    clearControlStates(){}, blockAt,
    findBlocks:({matching})=>[...map.values()].filter(o=>matching.includes(data.blocksByName[o.name].id)).map(o=>o.p),
    inventory:{items:()=>Object.entries(inventory).filter(([,n])=>n>0)
      .map(([name,count])=>({name,count,type:data.itemsByName[name].id}))},
    tool:{equipForBlock:async()=>{}},
    async equip(item) {
      this.heldItem=item;
      if (settings.damageBeforeIgnition && item.name==="flint_and_steel") set(local(0,1),"air");
    },
    async dig(block) {
      assert.equal(block.name,"dirt");
      assert.ok(!block.position.equals(this.entity.position.floored().offset(0,-1,0)));
      set(block.position,"air");
    },
    async placeBlock(ref,dir) {
      requireFace(ref,dir);
      const p=ref.position.plus(dir), item=this.heldItem.name;
      assert.equal(blockAt(p).name,"air");
      assert.ok(inventory[item]>0);
      assert.ok(!p.equals(this.entity.position.floored()) && !p.equals(this.entity.position.floored().offset(0,1,0)));
      if (settings.rejectAt===actions.length) {settings.rejectAt=null;return;}
      set(p,item); inventory[item]--; actions.push({p,item,stand:this.entity.position.floored()});
    },
    async activateBlock(ref,dir) {
      requireFace(ref,dir);
      assert.equal(b.heldItem.name,"flint_and_steel");
      assert.equal(actions.length,13);
      assert.ok(obsidian.every(p=>blockAt(p).name==="obsidian"));
      assert.ok(inside.every(p=>blockAt(p).name==="air"));
      actions.push({item:"ignite"});
      for (const p of inside.slice(0,settings.portalSize??6)) set(p,"nether_portal");
    }
  });
  b.world.getBlock=blockAt;
  pathfinder.pathfinder(b);
  b.pathfinder.movements.maxDropDown=2;
  b.pathfinder.setGoal=g=>{
    if (!g) return;
    const m=b.pathfinder.movements;
    assert.equal(m.canDig,false);
    assert.equal(m.countScaffoldingItems(),0);
    const path=b.pathfinder.getPathFromTo(m,b.entity.position,g,
      {optimizePath:false,searchRadius:8,tickTimeout:1000,timeout:1000}).next().value.result;
    assert.equal(path.status,"success","A* could not reach "+[g.x,g.y,g.z]);
    for (const node of path.path) {
      assert.equal(node.toBreak.length+node.toPlace.length,0);
      assert.equal(blockAt(new Vec3(node.x,node.y-1,node.z)).boundingBox,"block");
    }
    const last=path.path.at(-1);
    assert.ok(last && g.isEnd(last));
    b.entity.position=new Vec3(last.x+0.5,last.y,last.z+0.5);
    moves.push(b.entity.position.floored());
    queueMicrotask(()=>{
      b.emit("goal_reached");
      if (blockAt(b.entity.position).name!=="nether_portal") return;
      if (settings.transition==="padRemoved") { set(b.entity.position.floored(),"air");return; }
      b.game.dimension=b.game.dimension==="overworld"?"the_nether":"overworld";
      if (settings.transition!=="silent") b.emit("game");
    });
  };
  return { b,state,set,local,inside,inventory,actions,moves };
}

for (const index of directions.keys()) test("synthetic: legitimate portal geometry and route "+index,async()=>{
  const { b,state,inventory,actions,moves,local }=world(index);
  const r=await progressionStep(b,data,state);
  assert.equal(r.milestone,"PORTAL",r.message);
  assert.equal(b.game.dimension,"overworld");
  assert.equal(detectPhase(b,state),"portal");
  assert.equal(inventory.obsidian,0);
  assert.equal(inventory.cobblestone,0);
  assert.equal(actions.filter(a=>a.item==="obsidian").length,10);
  assert.equal(actions.at(-1).item,"ignite");
  assert.deepEqual(moves,[local(3,3,1),local(1,1,1)]);
  assert.equal(b.pathfinder.movements.canDig,true);
  assert.equal(b.listenerCount("game"),0);
});

test("synthetic: interruption resumes exactly at the unacknowledged block",async()=>{
  const { b,state,actions,inventory }=world(0,{rejectAt:9});
  assert.equal((await phasePortal(b,data,state)).ok,false);
  assert.equal(actions.length,9);assert.equal(state.portal,undefined);
  assert.equal((await phasePortal(b,data,state)).milestone,"PORTAL");
  assert.equal(new Set(actions.slice(0,-1).map(a=>a.p.toString())).size,13);
  assert.equal(inventory.obsidian,0);
});

test("synthetic: no ignition on a corrected frame and no credit for one portal cell",async()=>{
  for (const options of [{damageBeforeIgnition:true},{portalSize:1}]) {
    const {b,state,actions}=world(0,options);
    const r=await phasePortal(b,data,state);
    assert.equal(r.ok,false,r.message);
    assert.equal(state.portal,undefined);assert.equal(r.milestone,undefined);
    assert.equal(actions.at(-1).item==="ignite",!options.damageBeforeIgnition);
    assert.equal(b.game.dimension,"overworld");
  }
});

test("synthetic: both entry and return require the new dimension's game event",async()=>{
  const { b,state,local }=world();
  assert.equal((await progressionStep(b,data,state)).milestone,"PORTAL");
  const inbound=await progressionStep(b,data,state);
  assert.equal(inbound.milestone,"NETHER",inbound.message);
  assert.equal(detectPhase(b,state),"blaze");
  assert.equal((await transit(b,data,state.portal,"the_nether",state)).ok,false);
  b.entity.position=local(1,1,1).offset(0.5,0,0.5);
  state.netherTrail=[local(1,1,0)];
  state.netherGate=local(1,1,0);
  const outbound=await phaseReturn(b,data,state);
  assert.equal(outbound.milestone,"RETURN_OVERWORLD",outbound.message);
  assert.deepEqual(state.netherTrail,[]);
  assert.equal(b.listenerCount("game"),0);
});

test("synthetic: arrival without game event and disappearing pad cannot produce NETHER",async()=>{
  for (const transition of ["padRemoved","silent"]) {
    const { b,state }=world(0,{transition});
    assert.equal((await phasePortal(b,data,state)).milestone,"PORTAL");
    const r=await phasePortal(b,data,state);
    assert.equal(r.ok,false);assert.equal(r.milestone,undefined);
    assert.equal(b.listenerCount("game"),0);
  }
});

test("synthetic: cut an enclosed 2-high tunnel into a portal chamber, preserve footing",async()=>{
  const { b,state,set,local,actions }=world();
  for(let x=-3;x<=3;x++)for(let y=64;y<=67;y++)for(let z=-3;z<=3;z++){
    if(x===0 && z===0 && y<=65) continue;
    set(new Vec3(x,y,z),"dirt");
  }
  for(let tick=0;tick<36 && !state.portal;tick++){
    const step=await phasePortal(b,data,state);
    assert.ok(step.ok,step.message);
    assert.equal(b.blockAt(local(1,0,1)).name,"dirt");
  }
  assert.equal(actions.at(-1)?.item,"ignite");
  assert.ok(state.portal);
});
