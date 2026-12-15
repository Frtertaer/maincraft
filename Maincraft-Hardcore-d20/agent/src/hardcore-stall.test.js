/** Synthetic clients only. Exercise production skill sites, never a socket. */
import test from "node:test";
import { prepareDigFixture } from "./hardcore-dig-fixture.mjs";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { Vec3 } from "vec3";
import dataFor from "minecraft-data";
import { observeTurns, markTurn, stallFields } from "./hardcore-stall.js";
import { progressionStep } from "./progression.js";
import { HardcoreSurvival } from "./hardcore-survival.js";
import { available, seen, go, craft } from "./hardcore-primitives.js";
import { digResource } from "./hardcore-mining.js";
import { phaseIron } from "./hardcore-overworld.js";
const data=dataFor("1.21.1");
const at=x=>new Vec3(x,16,0);
const names=["iron_ore","deepslate_iron_ore"];
function base() {
  const stock={},blocks=new Map(),b=new EventEmitter();
  prepareDigFixture(b);
  function place(x,name) {
    const d=data.blocksByName[name], position=at(x);
    const block={name,type:d.id,stateId:d.defaultState,position};
    blocks.set(x,block);
    return block;
  }
  Object.assign(b,{version:"1.21.1",_client:new EventEmitter(),health:20,food:20,
    game:{dimension:"overworld"},entity:{position:at(0).offset(.5,0,.5)},
    blockAt:p=>blocks.get(p.x),digTime:()=>50,
    findBlocks:({matching})=>[...blocks.values()].filter(b=>matching.includes(b.type)).map(b=>b.position),
    world:{raycast:(_,dir)=>blocks.get(dir.x>0?1:-1)},
    inventory:{items:()=>Object.entries(stock).map(([name,count])=>({name,count}))}});
  const g=new HardcoreSurvival({bot:b,memoryPath:null});
  g.stale=1;
  const t=observeTurns(b,g);
  const pad=n=>{for(let i=0;i<n;i++){t.begin();t.complete(false);}};
  return {b,g,t,pad,stock,place};
}
const blank={ore:"unsearched",smelt:"not_tried",nav:"none",guard:"none",food:"none",
  action:"other",repeat:"16_plus"};

test("D3 strict typed keys: missing, nested, unknown, extra and free-text values never serialize",()=>{
  assert.deepEqual(stallFields(blank),blank);
  for(const key of Object.keys(blank)) {
    const absent={...blank};delete absent[key];
    for(const bad of [absent,...[null,1,[blank[key]],"unknown",blank[key]+"\nPRIVATE"].map(v=>({...blank,[key]:v}))])
      assert.equal(stallFields(bad),undefined);
  }
  for(const bad of [null,[],{...blank,extra:"PRIVATE"},Object.create(blank)])
    assert.equal(stallFields(bad),undefined);
});

test("D3 no partial windows or borrowed client state; a read failure never escapes into gameplay",()=>{
  const a=base(),b=base();
  a.pad(31);b.pad(32);
  a.t.begin();markTurn(a.b,"smelt");markTurn(a.b,"blocked");
  assert.equal(a.t.summary(),undefined);
  assert.deepEqual(b.t.summary(),blank);
  a.t.complete(false);
  assert.equal(a.t.summary().smelt,"no_gain");
  b.g.status=()=>{throw Error("PRIVATE");};
  b.pad(1);assert.equal(b.t.summary(),undefined);
});

test("D3 real scan distinguishes visibility before cooldown from empty; no inference from inventory or stage",()=>{
  const {b,t,stock,pad,place}=base();pad(32);
  t.begin();stock.raw_iron=3;stock.iron_ingot=3;
  seen(b,data,["diamond_ore"]);t.complete(false);
  assert.deepEqual(t.summary(),blank);
  t.begin();assert.deepEqual(seen(b,data,names),[]);t.complete(false);
  assert.equal(t.summary().ore,"scan_empty");
  place(1,"deepslate_iron_ore");
  const s={skip:new Map([[at(1).toString(),Date.now()+10000]])};
  t.begin();assert.equal(seen(b,data,names).find(x=>available(s,x)),undefined);t.complete(false);
  assert.equal(t.summary().ore,"seen");assert.equal(t.summary().action,"survey");
  pad(33);assert.equal(t.summary().ore,"seen");
});

test("D3 real dig needs matching server air and a new raw drop after the dig began",async()=>{
  for(const mode of ["packet","prediction","different","prior","both"]) {
    const {b,t,stock,pad,place}=base();pad(31);
    const ore=place(1,"iron_ore");
    b.dig=async()=>{
      place(1,"air");
      if (mode!=="prediction") b._client.emit("block_change",{location:at(mode==="different"?2:1),type:0});
      if (mode!=="packet"&&mode!=="prior") stock.raw_iron=1;
    };
    t.begin();seen(b,data,names);
    if(mode==="prior") stock.raw_iron=1;
    assert.equal((await digResource(b,data,ore)).ok,true);
    t.complete(false);
    assert.equal(t.summary().ore,mode==="both"?"gained":"seen",mode);
    assert.equal(b._client.listenerCount("block_change"),0);
  }
});

test("D3 real phaseIron counts a completed smelt call, not the furnace API's assertion alone",async()=>{
  for(const gains of [false,true]) {
    const {b,t,stock,pad,place}=base();pad(31);
    Object.assign(stock,{stone_pickaxe:1,stick:2,coal:2,raw_iron:3});
    place(1,"crafting_table");place(-1,"furnace");
    const result={name:"iron_ingot",count:3};
    b.openFurnace=async()=>({outputItem:()=>result,close(){},takeOutput:async()=>{
      if(gains) stock.iron_ingot=3;
      return result;
    }});
    t.begin();const step=await phaseIron(b,data,{});t.complete(false);
    assert.ok(step.ok,step.message);
    assert.equal(t.summary().ore,"unsearched");
    assert.equal(t.summary().smelt,gains?"gain":"no_gain");
    assert.equal(t.summary().action,"smelt");
    pad(40);assert.equal(t.summary().smelt,gains?"gain":"no_gain");
  }
});

test("D3 actual go checks displacement and measured goal; blocked plus moved expires after 32 completed turns",async()=>{
  const {b,t,pad}=base();pad(31);
  b.pathfinder={setGoal(){queueMicrotask(()=>b.emit("goal_reached"));}};
  t.begin();assert.equal((await go(b,data,at(5),.5)).ok,false);t.complete(false);
  assert.equal(t.summary().nav,"blocked");
  b.pathfinder.setGoal=()=>{b.entity.position=at(5);queueMicrotask(()=>b.emit("goal_reached"));};
  t.begin();assert.equal((await go(b,data,at(5),.5)).ok,true);t.complete(false);
  assert.equal(t.summary().nav,"mixed");assert.equal(t.summary().action,"move");
  pad(30);assert.equal(t.summary().nav,"mixed");
  pad(1);assert.equal(t.summary().nav,"moved");
  pad(1);assert.equal(t.summary().nav,"none");
});

test("D3 guard-only turns, danger, provisions and mixed windows; timeout does not commit a partial turn",async()=>{
  const {b,g,t,stock,pad}=base();pad(31);
  g.running=true;g.emergency="PRIVATE_HAZARD";b.food=12;
  t.begin();assert.equal(await g.beforeStep("iron"),true);t.complete(true);
  assert.equal(t.summary().guard,"danger");
  assert.equal(t.summary().food,"needed");
  g.emergency=null;
  t.begin();g.data.recoveries++;t.complete(true);
  assert.equal(t.summary().guard,"mixed");assert.equal(t.summary().action,"guard");
  t.begin();stock.bread=1;g.data.forages++;t.complete(true);
  assert.equal(t.summary().food,"mixed");assert.equal(t.summary().action,"food");
  pad(31);
  assert.equal(t.summary().guard,"none");assert.equal(t.summary().food,"mixed");
  pad(1);assert.deepEqual(t.summary(),blank);
  t.begin();markTurn(b,"smelt");g.data.recoveries++;
  assert.deepEqual(t.summary(),blank);
});

test("D3 trailing same action/goal: 3, 4, 15, 16, retarget and confirmed guard progress",async()=>{
  const {b,t,g,pad}=base();pad(32);
  for(let n=1;n<=16;n++) {
    t.begin();await craft(b,data,"PRIVATE_TARGET");t.complete(false);
    assert.equal(t.summary().action,"craft");
    assert.equal(t.summary().repeat,n<4?"short":n<16?"4_15":"16_plus");
    assert.ok(!JSON.stringify(t.summary()).includes("PRIVATE"));
  }
  t.begin();await craft(b,data,"PRIVATE_NEW");t.complete(false);assert.equal(t.summary().repeat,"short");
  for(let n=1;n<=5;n++) {
    t.begin();await craft(b,data,"PRIVATE_NEW");g.stale=n===4?0:1;t.complete(false);
    if(n>=3) assert.equal(t.summary().repeat,n===3?"4_15":"short");
  }
});

test("D8 portal: crafting intent, malformed recipe and actual API entry are distinct",async()=>{
  const {phasePortal}=await import("./hardcore-portal.js");
  for (const mode of ["missing","malformed","absent","throw"]) {
    const {b,t,stock,pad}=base();pad(16);
    Object.assign(stock,{diamond_pickaxe:1,iron_ingot:1,flint:1});
    let calls=0;
    b.recipesFor=()=>mode==="missing"?[]:mode==="malformed"?[{}]:[{result:{count:1}}];
    if (mode!=="absent") b.craft=async()=>{calls++;throw Error("PRIVATE");};
    for (let i=0;i<16;i++) {
      t.begin();
      if (mode==="missing") assert.equal((await phasePortal(b,data,{})).ok,false);
      else await assert.rejects(phasePortal(b,data,{}));
      t.complete(false);
    }
    assert.equal(calls,mode==="throw"?16:0);
    assert.deepEqual(t.summary(),{...blank,action:"craft",branch:"ignite",craft:calls?"call":"pre"});
  }
});

test("D8 only the committed same-target suffix; earlier craft gains and different branches are not hidden",()=>{
  const {b,t,g,pad}=base();pad(32);
  const step=(path,item="PRIVATE",earlier=false)=>{
    t.begin();markTurn(b,"portalBranch",path);
    if (earlier) {
      markTurn(b,"craft","PRIVATE_OTHER");markTurn(b,"craftCall");markTurn(b,"craftDelta",4);
    }
    markTurn(b,"craft",item);t.complete(false);
  };
  step("metal","PRIVATE",true);
  for (let i=0;i<14;i++) step("station");
  assert.equal(t.summary().craft,undefined);
  step("station");
  assert.deepEqual(t.summary(),{...blank,action:"craft",branch:"mixed",craft:"some_delta"});
  step("station");
  const prior={...blank,action:"craft",branch:"station",craft:"pre"};
  assert.deepEqual(t.summary(),prior);
  t.begin();markTurn(b,"portalBranch","vessel");markTurn(b,"craft","PRIVATE_NEW");
  assert.deepEqual(t.summary(),prior);
  t.complete(false);assert.equal(t.summary().branch,undefined);
  for (let i=0;i<16;i++) step("PRIVATE_BRANCH");
  assert.equal(t.summary().branch,"unknown");
  assert.doesNotMatch(JSON.stringify(t.summary()),/PRIVATE/);
  g.stale=0;step("station");assert.equal(t.summary().craft,undefined);
});

test("D8 measured delta is not the same as a successful return or a submitted craft",()=>{
  const {b,t,pad}=base();pad(32);
  const one=added=>{
    t.begin();markTurn(b,"portalBranch","vessel");markTurn(b,"craft","PRIVATE");
    markTurn(b,"craftCall");if(added!==undefined) markTurn(b,"craftDelta",added);
    t.complete(false);
  };
  for (let i=0;i<16;i++) one(0);
  assert.deepEqual(t.summary(),{...blank,action:"craft",branch:"vessel",craft:"flat"});
  one(undefined);assert.equal(t.summary().craft,"mixed");
  one(1);assert.equal(t.summary().craft,"some_delta");
  for (let i=0;i<15;i++) one(1);
  assert.equal(t.summary().craft,"delta");
  one("PRIVATE");assert.equal(t.summary().craft,"unknown");
});

test("D11 early witness allows only exact enums on a repeated unmarked turn",()=>{
  for (const early of ["pickup","survey","route","station","turn","guard_only","no_catch","mixed"]) {
    assert.deepEqual(stallFields({...blank,early}),{...blank,early});
    for (const d of [{...blank,early,repeat:"short"}, {...blank,early,action:"craft"},
      {...blank,early,action:"move"}, {...blank,early,branch:"station",craft:"call"}]) {
      assert.equal(stallFields(d),undefined);
    }
  }
  for (const early of ["PRIVATE","pickup\nPRIVATE",null,true,7,["pickup"],{name:"pickup"}])
    assert.equal(stallFields({...blank,early}),undefined);
});

test("D11 early witness needs all latest 16 completed turns; catches cannot become action or pending proof",()=>{
  const {b,t}=base();const finish=({entered=true,site,guard,step,action}={})=>{
    t.begin();
    if(entered)markTurn(b,"turnEntered");
    if(site)markTurn(b,"earlySite",site);
    if(guard)markTurn(b,"guardCaught");
    if(action)markTurn(b,action);
    if(step)markTurn(b,"turnCaught");
    t.complete(false);
  };
  for(let i=0;i<31;i++)finish({site:"route",step:true});
  assert.equal(t.summary(),undefined);
  finish({site:"survey",step:true});
  assert.deepEqual(t.summary(),{...blank,early:"mixed"});
  for(let i=0;i<16;i++)finish({site:"pickup",guard:true,step:true});
  assert.deepEqual(t.summary(),{...blank,early:"pickup"});
  t.begin();
  markTurn(b,"turnEntered");markTurn(b,"earlySite","station");markTurn(b,"turnCaught");
  assert.deepEqual(t.summary(),{...blank,early:"pickup"},"pending turn is not in the ring");
  assert.deepEqual(t.recent(),{last:"other",pending:"other"},"FATAL input unchanged");
  t.complete(false);
  for(let i=0;i<16;i++)finish({guard:true});
  assert.deepEqual(t.summary(),{...blank,early:"guard_only"});
  for(let i=0;i<16;i++)finish();
  assert.deepEqual(t.summary(),{...blank,early:"no_catch"});
  for(let i=0;i<16;i++)finish({site:"PRIVATE",step:true});
  assert.deepEqual(t.summary(),{...blank,early:"turn"});
  finish({entered:false,guard:true,step:true});
  assert.deepEqual(t.summary(),blank,"one missing entry proof suppresses only the extra field");
  for(let i=0;i<16;i++)finish({site:"pickup",action:"move",step:true});
  assert.deepEqual(t.summary(),{...blank,action:"move"},"exception after a mark preserves that action");
});

test("D11 production pickup distinguishes a lexical predicate fault from a suppressed decoder fault",async()=>{
  for(const payload of ["PRIVATE survey station route","PRIVATE pick item","PRIVATE exception"]) {
    const {b,g,t}=base();
    // Decode succeeds and the real isLog predicate throws after the decoder scope.
    b.entities={drop:{position:b.entity.position.offset(1,0,0),
      getDroppedItem(){return {get name(){throw Error(payload);}};}}};
    for(let i=0;i<32;i++) {
      t.begin();
      const step=await progressionStep(b,data,{guard:g});
      assert.equal(step.ok,false);
      assert.equal(step.message,payload);
      t.complete(false);
    }
    const summary=t.summary();
    assert.deepEqual(summary,{...blank,early:"pickup"});
    assert.doesNotMatch(JSON.stringify(summary),/PRIVATE/);
  }
  const {b,g,t}=base();
  b.pathfinder={movements:{}};
  let decoded=0;
  b.entities={drop:{position:b.entity.position.offset(1,0,0),
    getDroppedItem(){decoded++;throw Error("PRIVATE incomplete item stack");}}};
  for(let i=0;i<32;i++) {
    t.begin();
    const step=await progressionStep(b,data,{guard:g});
    assert.equal(step.ok,false);
    assert.equal(step.message,"search for visible trees: no fresh connected waypoint");
    t.complete(false);
  }
  assert.equal(decoded,32,"decoder ran, not merely rejected by preflight");
  assert.deepEqual(t.summary(),{...blank,nav:"blocked",action:"move"});
});

test("post-ore witness requires a committed good anchor, eight named turns, and no committed gear",()=>{
  function timeline() {
    const {b,t,pad}=base();
    pad(32);
    const run=(kind,step,guard=false)=>{
      t.begin();
      if(kind!==undefined)markTurn(b,"oreWork",kind);
      t.complete(guard,step);
    };
    return {b,t,run};
  }
  let x=timeline();
  for(let i=0;i<8;i++)x.run("seek",{ok:true});
  assert.equal(x.t.summary().post_ore,undefined);
  x.t.begin(); markTurn(x.b,"oreWork","target");
  assert.equal(x.t.summary().post_ore,undefined,"pending gather cannot anchor");
  x.t.complete(false,{ok:true,milestone:"DIAMOND_ORE"});
  for(let i=0;i<7;i++)x.run("handles",{ok:false});
  assert.equal(x.t.summary().post_ore,undefined);
  x.t.begin(); markTurn(x.b,"oreWork","handles");
  assert.equal(x.t.summary().post_ore,undefined,"pending branch cannot be the eighth");
  x.t.complete(false,{ok:false});
  assert.equal(x.t.summary().post_ore,"handles","branch completed, not successful log retrieval");
  assert.deepEqual(x.t.recent(),{last:"other",pending:"none"},"no FATAL field change");
  x.run(undefined,{ok:true,milestone:"DIAMOND_GEAR"});
  for(let i=0;i<8;i++)x.run("seek",{ok:true});
  assert.equal(x.t.summary().post_ore,undefined);
  for(const anchor of [{ok:false,milestone:"DIAMOND_ORE"},{ok:true,milestone:"DIAMOND_GEAR"}]) {
    x=timeline();x.run("target",anchor);
    for(let i=0;i<8;i++)x.run("seek",{ok:false});
    assert.equal(x.t.summary().post_ore,undefined);
  }
  x=timeline();x.run("seek",{ok:true,milestone:"DIAMOND_ORE"});
  for(let i=0;i<8;i++)x.run("seek",{ok:true});
  assert.equal(x.t.summary().post_ore,undefined);
});

test("post-ore compares the completed branch receipt, not the last generic move, and all turns count",()=>{
  function measure(seq) {
    const {b,t,pad}=base();pad(32);
    t.begin();markTurn(b,"oreWork","target");t.complete(false,{ok:true,milestone:"DIAMOND_ORE"});
    for(const [kind,result] of seq) {
      t.begin();
      if(kind)markTurn(b,"oreWork",kind);
      if(result==="guard")t.complete(true);
      else {
        markTurn(b,"move");
        t.complete(false,{ok:result,...(kind==="target"&&result?{milestone:"DIAMOND_ORE"}:{})});
      }
    }
    return t.summary();
  }
  const search=Array(8).fill(["seek",true]), blocked=Array(8).fill(["seek",false]),
    target=Array(8).fill(["target",true]),guard=Array(4).fill([undefined,"guard"]);
  assert.equal(measure(search).post_ore,"seek_reached");
  assert.equal(measure(blocked).post_ore,"seek_unconfirmed");
  assert.equal(measure(target).post_ore,"target","later ore milestones do not reset the interval");
  assert.equal(measure([...search,...guard]).post_ore,"mixed","strict two-thirds and overrides in denominator");
  assert.equal(measure([...search,[...search[0]],...guard]).post_ore,"seek_reached");
  assert.equal(measure([...search.slice(1),...Array(20).fill([undefined,true])]).post_ore,undefined);
  assert.equal(measure([...target,["PRIVATE",true]]).post_ore,undefined,"ambiguous receipt suppresses only extra");
  for(const post_ore of ["seek_reached","seek_unconfirmed","target","handles","mixed"])
    assert.equal(stallFields({...blank,post_ore}).post_ore,post_ore);
  for(const post_ore of ["PRIVATE","target\nPRIVATE",42,null,["seek_reached"],{mode:"target"}])
    assert.equal(stallFields({...blank,post_ore}),undefined);
});
