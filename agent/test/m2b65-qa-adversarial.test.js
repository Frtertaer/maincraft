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
const ledger=[];
const ironDelta=(s)=>{const it=s.item("iron_pickaxe");return[it.used||0,it.durabilityUsed||0];};
const clean=(s)=>s.wet.length===0&&s.sneakTrue.length===0&&s.bot._sneak===false&&s.bot._toolLock===false&&s.actN===s.deactN&&s.listeners()===0&&ironDelta(s)[0]===0&&ironDelta(s)[1]===0&&(s.maxBudget||0)<=2&&(s.maxGotos||0)<=2;
const note=(label,s)=>{ledger.push({label,max:2,count:s.maxBudget||0,gotosMax:s.maxGotos||0,wet:s.wet.length,iron:ironDelta(s),sneak:s.sneakTrue.length,bal:s.actN===s.deactN,listen:s.listeners()});eq([s.maxBudget<=2,s.maxGotos<=2,s.wet.length,s.sneakTrue.length,ironDelta(s),s.actN===s.deactN,s.listeners()],[true,true,0,0,[0,0],true,0],label);};
function suite(name,run){test(name,async()=>{const fails=[],check=async(label,probe)=>{try{await probe();}catch(e){fails.push(`${label} -> ${e.message}`);}};await run(check);await settle();if(fails.length)assert.fail(fails.join("\n"));});}

const SURL=new URL("../src/stages/overworld/speedrun-cast.js",import.meta.url), S=await import(SURL);
const rep=(s,a,b)=>{if(!s.includes(a))throw new Error(`anchor missing: ${a.slice(0,80)}`);return s.replace(a,b);};
async function loadMod(tag,transform){const url=new URL(SURL.href+`?qa-m2b65-${tag}`);const hook=registerHooks({load(id,ctx,next){const mod=next(id,ctx);if(id===url.href)return{...mod,source:transform(String(mod.source))};return mod;}});try{return await import(url.href);}finally{hook.deregister();}}

const FLUID=/^(water|flowing_water|lava|flowing_lava|bubble_column)$/, HOT=/^(lava|flowing_lava|fire|soul_fire|magma_block|campfire|soul_campfire|powder_snow)$/;
const EMPTY=/^(air|cave_air|void_air|water|flowing_water|lava|flowing_lava|bubble_column|short_grass|tall_grass|nether_portal)$/;
function B(name,o={}){const lvl=o.level??0,b={name,boundingBox:o.bb??(EMPTY.test(name)?"empty":"block"),waterlogged:!!o.wl,metadata:lvl,stateProperties:FLUID.test(name)?{level:lvl}:undefined,_properties:FLUID.test(name)?{level:String(lvl)}:{}};b.getProperties=()=>({...b._properties});return b;}
const AIR=B("air"),STONE=B("stone"),LAVA=B("lava"),WATER=B("water"),OBS=B("obsidian");
const withPos=(b,x,y,z)=>Object.assign(Object.create(b),{position:new Vec3(x,y,z)});

function mkWorld({SIZE=24,lakeFar=false}={}){
 const x0=137,z0=211,y0=67,blocks=new Map(),sources=[],put=(x,y,z,b)=>blocks.set(kk(x,y,z),b);
 const lz=lakeFar?z0+120:z0;
 for(let x=x0;x<=x0+4;x+=1)for(let z=lz;z<=lz+2;z+=1){put(x,y0,z,LAVA);sources.push({x,y:y0,z});}
 if(!lakeFar)put(x0+2,y0+1,z0+3,STONE);
 for(let x=x0;x<=x0+SIZE;x+=1)for(let z=z0+4;z<=z0+4+SIZE;z+=1)put(x,y0,z,STONE);
 return {blocks,sources,pool:{key:"qa-m2b65-lake",pos:{x:x0+2.5,y:y0,z:z0+1.5},sources},x0,z0,y0,SIZE,start:[x0+SIZE+0.5,y0+1,z0+4+SIZE+0.5],stand:{x:x0+2,y:y0+1,z:z0+4},border:{x:x0+2,y:y0+1,z:z0+3},tgt:{x:x0+2,y:y0+2,z:z0+3}};
}

function mkSim(w,{gotoMode="real",hazardOnGoto=false}={}){
 let sim=0,actN=0,deactN=0,blockCalls=0,timeouts=0,maxHop=0,mode=gotoMode,hazardArmed=hazardOnGoto;
 const logs=[],gotoLog=[],wet=[],scoops=[],pours=[],sneaks=[],sneakTrue=[];
 const items=[{name:"iron_pickaxe",count:1,maxDurability:250,durabilityUsed:0,used:0},{name:"water_bucket",count:1},{name:"bucket",count:0}];
 const item=(n)=>items.find(i=>i.name===n), worldAt=(x,y,z)=>w.blocks.get(kk(x,y,z))||AIR, bot=new EventEmitter();
 const consume=()=>{const wb=item("water_bucket");if(wb&&wb.count>0)wb.count-=1;let bk=item("bucket");if(!bk){bk={name:"bucket",count:0};items.push(bk);}bk.count+=1;if(bot.heldItem?.name==="water_bucket")bot.heldItem=bk;};
 const leak=(x,y,z)=>[worldAt(x,y,z),worldAt(x,y+1,z)].some((q)=>q.waterlogged||FLUID.test(q.name)||HOT.test(q.name));
 Object.assign(bot,{
  entity:{position:v(...w.start),eyeHeight:1.62,onGround:true},
  inventory:{items:()=>items,slots:[]},heldItem:null,_toolLock:false,_sneak:false,
  getControlState:(n)=>(n==="sneak"?!!bot._sneak:false),
  setControlState:(n,on)=>{if(n==="sneak"){bot._sneak=!!on;sneaks.push(!!on);if(on)sneakTrue.push(1);}},
  blockAt:(p)=>{blockCalls+=1;const x=Math.floor(p.x),y=Math.floor(p.y),z=Math.floor(p.z);return withPos(worldAt(x,y,z),x,y,z);},
  lookAt:async(pt)=>{bot._aim=pt;},equip:async(it)=>{bot.heldItem=it;return true;},
 });
 bot.activateItem=async()=>{
  actN+=1;const h=bot.heldItem?.name||"",aim=bot._aim;
  const tx=Math.floor(aim.x),ty=Math.floor(aim.y),tz=Math.floor(aim.z),k=kk(tx,ty,tz);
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
 const budget={count:0,used:0,max:2},state={};
 const ctx={state,mcData:{itemsByName:{},blocksByName:{}},gotoBudget:budget,log:(s)=>logs.push(String(s)),sleep:async(ms)=>{sim+=ms;},
  executeAction:async(_b,cmd)=>{
   if(cmd.type==="equip")return{ok:true};
   if(cmd.type!=="goto")return{ok:false,message:`bad ${cmd?.type}`};
   const tx=Math.floor(cmd.x),ty=Math.floor(cmd.y),tz=Math.floor(cmd.z);gotoLog.push({x:cmd.x,y:cmd.y,z:cmd.z});
   if(mode==="lava")return{ok:false,reason:"speedrun-lava",message:"speedrun-cast: lava hazard"};
   if(leak(tx,ty,tz))wet.push(kk(tx,ty,tz));
   const cx=Math.floor(bot.entity.position.x),cz=Math.floor(bot.entity.position.z),dist=Math.abs(tx-cx)+Math.abs(tz-cz);
   if(dist>3){timeouts+=1;return{ok:false,reason:"timeout",message:"goto timed out"};}
   maxHop=Math.max(maxHop,dist);bot.entity.position=v(cmd.x,cmd.y,cmd.z);
   if(hazardArmed&&!bot._haz){bot._haz=true;bot.entity.isInLava=true;}
   return{ok:true,message:"arrived"};
  }};
 return {bot,ctx,state,budget,items,item,w,logs,gotoLog,wet,scoops,pours,sneaks,sneakTrue,worldAt,get actN(){return actN;},get deactN(){return deactN;},get sim(){return sim;},get blockCalls(){return blockCalls;},get timeouts(){return timeouts;},get maxHop(){return maxHop;},setMode:(m)=>{mode=m;},armHazard:()=>{hazardArmed=true;},listeners:()=>bot.listenerCount("blockUpdate")};
}

async function drive(mod,w,s,{via="cool",maxTicks=16}={}){
 const res=[],states=[],refs=[];let maxBudget=0,maxGotos=0;
 for(let i=0;i<maxTicks;i+=1){
  const gb={count:0,used:0,max:2};s.ctx.gotoBudget=gb;const g0=s.gotoLog.length;
  const r=via==="cool"?await mod.coolStarterPadStep(s.bot,s.state,w.pool,s.ctx,null,(m)=>s.logs.push(String(m))):await mod.executeSpeedrunCastStep(s.bot,s.state,w.pool,s.ctx,null,(m)=>s.logs.push(String(m)));
  res.push(r);maxBudget=Math.max(maxBudget,gb.count);maxGotos=Math.max(maxGotos,s.gotoLog.length-g0);
  const sc=s.state._speedrunCast;refs.push(sc);
  states.push(sc&&typeof sc==="object"?{padAttempts:Number(sc.padAttempts)||0,padCooled:!!sc.padCooled,stalls:Number(sc.stalls)||0,waypointSteps:Number(sc.waypointSteps)||0,site:!!sc.site,bans:Object.keys(sc.standBans||{}).length}:sc===null?null:undefined);
  if(r?.cooled||r?.fallback===true||s.state._speedrunCast===null)break;
  if(r?.unavailable||r?.ok===false)break;
 }
 s.maxBudget=Math.max(s.maxBudget||0,maxBudget);s.maxGotos=Math.max(s.maxGotos||0,maxGotos);
 return {res,states,refs,maxBudget,maxGotos};
}

const descentOK=(rs)=>rs.every((r)=>r?.ok===true&&r?.acted===true&&r?.done===false&&r?.fallback===false&&r?.nostall===true&&["speedrun-waypoint","speedrun-budget"].includes(r?.reason));
const descentCoolOK=(rs)=>rs.every((r)=>r?.ok===true&&r?.acted===true&&r?.nostall===true&&r?.cooled!==true&&["speedrun-waypoint","speedrun-budget"].includes(r?.reason));
const BIG=21;

async function qa1a(mod){
 const w=mkWorld({SIZE:BIG}),ms=mkSim(w),bfs420=mod.speedrunBfsReachable(ms.bot,ms.bot.entity.position,420),bfs900=mod.speedrunBfsReachable(ms.bot,ms.bot.entity.position,900),sk=kk(w.stand.x,w.stand.y,w.stand.z);
 const scen=!bfs420.has(sk)&&bfs420.truncated===true&&bfs900.has(sk);
 const s=mkSim(w),out=await drive(mod,w,s,{via:"cool"});
 const last=out.res.at(-1),descent=out.res.slice(0,-1),dst=out.states.slice(0,-1);
 const good=scen&&descent.length>=1&&descentCoolOK(descent)&&dst.every((st)=>st&&st.padAttempts===0&&st.stalls===0)
  &&last?.ok===true&&last?.acted===true&&last?.cooled===true&&last?.reason==="speedrun-cool"
  &&s.state._speedrunCast&&s.state._speedrunCast.padAttempts===1&&s.state._speedrunCast.padCooled===false
  &&s.pours.length===1&&s.scoops.length===1&&s.item("water_bucket").count===1&&!s.logs.some((l)=>/no dry rim in lava reach/.test(l))&&clean(s);
 return {good,out,last,descent,scen,s,w,bfs420,bfs900};
}
async function qa1b1(mod){
 const w=mkWorld({SIZE:7,lakeFar:true}),s=mkSim(w),gb={count:0,used:0,max:2};s.ctx.gotoBudget=gb;
 const c0=s.blockCalls,r=await mod.coolStarterPadStep(s.bot,s.state,w.pool,s.ctx,null,(m)=>s.logs.push(String(m))),calls=s.blockCalls-c0;
 s.maxBudget=gb.count;s.maxGotos=s.gotoLog.length;
 const ms=mkSim(w),cm0=ms.blockCalls,bfs=mod.speedrunBfsReachable(ms.bot,ms.bot.entity.position,420),single=ms.blockCalls-cm0;
 const good=r?.ok===false&&r?.acted===false&&r?.unavailable===true&&r?.message==="speedrun-cast: no dry rim in lava reach"
  &&s.gotoLog.length===0&&s.pours.length===0&&s.scoops.length===0&&!bfs.truncated&&bfs.size===64&&calls<single*1.5&&clean(s);
 return {good,r,s,calls,single,bfs};
}
async function qa1b2(mod){
 const w=mkWorld({SIZE:BIG});
 const meas=(cap)=>{const ms=mkSim(w),c=ms.blockCalls,bfs=mod.speedrunBfsReachable(ms.bot,ms.bot.entity.position,cap);return{bfs,calls:ms.blockCalls-c};};
 const a=meas(420),b=meas(900);
 const s=mkSim(w),gb={count:0,used:0,max:2};s.ctx.gotoBudget=gb;
 const c0=s.blockCalls,r=await mod.coolStarterPadStep(s.bot,s.state,w.pool,s.ctx,null,(m)=>s.logs.push(String(m))),calls=s.blockCalls-c0;
 s.maxBudget=gb.count;s.maxGotos=s.gotoLog.length;
 const bound=a.calls+b.calls+0.8*(b.calls-a.calls),sk=kk(w.stand.x,w.stand.y,w.stand.z);
 const good=a.bfs.truncated&&!a.bfs.has(sk)&&b.bfs.has(sk)&&r?.ok===true&&r?.acted===true&&r?.nostall===true&&["speedrun-waypoint","speedrun-budget"].includes(r?.reason)&&calls<bound&&clean(s);
 return {good,r,s,w,calls,bound,a,b};
}
async function qa1c(mod){
 const w=mkWorld({SIZE:42,lakeFar:true}),ms=mkSim(w),bfs=mod.speedrunBfsReachable(ms.bot,ms.bot.entity.position,1800);
 const s=mkSim(w),gb={count:0,used:0,max:2};s.ctx.gotoBudget=gb;
 const r=await mod.executeSpeedrunCastStep(s.bot,s.state,w.pool,s.ctx,null,(m)=>s.logs.push(String(m)));
 s.maxBudget=gb.count;s.maxGotos=s.gotoLog.length;
 const good=r?.ok===false&&r?.acted===false&&r?.done===false&&r?.fallback===true&&r?.reason==="speedrun-no-site"&&r?.message==="speedrun-cast: no dry rim in lava reach"
  &&s.state._speedrunCast===null&&bfs.truncated===true&&bfs.size===1800&&s.gotoLog.length===0&&s.pours.length===0&&s.scoops.length===0&&s.actN===s.deactN&&clean(s);
 return {good,r,s,bfs};
}
async function qa2(mod){
 const w=mkWorld({SIZE:BIG}),s=mkSim(w),out=await drive(mod,w,s,{via:"exec"});
 const last=out.res.at(-1),descent=out.res.slice(0,-1),dst=out.states.slice(0,-1),sc=s.state._speedrunCast;
 const ml=/recovered=true newObs=(\d+)/.exec(s.logs.join("\n")),newObs=ml?Number(ml[1]):-1;
 const good=out.res.length>=2&&descent.length>=1&&descentOK(descent)
  &&dst.every((st)=>st&&st.padAttempts===0&&st.stalls===0&&st.site===false&&st.bans===0)
  &&out.refs.every((rf)=>rf===out.refs[0]&&rf&&typeof rf==="object")
  &&last?.ok===true&&last?.acted===true&&last?.done===false&&last?.fallback===false&&last?.reason==="speedrun-cool"&&last?.cooled===true&&!last?.nostall
  &&sc&&sc.padAttempts===1&&sc.padCooled===false&&sc.stalls===0&&sc.site===null&&Object.keys(sc.standBans||{}).length===0
  &&s.item("water_bucket").count===1&&s.item("bucket").count===0&&newObs>0&&s.pours.length===1&&s.scoops.length===1
  &&s.timeouts>=1&&s.maxHop<=3&&!s.state._speedrunFallbackForPool&&clean(s);
 return {good,out,last,descent,s,sc,newObs};
}
async function qa3a(mod){
 const w=mkWorld({SIZE:BIG}),s=mkSim(w),pre=await drive(mod,w,s,{via:"exec",maxTicks:2}),ref0=pre.refs[0];
 s.setMode("lava");const gb={count:0,used:0,max:2};s.ctx.gotoBudget=gb;const g0=s.gotoLog.length;
 const r=await mod.executeSpeedrunCastStep(s.bot,s.state,w.pool,s.ctx,null,(m)=>s.logs.push(String(m))),sc=s.state._speedrunCast;
 s.maxBudget=Math.max(s.maxBudget||0,gb.count);s.maxGotos=Math.max(s.maxGotos||0,s.gotoLog.length-g0);
 const good=pre.res.length===2&&pre.res.every((p)=>p?.ok===true&&p?.acted===true&&p?.nostall===true)
  &&r?.reason==="speedrun-lava"&&r?.acted===false&&r?.fallback===false&&r?.nostall===true
  &&sc&&sc===ref0&&typeof sc==="object"&&sc.padAttempts===0&&sc.site===null
  &&s.wet.length===0&&s.pours.length===0&&s.scoops.length===0&&s.actN===0&&s.deactN===0&&clean(s);
 return {good,r,s,sc,pre,refSame:sc===ref0,stateNull:s.state._speedrunCast===null};
}
async function qa3b(mod){
 const w=mkWorld({SIZE:BIG}),s=mkSim(w),pre=await drive(mod,w,s,{via:"exec",maxTicks:2}),ref0=pre.refs[0];
 s.armHazard();const gb={count:0,used:0,max:2};s.ctx.gotoBudget=gb;const g0=s.gotoLog.length;
 const r=await mod.executeSpeedrunCastStep(s.bot,s.state,w.pool,s.ctx,null,(m)=>s.logs.push(String(m))),sc=s.state._speedrunCast;
 s.maxBudget=Math.max(s.maxBudget||0,gb.count);s.maxGotos=Math.max(s.maxGotos||0,s.gotoLog.length-g0);
 const good=pre.res.length===2&&pre.res.every((p)=>p?.ok===true&&p?.acted===true&&p?.nostall===true)
  &&r?.reason==="speedrun-lava"&&r?.acted===false&&r?.fallback===false&&r?.nostall===true
  &&sc&&sc===ref0&&typeof sc==="object"&&sc.padAttempts===0&&sc.site===null&&s.bot.entity.isInLava===true
  &&s.wet.length===0&&s.pours.length===0&&s.scoops.length===0&&s.actN===0&&s.deactN===0&&clean(s);
 return {good,r,s,sc,pre,refSame:sc===ref0,stateNull:s.state._speedrunCast===null};
}

const cache={};
const base1a=async()=>{cache.qa1a=cache.qa1a||await qa1a(S);return cache.qa1a;};
const base2=async()=>{cache.qa2=cache.qa2||await qa2(S);return cache.qa2;};
const base3a=async()=>{cache.qa3a=cache.qa3a||await qa3a(S);return cache.qa3a;};

suite("[QA-1] BFS widening 420->900->1800 and strict early exits",async(check)=>{
 await check("(a) truncated hill (420 misses rim, 900 reaches rim): coolStarterPadStep widens, propagates wide bfs into useAt->reachStand and cools multi-beat",async()=>{
  const t=await base1a();note("qa1a",t.s);
  ok(t.good,`QA-1a bad: scen=${t.scen} res=${JSON.stringify(t.out.res.map(r=>r?.reason+"/"+r?.acted+"/"+r?.cooled))} logs=${JSON.stringify(t.s.logs.slice(-4))}`);
  eq([t.scen,t.descent.length>=1,t.last.cooled,t.last.reason,t.s.item("water_bucket").count,t.s.gotoLog.length>0],[true,true,true,"speedrun-cool",1,true]);
 });
 await check("(b1) small isolated island (<420, !bfs.truncated): no widening scan, honest no dry rim, 0 goto",async()=>{
  const t=await qa1b1(S);note("qa1b1",t.s);
  ok(t.good,`QA-1b1 bad: r=${JSON.stringify(t.r)} calls=${t.calls} single=${t.single} bfs=${t.bfs.size}/${t.bfs.truncated}`);
  eq([t.bfs.truncated,t.bfs.size,t.r.ok,t.r.message,t.s.gotoLog.length,t.s.pours.length,t.calls<t.single*1.5],[false,64,false,"speedrun-cast: no dry rim in lava reach",0,0,true]);
 });
 await check("(b2) 900 finds rim: early break must not run 1800 scan (blockAt bounded by c420+c900+0.8*(c900-c420))",async()=>{
  const t=await qa1b2(S);note("qa1b2",t.s);
  ok(t.good,`QA-1b2 bad: r=${JSON.stringify(t.r)} calls=${t.calls} bound=${t.bound} c420=${t.a.calls} c900=${t.b.calls}`);
  eq([t.a.bfs.truncated,t.a.bfs.has(kk(t.w.stand.x,t.w.stand.y,t.w.stand.z)),t.r.nostall,t.calls<t.bound],[true,false,true,true]);
 });
 await check("(c) isolated hill truncated even at 1800 (no lava in reach): one tick honest fallback speedrun-no-site + no dry rim, 0 goto, state null",async()=>{
  const t=await qa1c(S);note("qa1c",t.s);
  ok(t.good,`QA-1c bad: r=${JSON.stringify(t.r)} bfs=${t.bfs.size}/${t.bfs.truncated} stateNull=${t.s.state._speedrunCast===null}`);
  eq([t.r.ok,t.r.acted,t.r.done,t.r.fallback,t.r.reason,t.r.message,t.s.state._speedrunCast===null,t.bfs.truncated,t.bfs.size,t.s.gotoLog.length],[false,false,false,true,"speedrun-no-site","speedrun-cast: no dry rim in lava reach",true,true,1800,0]);
 });
});

suite("[QA-2] multi-beat 3-hop waypoint descent to lake rim through executeSpeedrunCastStep",async(check)=>{
 await check("(a) descent ticks: acted/nostall waypoint, budget<=2, state preserved, padAttempts=0, stalls=0, 0 bans; arrival tick cools, scoops back (wb=1), newObs>0, fallback=false, no pool ban",async()=>{
  const t=await base2();note("qa2",t.s);
  ok(t.good,`QA-2 bad: res=${JSON.stringify(t.out.res.map(r=>r?.reason+"/"+r?.acted+"/"+r?.nostall+"/"+r?.cooled))} states=${JSON.stringify(t.out.states)} logs=${JSON.stringify(t.s.logs.slice(-3))}`);
  eq([t.descent.length>=1,t.descent.every((r)=>r.acted===true&&r.nostall===true),t.last.cooled,t.last.reason,t.last.fallback,t.sc.padAttempts,t.sc.padCooled,t.s.item("water_bucket").count,t.s.item("bucket").count,t.newObs>0,t.out.refs.every((rf)=>rf===t.sc),t.out.maxBudget<=2,t.out.maxGotos<=2,t.s.state._speedrunFallbackForPool===undefined,t.s.timeouts>=1,t.s.maxHop<=3],[true,true,true,"speedrun-cool",false,1,false,1,0,true,true,true,true,true,true,true]);
 });
});

suite("[QA-3] speedrun-lava / isLavaHazardNow during descent through executeSpeedrunCastStep (:726 -> :774)",async(check)=>{
 await check("(a) goto returns speedrun-lava mid-descent: honest lavaAbort contract acted=false, fallback=false, nostall=true, state._speedrunCast preserved, padAttempts=0, 0 lava/water entries",async()=>{
  const t=await base3a();note("qa3a",t.s);
  ok(t.good,`QA-3a bad: r=${JSON.stringify(t.r)} refSame=${t.refSame} stateNull=${t.stateNull} pad=${t.sc?.padAttempts}`);
  eq([t.r.reason,t.r.acted,t.r.fallback,t.r.nostall,t.sc&&typeof t.sc==="object",t.refSame,t.sc.padAttempts,t.s.wet.length,t.s.pours.length,t.s.actN===t.s.deactN],[ "speedrun-lava",false,false,true,true,true,0,0,0,true]);
 });
 await check("(b) isLavaHazardNow(bot) true mid-descent: same lavaAbort contract, state preserved, padAttempts=0, 0 lava entries",async()=>{
  const t=await qa3b(S);note("qa3b",t.s);
  ok(t.good,`QA-3b bad: r=${JSON.stringify(t.r)} refSame=${t.refSame} stateNull=${t.stateNull} pad=${t.sc?.padAttempts}`);
  eq([t.r.reason,t.r.acted,t.r.fallback,t.r.nostall,t.sc&&typeof t.sc==="object",t.refSame,t.sc.padAttempts,t.s.wet.length,t.s.bot.entity.isInLava,t.s.actN===t.s.deactN],[ "speedrun-lava",false,false,true,true,true,0,0,true,true]);
 });
});

suite("[QA-4] in-memory negative control (baseline PASS -> mutant FAIL) on all 3 key edits",async(check)=>{
 await check("(a) disable BFS widening [900,1800] -> QA-1a fails with honest no dry rim / 0 goto",async()=>{
  const base=await base1a();ok(base.good,`baseline QA-1a must pass: ${JSON.stringify(base.last)}`);
  const M=await loadMod("neg-widen",(s)=>rep(s,"if (!rimCells.length && bfs.truncated) for (const cap of [900, 1800])","if (false) for (const cap of [900, 1800])")),m=await qa1a(M);
  ok(!m.good,`QA-1a mutant must fail: good=${m.good}`);eq([m.last.ok,m.last.unavailable,m.last.message,m.s.gotoLog.length],[false,true,"speedrun-cast: no dry rim in lava reach",0]);
 });
 await check("(b) revert acted:true on used.nostall/cool?.nostall (:726+:774) -> descent tick acted=false (QA-2 fails)",async()=>{
  const base=await base2();ok(base.good,`baseline QA-2 must pass: ${JSON.stringify(base.last)}`);
  const M=await loadMod("neg-acted",(s)=>rep(rep(s,"if (used.nostall) return { ok: true, acted: true, cooled: false, nostall: true, reason: used.reason, message: used.message };","if (used.nostall) return { ok: true, acted: Boolean(used.acted), cooled: false, nostall: true, reason: used.reason, message: used.message };"),"if (cool?.nostall) return { ok: true, acted: true, done: false, fallback: false, nostall: true, reason: cool.reason || \"speedrun-waypoint\", message: cool.message || \"speedrun goto budget spent\" };","if (cool?.nostall) return { ok: true, acted: Boolean(cool.acted), done: false, fallback: false, nostall: true, reason: cool.reason || \"speedrun-waypoint\", message: cool.message || \"speedrun goto budget spent\" };"));
  const mw=mkWorld({SIZE:BIG}),ms=mkSim(mw),gb={count:0,used:0,max:2};ms.ctx.gotoBudget=gb;
  const mr=await M.executeSpeedrunCastStep(ms.bot,ms.state,mw.pool,ms.ctx,null,(x)=>ms.logs.push(String(x)));
  ok(mr?.ok===true&&mr?.nostall===true&&mr?.acted===false,`QA-2 mutant must return acted=false on descent tick: ${JSON.stringify(mr)}`);
  eq([mr.ok,mr.acted,mr.done,mr.fallback,mr.nostall,mr.reason],[true,false,false,false,true,"speedrun-waypoint"]);
 });
 await check("(c) disable :726 speedrun-lava/isLavaHazardNow guard before nostall/!ok -> QA-3a fails (state reset, fallback:true)",async()=>{
  const base=await base3a();ok(base.good,`baseline QA-3a must pass: ${JSON.stringify(base.r)}`);
  const M=await loadMod("neg-lavaguard",(s)=>rep(s,'if (used.reason === "speedrun-lava" || isLavaHazardNow(bot)) return lavaAbort(); ','')),m=await qa3a(M);
  ok(!m.good,`QA-3a mutant must fail: good=${m.good} r=${JSON.stringify(m.r)}`);eq([m.r.fallback,m.stateNull,m.r.reason,m.r.acted],[true,true,"speedrun-no-site",false]);
 });
});

const M2B65_ANCHORS=[
 "const lavaAbort = () => ({ ok: true, acted: false, fallback: false, nostall: true, reason: \"speedrun-lava\"",
 "let bfs = speedrunBfsReachable(bot, bot.entity.position, 420); if (!bfs.size)",
 "const cellsOf = (m) => [...m.keys()].map((k) => k.split(\",\").map(Number)), rimOf = (cs) => cs.filter(",
 "if (!rimCells.length && bfs.truncated) for (const cap of [900, 1800])",
 "if (rimCells.length || !bfs.truncated) break;",
 "if (!rimCells.length) return { ok: false, acted: false, unavailable: true, message: \"speedrun-cast: no dry rim in lava reach\" };",
 "if (used.reason === \"speedrun-lava\" || isLavaHazardNow(bot)) return lavaAbort(); if (used.nostall) return { ok: true, acted: true, cooled: false, nostall: true, reason: used.reason, message: used.message };",
 "if (cool?.reason === \"speedrun-lava\" || isLavaHazardNow(bot)) return lavaAbort(); if (cool?.nostall) return { ok: true, acted: true, done: false, fallback: false, nostall: true, reason: cool.reason || \"speedrun-waypoint\", message: cool.message || \"speedrun goto budget spent\" };",
 "else if ((Number(sc.padAttempts) || 0) < 2)",
 "export async function coolStarterPadStep(bot, state, pool, ctx = {}, runAction = null, log = null) {"
];
const ADDED6=[
 "let bfs = speedrunBfsReachable(bot, bot.entity.position, 420)","const cellsOf = (m)","rimOf = (cs)","if (!rimCells.length && bfs.truncated) for (const cap of [900, 1800])","if (rimCells.length || !bfs.truncated) break;",
 "if (used.reason === \"speedrun-lava\" || isLavaHazardNow(bot)) return lavaAbort();","if (used.nostall) return { ok: true, acted: true, cooled: false, nostall: true, reason: used.reason, message: used.message };",
 "if (cool?.nostall) return { ok: true, acted: true, done: false, fallback: false, nostall: true, reason: cool.reason || \"speedrun-waypoint\", message: cool.message || \"speedrun goto budget spent\" };"
];
const REMOVED4=[
 "bfs = speedrunBfsReachable(bot, bot.entity.position, 420); if (!bfs.size) return { ok: false, acted: false, unavailable: true, message: \"speedrun-cast: no reachable rim\" };",
 "const cells = [...bfs.keys()].map((k) => k.split(\",\").map(Number)), rimCells = cells.filter(",
 "if (used.nostall) return used; if (!used.ok) return fail(",
 "if (cool?.nostall) return { ok: true, acted: Boolean(cool.acted), fallback: false, nostall: true, reason: cool.reason || \"speedrun-budget\""
];

suite("[QA-5] immutable git audit e74c720..38366e1, anchors, invariants and hygiene",async(check)=>{
 const repo=new URL("../../",import.meta.url),git=(...args)=>execFileSync("git",args,{cwd:repo,encoding:"utf8"}),base="e74c720",author="38366e1",cast="agent/src/stages/overworld/speedrun-cast.js",econ="agent/src/stages/nether/economy-turbo.js";
 await check("(a) pinned 1 file +6/-4 (net +2<=25, 817<=840), line audit of 6 added/4 removed, Vec3-only, 18 exports, MOLD/:700/all m2b45..64-qa anchors intact, 0 diff untouched/frozen/tests, no seed/4.2/sneak",async()=>{
  eq(git("branch","--show-current").trim(),"work/legit-dragon");
  eq(git("diff","--numstat",base,author,"--","agent/src/").trim().split("\n").map((l)=>l.split("\t")),[["6","4",cast]],"only speedrun-cast +6/-4");
  ok(6-4===2&&2<=25,"net +2 <= +25");
  const src=git("show",`${author}:${cast}`),bsrc=git("show",`${base}:${cast}`),L=src.split("\n"),n=lines(src);
  eq([n,n<=840],[817,true],"wc 817 <= 840");
  eq(src.split("\n").filter((l)=>/^\s*import\b/.test(l)),["import { Vec3 } from \"vec3\";"],"Vec3-only import");
  const names=["SPEEDRUN_REACH","SPEEDRUN_MOLD_PLAN","isWaterSource","EYE_STAND","EYE_SNEAK","effectiveEyeHeight","lookAim","speedrunFootSafe","speedrunBfsReachable","rayHitsTopFace","pickVisibleWaterAim","pickVisibleWaterAims","withSafeSpeedrunMovements","planSpeedrunSite","waitCoolSpread","waitWaterDrain","coolStarterPadStep","executeSpeedrunCastStep"];
  eq(Object.keys(S).sort(),names.slice().sort(),"18 exports");ok(names.length===18,"18 exports count");
  const planLit=(s)=>{const i=s.indexOf("const P = {"),j=s.indexOf("\n};",i);return s.slice(i,j+3);};eq(planLit(src),planLit(bsrc),"MOLD plan changed");
  eq([S.SPEEDRUN_MOLD_PLAN.frame.length,S.SPEEDRUN_MOLD_PLAN.interior.length,S.SPEEDRUN_MOLD_PLAN.mold.length,S.SPEEDRUN_MOLD_PLAN.lip.length,S.SPEEDRUN_MOLD_PLAN.phases.map((p)=>p.water)],[10,6,17,2,[[1,4,-1],[2,4,-1]]],"MOLD shape");
  ok(Object.isFrozen(S.SPEEDRUN_MOLD_PLAN)&&Object.isFrozen(S.SPEEDRUN_MOLD_PLAN.frame),"MOLD_PLAN frozen");
  ok(L[699].startsWith("export async function coolStarterPadStep("),"coolStarterPadStep at :700");
  const dU0=git("diff","-U0",base,author,"--",cast).split("\n"),added=dU0.filter((l)=>/^\+(?!\+)/.test(l)).map((l)=>l.slice(1)),removed=dU0.filter((l)=>/^-(?!-)/.test(l)).map((l)=>l.slice(1));
  eq([added.length,removed.length],[6,4],"hunk +6/-4 audited");
  for(const tok of ADDED6)ok(added.join("\n").includes(tok),`added missing: ${tok.slice(0,80)}`);
  for(const tok of REMOVED4)ok(removed.join("\n").includes(tok),`removed missing: ${tok.slice(0,80)}`);
  for(const tok of M2B65_ANCHORS)ok(src.includes(tok),`m2b65 anchor missing: ${tok.slice(0,80)}`);
  const qstrs=(t)=>{const out=[];for(const m of t.matchAll(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g)){const s=m[0];out.push(s[0]==='"'?JSON.parse(s):s.slice(1,-1).replace(/\\(['\\])/g,"$1"));}return out;};
  const blk=(t,a)=>{const i=t.indexOf(a);if(i<0)throw new Error(`no block ${a}`);return t.slice(i,t.indexOf("];",i));};
  const rd=(nm)=>readFileSync(new URL(`./${nm}`,import.meta.url),"utf8");
  const anchors=[];
  for(const l of rd("m2b61-qa-adversarial.test.js").split("\n"))if(/^\s*const anchor = \[/.test(l)||(/^\s*for \(const (msg|tok) of \[/.test(l)&&/(src\.includes|added\.join)/.test(l)))anchors.push(...qstrs(l));
  for(const l of rd("m2b62-qa-adversarial.test.js").split("\n"))if(/^const (BASE_ANCHORS|NEW_ANCHORS) = \[/.test(l))anchors.push(...qstrs(l));
  anchors.push(...qstrs(blk(rd("m2b63-qa-adversarial.test.js"),"const M2B63_ANCHORS=[")));
  anchors.push(...qstrs(blk(rd("m2b64-qa-adversarial.test.js"),"const ANCHORS=[")));
  ok(anchors.length>=244,`prior anchors ${anchors.length}`);
  for(const tok of anchors)ok(src.includes(tok),`m2b45..64-qa anchor missing: ${tok.slice(0,90)}`);
  for(const bad of ["4.2","sneak = true","waitForTicks","96,70,177","109,63,188","108,61,188","107,61,188","110,61,186","110,62,186","109,61,189","14,24","13,24","13,23"])ok(!added.join("\n").includes(bad),`forbidden ${bad}`);
  assert.doesNotMatch(added.join("\n"),/\b(?:[1-9]\d+|\d{2,})\s*,\s*\d+\s*,\s*\d+\b/);
  for(const f of ["agent/src/stages/overworld/portal.js","agent/src/clear-run.js","agent/src/stages/nether/equipment.js","agent/src/stages/nether/expedition.js","agent/src/stages/overworld/lava-mold.js","agent/src/stages/overworld/shoreline.js","agent/src/combat-reflex.js",econ,"agent/src/planner/goal-planner.js","agent/src/stepctl.js","agent/src/fire-utils.js","agent/test/"])eq(git("diff",base,author,"--",f),"",`untouched ${f}`);
  eq([lines(git("show",`${base}:${econ}`)),lines(git("show",`${author}:${econ}`))],[350,350],"economy 350/350");
  const frozen=["progression","selftest","actions","insurance","runharness"].map((nm)=>`agent/src/${nm}.js`);
  for(const from of ["875ed33",base])eq(git("diff",from,author,"--",...frozen),"",`frozen ${from}`);
 });
 await check("(b) ledger invariants (budget<=2, 0 wet, iron [0,0], 0 sneak, act balance, 0 listeners), 0 warnings, <=520 lines, clean EOF, pinned range only",async()=>{
  ok(ledger.length>=7,`ledger ${ledger.length}`);
  for(const e of ledger)eq([e.max<=2,e.count<=2,e.gotosMax<=2,e.wet,e.iron,e.sneak,e.bal,e.listen],[true,true,true,0,[0,0],0,true,0],e.label);
  await settle();eq(warnings,[]);
  const self=readFileSync(new URL(import.meta.url),"utf8"),n=lines(self);
  assert.ok(n<=520,`wc ${n} <= 520`);assert.ok(self.endsWith("\n")&&!self.endsWith("\n\n"),"clean EOF");
  assert.doesNotMatch(self,/[ \t]+\n/);assert.doesNotMatch(self,/\bsetTimeout\s*\(/);
  assert.doesNotMatch(self,/git\([^)]*"HEAD"/);assert.doesNotMatch(self,/git\("diff",\s*"38366e1"\s*[,)]/);
  for(const m of self.matchAll(/git\("diff"[^)]*\)/g))ok(m[0].includes("base")||m[0].includes("from")||m[0].includes("author"),`unpinned diff: ${m[0]}`);
 });
});
