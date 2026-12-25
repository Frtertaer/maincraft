import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import { EventEmitter } from "node:events";
import { setImmediate as flush } from "node:timers/promises";
import { Vec3 } from "vec3";

const v=(x,y,z)=>new Vec3(x,y,z), eq=assert.deepEqual, ok=(b,m)=>assert.ok(b,m), kk=(x,y,z)=>`${x},${y},${z}`;
const lines=(s)=>(s.endsWith("\n")?s.slice(0,-1):s).split("\n").length;
const settle=async(n=6)=>{for(let i=0;i<n;i+=1)await flush();};
const warnings=[], onWarn=(w)=>{if(w?.name==="MaxListenersExceededWarning")warnings.push(w.message);}; let warnAttached=false;
before(()=>{if(process.listenerCount("warning")<process.getMaxListeners()){process.on("warning",onWarn);warnAttached=true;}});
after(()=>{if(warnAttached)process.off("warning",onWarn);eq(warnings,[]);});
const ledger=[], ironDelta=(items)=>{const it=items.find((i)=>i.name==="iron_pickaxe")||{};return [it.used||0,it.durabilityUsed||0];};
const note=(label,o)=>{ledger.push({label,max:o.max??0,wet:o.wet??0,iron:o.iron??[0,0],sneak:o.sneak??0,bal:o.bal!==false,listen:o.listen??0});eq([o.max<=2,o.wet,o.iron,o.sneak,o.bal!==false,o.listen],[true,0,[0,0],0,true,0],label);};
function suite(name,run){test(name,async()=>{const fails=[],check=async(label,probe)=>{try{await probe();}catch(e){fails.push(`${label} -> ${e.message}`);}};await run(check);await settle();if(fails.length)assert.fail(fails.join("\n"));});}

const SURL=new URL("../src/stages/overworld/speedrun-cast.js",import.meta.url), S=await import(SURL);
const PURL=new URL("../src/stages/overworld/portal.js",import.meta.url);
const rep=(s,a,b)=>{if(!s.includes(a))throw new Error(`anchor missing: ${a.slice(0,80)}`);return s.replace(a,b);};
const P_IMPORT='import { executeSpeedrunCastStep } from "./speedrun-cast.js";';
const M_IMPORT='import * as __qaCast from "./speedrun-cast.js";\nconst executeSpeedrunCastStep = (...a) => { const c = a[3] && a[3].__qaCounter; if (c) c.calls += 1; const f = a[3] && a[3].__qaSrStep; return typeof f === "function" ? f(...a) : __qaCast.executeSpeedrunCastStep(...a); };';
async function loadPortal(tag,transform){
 const raw=readFileSync(PURL,"utf8"), src=transform?transform(raw):raw;
 const body=rep(rep(src,P_IMPORT,M_IMPORT),"async function runLavaMold(","export async function runLavaMold(");
 const url=new URL(PURL.href+`?qa-m2b66-${tag}`);
 const hook=registerHooks({load(id,ctx,next){const mod=next(id,ctx);if(id===url.href)return{...mod,source:body};return mod;}});
 try{return await import(url.href);}finally{hook.deregister();}
}
let P=null;

const BLK=(name,empty,sky)=>({name,boundingBox:empty?"empty":"block",waterlogged:false,skyLight:sky,metadata:0,stateProperties:{level:0},_properties:{level:"0"},getProperties(){return {...this._properties};}});
function mkCtl(seq){
 const counter={calls:0,legacy:0}, items=[{name:"iron_pickaxe",count:1,maxDurability:250,durabilityUsed:0,used:0},{name:"water_bucket",count:1},{name:"bucket",count:0}];
 const air=BLK("air",true,15), stone=BLK("stone",false,0), sneakTrue=[], logs=[]; let actN=0, deactN=0;
 const list=Array.isArray(seq)?seq:null, single=Array.isArray(seq)?null:seq, bot=new EventEmitter();
 Object.assign(bot,{
  entity:{position:v(10,68,10),eyeHeight:1.62,onGround:true,isInLava:false},health:20,
  inventory:{items:()=>items,slots:[]},heldItem:null,_toolLock:false,_sneak:false,
  getControlState:(n)=>(n==="sneak"?!!bot._sneak:false),
  setControlState:(n,on)=>{if(n==="sneak"){bot._sneak=!!on;if(on)sneakTrue.push(1);}},
  blockAt:(p)=>(Math.floor(p.y)>=68?air:stone),lookAt:async()=>{},equip:async(it)=>{bot.heldItem=it;return true;},
  activateItem:async()=>{actN+=1;return true;},deactivateItem:()=>{deactN+=1;},placeBlock:async()=>true,
 });
 const state={_speedrunCast:{}}, ctx={state,mcData:{itemsByName:{},blocksByName:{}},gotoBudget:{count:0,used:0,max:2},log:(s)=>{logs.push(String(s));},sleep:async()=>{},executeAction:async()=>({ok:true}),
  __qaCounter:counter,__qaSrStep:async()=>{const s=list?(counter.calls-1<list.length?list[counter.calls-1]:list[list.length-1]):(typeof single==="function"?single(counter.calls):single);return s;},
  castPortalLavaMold:async()=>{counter.legacy+=1;return{ok:true,went:true,message:"legacy-lava-mold"};}};
 const pool={key:"qa-m2b66-pool",pos:{x:10,y:67,z:10},sources:[]};
 async function run(mod){const gb={count:0,used:0,max:2};ctx.gotoBudget=gb;const t0=Date.now();const r=await mod.runLavaMold(bot,ctx,pool,{active:false,gotoBudget:gb});return{r,counter,gb,ms:Date.now()-t0,state,items,bot,logs,sneakTrue,actN,deactN,iron:ironDelta(items),listen:bot.listenerCount("blockUpdate")};}
 return {run,counter,state,pool};
}

const FLUID=/^(water|flowing_water|lava|flowing_lava|bubble_column)$/, HOT=/^(lava|flowing_lava|fire|soul_fire|magma_block|campfire|soul_campfire|powder_snow)$/;
const EMPTY=/^(air|cave_air|void_air|water|flowing_water|lava|flowing_lava|bubble_column|short_grass|tall_grass|nether_portal)$/;
function W(name,o={}){const lvl=o.level??0,empty=EMPTY.test(name),b={name,boundingBox:o.bb??(empty?"empty":"block"),waterlogged:!!o.wl,metadata:lvl,skyLight:o.skyLight??(empty&&!FLUID.test(name)?15:0),stateProperties:FLUID.test(name)?{level:lvl}:undefined,_properties:FLUID.test(name)?{level:String(lvl)}:{}};b.getProperties=()=>({...b._properties});return b;}
const AIR=W("air"),STONE=W("stone"),LAVA=W("lava"),WATER=W("water"),OBS=W("obsidian");
const withPos=(b,x,y,z)=>Object.assign(Object.create(b),{position:new Vec3(x,y,z)});

function mkWorld(){
 const SIZE=21,x0=137,z0=211,y0=67,blocks=new Map(),sources=[],put=(x,y,z,b)=>blocks.set(kk(x,y,z),b);
 for(let x=x0;x<=x0+4;x+=1)for(let z=z0;z<=z0+2;z+=1){put(x,y0,z,LAVA);sources.push({x,y:y0,z});}
 put(x0+2,y0+1,z0+3,STONE);
 for(let x=x0;x<=x0+SIZE;x+=1)for(let z=z0+4;z<=z0+4+SIZE;z+=1)put(x,y0,z,STONE);
 return {blocks,sources,pool:{key:"qa-m2b66-lake",pos:{x:x0+2.5,y:y0,z:z0+1.5},sources},x0,z0,y0,SIZE,start:[x0+SIZE+0.5,y0+1,z0+4+SIZE+0.5],stand:{x:x0+2,y:y0+1,z:z0+4}};
}
function mkSim(w){
 let sim=0,actN=0,deactN=0,maxHop=0;
 const logs=[],gotoLog=[],wet=[],scoops=[],pours=[],sneaks=[],sneakTrue=[],items=[{name:"iron_pickaxe",count:1,maxDurability:250,durabilityUsed:0,used:0},{name:"water_bucket",count:1},{name:"bucket",count:0}];
 const item=(n)=>items.find((i)=>i.name===n), worldAt=(x,y,z)=>w.blocks.get(kk(x,y,z))||AIR, bot=new EventEmitter();
 const consume=()=>{const wb=item("water_bucket");if(wb&&wb.count>0)wb.count-=1;let bk=item("bucket");if(!bk){bk={name:"bucket",count:0};items.push(bk);}bk.count+=1;if(bot.heldItem?.name==="water_bucket")bot.heldItem=bk;};
 const leak=(x,y,z)=>[worldAt(x,y,z),worldAt(x,y+1,z)].some((q)=>q.waterlogged||FLUID.test(q.name)||HOT.test(q.name));
 Object.assign(bot,{
  entity:{position:v(...w.start),eyeHeight:1.62,onGround:true,isInLava:false},health:20,
  inventory:{items:()=>items,slots:[]},heldItem:null,_toolLock:false,_sneak:false,
  getControlState:(n)=>(n==="sneak"?!!bot._sneak:false),
  setControlState:(n,on)=>{if(n==="sneak"){bot._sneak=!!on;sneaks.push(!!on);if(on)sneakTrue.push(1);}},
  blockAt:(p)=>{const x=Math.floor(p.x),y=Math.floor(p.y),z=Math.floor(p.z);return withPos(worldAt(x,y,z),x,y,z);},
  lookAt:async(pt)=>{bot._aim=pt;},equip:async(it)=>{bot.heldItem=it;return true;},
 });
 bot.activateItem=async()=>{
  actN+=1;const h=bot.heldItem?.name||"",aim=bot._aim,tx=Math.floor(aim.x),ty=Math.floor(aim.y),tz=Math.floor(aim.z),k=kk(tx,ty,tz);
  if(h==="water_bucket"){
   pours.push(k);consume();w.blocks.set(k,WATER);
   let n=0;for(const [dx,dz] of [[1,0],[-1,0],[0,1],[0,-1],[1,1],[-1,1],[1,-1],[-1,-1]]){const ox=tx+dx,oz=tz+dz;if(ox===w.stand.x&&oz===w.stand.z)continue;if(n<8){w.blocks.set(kk(ox,ty-1,oz),OBS);n+=1;}}
  }else if(h==="bucket"){
   const cur=worldAt(tx,ty,tz);scoops.push({cell:k,cur:cur.name});
   if(cur.name==="water"){w.blocks.set(k,AIR);const bk=item("bucket");bk.count-=1;let wb=item("water_bucket");if(!wb){wb={name:"water_bucket",count:0};items.push(wb);}wb.count+=1;bot.heldItem=wb;}
  }else throw new Error(`unexpected activate ${h}`);
  return true;
 };
 bot.deactivateItem=()=>{deactN+=1;}; bot.placeBlock=async()=>true;
 const counter={calls:0,legacy:0}, state={_speedrunCast:{}};
 const ctx={state,mcData:{itemsByName:{},blocksByName:{}},gotoBudget:{count:0,used:0,max:2},log:(s)=>logs.push(String(s)),sleep:async(ms)=>{sim+=ms;},
  __qaCounter:counter,castPortalLavaMold:async()=>{counter.legacy+=1;return{ok:true,went:true,message:"legacy-lava-mold"};},
  executeAction:async(_b,cmd)=>{
   if(cmd.type==="equip")return{ok:true};
   if(cmd.type!=="goto")return{ok:false,message:`bad ${cmd?.type}`};
   const tx=Math.floor(cmd.x),ty=Math.floor(cmd.y),tz=Math.floor(cmd.z);gotoLog.push({x:cmd.x,y:cmd.y,z:cmd.z});
   if(leak(tx,ty,tz))wet.push(kk(tx,ty,tz));
   const cx=Math.floor(bot.entity.position.x),cz=Math.floor(bot.entity.position.z),dist=Math.abs(tx-cx)+Math.abs(tz-cz);
   if(dist>4)return{ok:false,reason:"timeout",message:"goto timed out"};
   maxHop=Math.max(maxHop,dist);bot.entity.position=v(cmd.x,cmd.y,cmd.z);return{ok:true,message:"arrived"};
  }};
 return {bot,ctx,state,counter,items,item,w,logs,gotoLog,wet,scoops,pours,sneaks,sneakTrue,worldAt,get actN(){return actN;},get deactN(){return deactN;},get sim(){return sim;},get maxHop(){return maxHop;},listeners:()=>bot.listenerCount("blockUpdate")};
}
async function drivePortal(s,{maxTicks=20}={}){
 const out=[]; let maxBudget=0,maxGotos=0;
 for(let i=0;i<maxTicks;i+=1){
  const gb={count:0,used:0,max:2};s.ctx.gotoBudget=gb;
  const c0=s.counter.calls,l0=s.counter.legacy,g0=s.gotoLog.length,t0=Date.now();
  const r=await P.runLavaMold(s.bot,s.ctx,s.w.pool,{active:false,gotoBudget:gb});
  const ms=Date.now()-t0, sc=s.state._speedrunCast;
  out.push({r,calls:s.counter.calls-c0,legacy:s.counter.legacy-l0,budget:gb.count,gotos:s.gotoLog.length-g0,ms,sc:sc?{padAttempts:Number(sc.padAttempts)||0,padCooled:!!sc.padCooled}:null});
  maxBudget=Math.max(maxBudget,gb.count);maxGotos=Math.max(maxGotos,s.gotoLog.length-g0);
  if(r?.reason==="speedrun-cool"||r?.cooled||s.counter.legacy>l0||s.state._speedrunCast===null||r?.unavailable||r?.ok===false)break;
 }
 s.maxBudget=maxBudget;s.maxGotos=maxGotos;
 return out;
}

const micro=(i)=>({ok:true,acted:true,done:false,lit:false,fallback:false,nostall:false,step:i,reason:"speedrun-waypoint",message:"micro"});
const FB={ok:false,acted:false,done:false,fallback:true,nostall:false,reason:"speedrun-lake",message:"speedrun-cast: lake too small"};
async function qa1a(mod,k={}){
 const sr={ok:true,acted:k.acted??true,done:false,fallback:false,nostall:true,reason:k.reason??"speedrun-waypoint",message:k.message??"speedrun-cast: waypoint step in progress"};
 const h=mkCtl(sr), t=await h.run(mod);
 const good=t.r===sr&&t.r.acted===(k.acted??true)&&t.counter.calls===1&&t.counter.legacy===0&&t.state._speedrunFallbackForPool===undefined&&t.ms<1000&&t.gb.count<=2&&t.iron[0]===0&&t.iron[1]===0&&t.sneakTrue.length===0&&t.actN===t.deactN&&t.listen===0;
 return {good,t,sr};
}
async function qa2a(mod){
 const list=Array.from({length:64},(_,i)=>micro(i+1)), h=mkCtl(list), t=await h.run(mod);
 const good=t.r===list[63]&&t.r.step===64&&t.counter.calls===64&&t.counter.legacy===0&&t.state._speedrunFallbackForPool===undefined&&t.ms<1000&&t.gb.count<=2&&t.iron[0]===0&&t.iron[1]===0&&t.sneakTrue.length===0&&t.actN===t.deactN&&t.listen===0;
 return {good,t,list};
}
async function qa2b(mod){
 const list=[...Array.from({length:63},(_,i)=>micro(i+1)),FB], h=mkCtl(list), t=await h.run(mod);
 const ban=Number(t.state._speedrunFallbackForPool?.["qa-m2b66-pool"])||0;
 const good=t.counter.calls===64&&t.counter.legacy===1&&ban>Date.now()+80000&&t.logs.some((l)=>l.includes("[speedrun] fallback key=qa-m2b66-pool"))&&t.ms<1000&&t.gb.count<=2&&t.iron[0]===0&&t.iron[1]===0&&t.sneakTrue.length===0&&t.actN===t.deactN&&t.listen===0;
 return {good,t,ban};
}
P=await loadPortal("base");

suite("[QA-1] immediate exit from 64-loop on sr?.nostall / null (1 pass, no 64-spin, no legacy)",async(check)=>{
 for(const reason of ["speedrun-waypoint","speedrun-budget"]) await check(`(a) nostall ${reason}: srCalls===1, exact sr returned, 0 legacy, 0 pool ban`,async()=>{
  const msg=reason==="speedrun-budget"?"speedrun-cast: waypoint budget spent":"speedrun-cast: waypoint step in progress";
  const {good,t,sr}=await qa1a(P,{reason,message:msg});
  note(`qa1a-${reason}`,{max:t.gb.count,wet:0,iron:t.iron,sneak:t.sneakTrue.length,bal:t.actN===t.deactN,listen:t.listen});
  ok(good,`QA-1a(${reason}) bad: calls=${t.counter.calls} legacy=${t.counter.legacy} ms=${t.ms} r=${JSON.stringify(t.r)}`);
  eq([t.r===sr,t.r.acted,t.r.nostall,t.r.reason,t.r.message,t.counter.calls,t.counter.legacy,t.state._speedrunFallbackForPool===undefined,t.ms<1000],[true,true,true,reason,msg,1,0,true,true]);
 });
 await check("(b) speedrun-lava acted=false nostall: srCalls===1, acted kept false, reason kept, 0 legacy, 0 pool ban",async()=>{
  const {good,t,sr}=await qa1a(P,{reason:"speedrun-lava",acted:false,message:"speedrun-cast: aborted (in lava / rescue active)"});
  note("qa1b",{max:t.gb.count,wet:0,iron:t.iron,sneak:t.sneakTrue.length,bal:t.actN===t.deactN,listen:t.listen});
  ok(good,`QA-1b bad: calls=${t.counter.calls} legacy=${t.counter.legacy} r=${JSON.stringify(t.r)}`);
  eq([t.r===sr,t.r.acted,t.r.nostall,t.r.reason,t.counter.calls,t.counter.legacy,t.state._speedrunFallbackForPool===undefined,t.ms<1000],[true,false,true,"speedrun-lava",1,0,true,true]);
 });
 await check("(c) sr null on first iteration: srCalls===1, returns null, no TypeError, no legacy",async()=>{
  const h=mkCtl(null), t=await h.run(P);
  note("qa1c",{max:t.gb.count,wet:0,iron:t.iron,sneak:t.sneakTrue.length,bal:t.actN===t.deactN,listen:t.listen});
  eq([t.r===null,t.counter.calls,t.counter.legacy,t.state._speedrunFallbackForPool===undefined,t.ms<1000],[true,1,0,true,true]);
 });
});

suite("[QA-2] 64-iteration exhaustion without fallback vs explicit sr?.fallback (incl. 64th) and lit/done priority",async(check)=>{
 await check("(a) 64 non-fallback micro iterations: srCalls===64, returns lastSr (step 64), 0 legacy, 0 pool ban",async()=>{
  const {good,t,list}=await qa2a(P);
  note("qa2a",{max:t.gb.count,wet:0,iron:t.iron,sneak:t.sneakTrue.length,bal:t.actN===t.deactN,listen:t.listen});
  ok(good,`QA-2a bad: calls=${t.counter.calls} legacy=${t.counter.legacy} step=${t.r?.step}`);
  eq([t.counter.calls,t.r===list[63],t.r.step,t.counter.legacy,t.state._speedrunFallbackForPool===undefined,t.ms<1000],[64,true,64,0,true,true]);
 });
 await check("(b1) 63 micro + fallback on 64th: fellBack=true, log, 90s ban, honest legacy lava-mold entry",async()=>{
  const {good,t,ban}=await qa2b(P);
  note("qa2b1",{max:t.gb.count,wet:0,iron:t.iron,sneak:t.sneakTrue.length,bal:t.actN===t.deactN,listen:t.listen});
  ok(good,`QA-2b1 bad: calls=${t.counter.calls} legacy=${t.counter.legacy} ban=${ban} logs=${JSON.stringify(t.logs.slice(-3))}`);
  eq([t.counter.calls,t.counter.legacy,ban>Date.now()+80000,t.logs.some((l)=>l.includes("[speedrun] fallback key=qa-m2b66-pool")),t.ms<1000],[64,1,true,true,true]);
 });
 await check("(b2) first-iteration fallback+nostall: fallback wins over nostall (legacy=1, ban)",async()=>{
  const sr={ok:false,acted:true,done:false,fallback:true,nostall:true,reason:"speedrun-lake",message:"speedrun-cast: lake too small"};
  const h=mkCtl(sr), t=await h.run(P), ban=Number(t.state._speedrunFallbackForPool?.["qa-m2b66-pool"])||0;
  note("qa2b2",{max:t.gb.count,wet:0,iron:t.iron,sneak:t.sneakTrue.length,bal:t.actN===t.deactN,listen:t.listen});
  eq([t.counter.calls,t.counter.legacy,ban>Date.now()+80000,t.logs.some((l)=>l.includes("[speedrun] fallback key=qa-m2b66-pool")),t.r!==sr],[1,1,true,true,true]);
 });
 await check("(c) lit+done+nostall: lit/done priority reaches handleMoldOutcome (not raw return sr), 0 ban",async()=>{
  const sr={ok:true,acted:true,done:true,lit:true,fallback:false,nostall:true,portal:{x:500,y:500,z:500},reason:"speedrun-light",message:"PORTAL_LIT via speedrun-cast"};
  const h=mkCtl(sr), t=await h.run(P);
  note("qa2c",{max:t.gb.count,wet:0,iron:t.iron,sneak:t.sneakTrue.length,bal:t.actN===t.deactN,listen:t.listen});
  eq([t.r.reason,t.r.status,t.r.nostall===undefined,t.counter.calls,t.counter.legacy,t.state._speedrunFallbackForPool===undefined,t.r!==sr,t.ms<1000],["cast-lit-unverified","blocked",true,1,0,true,true,true]);
 });
});

suite("[QA-3] integration real portal.js:runLavaMold + real speedrun-cast.js (m2b65+m2b66)",async(check)=>{
 await check("(a) descent ticks: 1 exec pass each, nostall waypoint/budget, padAttempts=0, 0 spin/legacy/ban; arrival cools (wb=1,newObs>0,0 wet,iron [0,0])",async()=>{
  const w=mkWorld(), s=mkSim(w), out=await drivePortal(s), descent=out.slice(0,-1), last=out.at(-1);
  ok(descent.length>=1&&last,`descent=${descent.length} out=${out.length}`);
  ok(descent.every((t)=>t.calls===1&&t.legacy===0&&t.r?.ok===true&&t.r?.acted===true&&t.r?.nostall===true&&t.r?.done===false&&t.r?.fallback===false&&["speedrun-waypoint","speedrun-budget"].includes(t.r?.reason)&&t.budget<=2&&t.gotos<=2&&t.ms<1000&&t.sc?.padAttempts===0),`descent tick bad: ${JSON.stringify(descent.map((t)=>({r:t.r,calls:t.calls,legacy:t.legacy,b:t.budget,ms:t.ms,sc:t.sc})))}`);
  const ml=/recovered=true newObs=(\d+)/.exec(s.logs.join("\n")), newObs=ml?Number(ml[1]):-1;
  ok(last.calls===1&&last.legacy===0&&last.r?.ok===true&&last.r?.acted===true&&last.r?.done===false&&last.r?.fallback===false&&last.r?.reason==="speedrun-cool"&&last.r?.cooled===true&&last.budget<=2&&last.gotos<=2&&last.ms<1000&&newObs>0&&s.item("water_bucket").count===1&&s.wet.length===0&&s.state._speedrunFallbackForPool===undefined,`arrival tick must cool without legacy: last=${JSON.stringify(last)} newObs=${newObs} wb=${s.item("water_bucket").count} wet=${s.wet.length} ban=${JSON.stringify(s.state._speedrunFallbackForPool)} logs=${JSON.stringify(s.logs.slice(-6))}`);
  note("qa3",{max:s.maxBudget,wet:s.wet.length,iron:ironDelta(s.items),sneak:s.sneakTrue.length,bal:s.actN===s.deactN,listen:s.listeners()});
  const sc=s.state._speedrunCast;
  ok(sc&&sc.padAttempts===1&&sc.padCooled===false,`sc padAttempts=${sc?.padAttempts} cooled=${sc?.padCooled}`);
  eq([s.counter.legacy,s.state._speedrunFallbackForPool===undefined,s.item("water_bucket").count,s.wet.length,s.sneakTrue.length,s.maxBudget<=2,s.maxGotos<=2,ironDelta(s.items),s.actN===s.deactN,s.listeners()],[0,true,1,0,0,true,true,[0,0],true,0]);
 });
});

suite("[QA-4] in-memory negative control (baseline PASS -> mutant FAIL) on all 3 key edits",async(check)=>{
 await check("(a) remove || sr?.nostall (:3906) -> QA-1a fails: 64 iterations instead of 1",async()=>{
  const base=await qa1a(P,{reason:"speedrun-waypoint"}); ok(base.good,`baseline QA-1a must pass: ${JSON.stringify(base.t.counter)}`);
  const M=await loadPortal("neg-nostall",(s)=>rep(s,"if (!sr || !sr?.acted || sr?.nostall) return sr;","if (!sr || !sr?.acted) return sr;")), m=await qa1a(M,{reason:"speedrun-waypoint"});
  ok(!m.good,`QA-1a mutant must fail: good=${m.good}`); eq([m.t.counter.calls,m.t.counter.legacy],[64,0]);
 });
 await check("(b) remove if (!fellBack && lastSr) return lastSr (:3908) -> QA-2a fails: 64 micro fall through to legacy lava-mold",async()=>{
  const base=await qa2a(P); ok(base.good,`baseline QA-2a must pass: ${JSON.stringify(base.t.counter)}`);
  const M=await loadPortal("neg-lastsr",(s)=>rep(s,"    if (!fellBack && lastSr) return lastSr;\n","")), m=await qa2a(M);
  ok(!m.good,`QA-2a mutant must fail: good=${m.good}`); eq([m.t.counter.calls,m.t.counter.legacy,m.t.r?.step!==64],[64,1,true]);
 });
 await check("(c) remove fellBack = true (:3902) -> QA-2b fails: 63 micro + fallback on 64th returns lastSr, legacy=0",async()=>{
  const base=await qa2b(P); ok(base.good,`baseline QA-2b must pass: ${JSON.stringify(base.t.counter)}`);
  const M=await loadPortal("neg-fellback",(s)=>rep(s,"        fellBack = true;\n","")), m=await qa2b(M);
  ok(!m.good,`QA-2b mutant must fail: good=${m.good}`); eq([m.t.counter.calls,m.t.counter.legacy,m.t.r?.step],[64,0,63]);
 });
});

suite("[QA-5] immutable git audit 97c8f5b..32fe80b, protected funcs/m2b60, invariants and hygiene",async(check)=>{
 const repo=new URL("../../",import.meta.url), git=(...a)=>execFileSync("git",a,{cwd:repo,encoding:"utf8"}), base="97c8f5b", author="32fe80b",
  portalPath="agent/src/stages/overworld/portal.js", cast="agent/src/stages/overworld/speedrun-cast.js", econ="agent/src/stages/nether/economy-turbo.js";
 await check("(a) pinned 1 file +5/-1 (net +4<=+12), line audit, branch order, protected funcs/m2b60/speedrun-cast/economy/untouched/frozen, 0 seed/sneak/4.2",async()=>{
  eq(git("branch","--show-current").trim(),"work/legit-dragon");
  eq(git("diff","--numstat",base,author,"--","agent/src/").trim().split("\n").map((l)=>l.split("\t")),[["5","1",portalPath]],"only portal.js +5/-1");
  ok(5-1===4&&4<=12,"net +4 <= +12");
  const dU0=git("diff","-U0",base,author,"--",portalPath).split("\n"),
   added=dU0.filter((l)=>/^\+(?!\+)/.test(l)).map((l)=>l.slice(1)), removed=dU0.filter((l)=>/^-(?!-)/.test(l)).map((l)=>l.slice(1));
  eq([added.length,removed.length],[5,1],"hunk +5/-1");
  const ADD=["    let lastSr = null, fellBack = false;","        fellBack = true;","      lastSr = sr;","      if (!sr || !sr?.acted || sr?.nostall) return sr;","    if (!fellBack && lastSr) return lastSr;"];
  for(const t of ADD) ok(added.join("\n").includes(t),`added missing: ${t}`);
  eq(removed,["      if (!sr || !sr?.acted) return sr;"],"removed exact");
  const authSrc=git("show",`${author}:${portalPath}`), baseSrc=git("show",`${base}:${portalPath}`);
  const iLit=authSrc.indexOf("if (sr?.lit || sr?.done)"), iFb=authSrc.indexOf("if (sr?.fallback)"), iNs=authSrc.indexOf("if (!sr || !sr?.acted || sr?.nostall) return sr;"), iLast=authSrc.indexOf("if (!fellBack && lastSr) return lastSr;");
  ok(iLit>0&&iFb>iLit&&iNs>iFb&&iLast>iNs,"branch order lit/done->fallback->nostall->lastSr");
  const restored=authSrc
    .replace("    let lastSr = null, fellBack = false;\n","")
    .replace("        fellBack = true;\n","")
    .replace("      lastSr = sr;\n","")
    .replace("      if (!sr || !sr?.acted || sr?.nostall) return sr;\n","      if (!sr || !sr?.acted) return sr;\n")
    .replace("    if (!fellBack && lastSr) return lastSr;\n","");
  eq(restored,baseSrc,"portal.js byte-identical outside 5/-1 hunk (10 protected funcs + m2b60)");
  const PROT=["footingSafe","handleMoldOutcome","enterAfterLight","withSafeScoutMovements","scoutStartStraddleSafe","skyExit","pitEscapeStep","nearestDryScoutCell","darkSkySection","columnSkyOpen"];
  for(const fn of PROT) ok(baseSrc.includes(`function ${fn}(`)&&authSrc.includes(`function ${fn}(`)&&!added.join("\n").includes(fn),`protected ${fn}`);
  for(const an of ["dry bypass step-down goto budget spent","ctx.state._portalAscentDryBypass = { active: true","if (!active && !activeSpeedrunCast(ctx.state) && needsSurfaceAscent(bot, me)) {","const gotoBudget = opts.gotoBudget || { used: 0, max: 2 };"]) ok(baseSrc.includes(an)&&authSrc.includes(an)&&!added.join("\n").includes(an),`m2b60 ${an.slice(0,40)}`);
  eq(git("diff",base,author,"--",cast),"","speedrun-cast 0 diff");
  const csrc=git("show",`${author}:${cast}`), csrc0=git("show",`${base}:${cast}`);
  eq([lines(csrc),lines(csrc)<=840,lines(csrc0)],[817,true,817],"speedrun-cast 817/817");
  eq(csrc.split("\n").filter((l)=>/^\s*import\b/.test(l)),['import { Vec3 } from "vec3";'],"Vec3-only");
  const names=["SPEEDRUN_REACH","SPEEDRUN_MOLD_PLAN","isWaterSource","EYE_STAND","EYE_SNEAK","effectiveEyeHeight","lookAim","speedrunFootSafe","speedrunBfsReachable","rayHitsTopFace","pickVisibleWaterAim","pickVisibleWaterAims","withSafeSpeedrunMovements","planSpeedrunSite","waitCoolSpread","waitWaterDrain","coolStarterPadStep","executeSpeedrunCastStep"];
  eq(Object.keys(S).sort(),names.slice().sort(),"18 exports"); ok(names.length===18,"18 exports count");
  const planLit=(s)=>{const i=s.indexOf("const P = {"),j=s.indexOf("\n};",i);return s.slice(i,j+3);};
  eq(planLit(csrc),planLit(csrc0),"MOLD plan changed");
  eq([S.SPEEDRUN_MOLD_PLAN.frame.length,S.SPEEDRUN_MOLD_PLAN.interior.length,S.SPEEDRUN_MOLD_PLAN.mold.length,S.SPEEDRUN_MOLD_PLAN.lip.length,S.SPEEDRUN_MOLD_PLAN.phases.map((p)=>p.water)],[10,6,17,2,[[1,4,-1],[2,4,-1]]],"MOLD shape");
  ok(Object.isFrozen(S.SPEEDRUN_MOLD_PLAN)&&Object.isFrozen(S.SPEEDRUN_MOLD_PLAN.frame),"MOLD_PLAN frozen");
  const addTxt=added.join("\n");
  for(const bad of ["4.2","sneak = true","waitForTicks","112,68,173","111,65,180","112,64,182","109,63,188","109,61,189","110,61,186","13,23","14,24","96,70,177","108,61,188","110,62,186","109,61,188"]) ok(!addTxt.includes(bad),`forbidden ${bad}`);
  assert.doesNotMatch(addTxt,/\b(?:[1-9]\d+|\d{3,})\s*,\s*\d+\s*,\s*\d+\b/);
  assert.doesNotMatch(addTxt,/\b\d+\s*,\s*\d+\b/);
  for(const f of [cast,"agent/src/clear-run.js","agent/src/stages/nether/equipment.js","agent/src/stages/nether/expedition.js","agent/src/stages/overworld/lava-mold.js","agent/src/stages/overworld/shoreline.js","agent/src/combat-reflex.js",econ,"agent/src/planner/goal-planner.js","agent/src/stepctl.js","agent/src/fire-utils.js","agent/test/"]) eq(git("diff",base,author,"--",f),"",`untouched ${f}`);
  eq([lines(git("show",`${base}:${econ}`)),lines(git("show",`${author}:${econ}`))],[350,350],"economy 350/350");
  const frozen=["progression","selftest","actions","insurance","runharness"].map((nm)=>`agent/src/${nm}.js`);
  for(const from of ["875ed33",base]) eq(git("diff",from,author,"--",...frozen),"",`frozen ${from}..${author}`);
 });
 await check("(b) ledger invariants (budget<=2, 0 wet, iron [0,0], 0 sneak, act balance, 0 listeners), 0 warnings, <=520 lines, clean EOF, pinned range only",async()=>{
  ok(ledger.length>=8,`ledger ${ledger.length}`);
  for(const e of ledger) eq([e.max<=2,e.wet,e.iron,e.sneak,e.bal,e.listen],[true,0,[0,0],0,true,0],e.label);
  await settle(); eq(warnings,[]);
  const self=readFileSync(new URL(import.meta.url),"utf8"), n=lines(self);
  ok(n<=520,`wc ${n} <= 520`); ok(self.endsWith("\n")&&!self.endsWith("\n\n"),"clean EOF");
  assert.doesNotMatch(self,/[ \t]+\n/); assert.doesNotMatch(self,/\bsetTimeout\s*\(/);
  assert.doesNotMatch(self,/git\([^)]*"HEAD"/); assert.doesNotMatch(self,/git\("diff",\s*"32fe80b"\s*[,)]/);
  for(const m of self.matchAll(/git\("diff"[^)]*\)/g)) ok(m[0].includes("base")||m[0].includes("from")||m[0].includes("author"),`unpinned diff: ${m[0]}`);
 });
});
