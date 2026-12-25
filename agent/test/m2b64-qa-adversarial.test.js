// m2b64-qa independent adversarial suite for pinned author range ac49378..46cb7c2 (TEMP_SAME_FAMILY_QA)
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
const noteRun=(o)=>{ledger.push(o);eq([o.max<=2,o.count<=2,o.gotosMax<=2,o.wet,o.iron,o.sneak,o.bal,o.listen],[true,true,true,0,[0,0],0,true,0],o.label);};
function suite(name,run){test(name,async()=>{const fails=[],check=async(label,probe)=>{try{await probe();}catch(e){fails.push(`${label} -> ${e.message}`);}};await run(check);await settle();if(fails.length)assert.fail(fails.join("\n"));});}

const SURL=new URL("../src/stages/overworld/speedrun-cast.js",import.meta.url);
const S=await import(SURL);
const rep=(s,a,b)=>{if(!s.includes(a))throw new Error(`anchor missing: ${a.slice(0,80)}`);return s.replace(a,b);};
async function loadMod(tag,transform){const url=new URL(SURL.href+`?qa-m2b64-${tag}`);const hook=registerHooks({load(id,ctx,next){const mod=next(id,ctx);if(id===url.href)return{...mod,source:transform(String(mod.source))};return mod;}});try{return await import(url.href);}finally{hook.deregister();}}

const FLUID=/^(water|flowing_water|lava|flowing_lava|bubble_column)$/, HOT=/^(lava|flowing_lava|fire|soul_fire|magma_block|campfire|soul_campfire|powder_snow)$/;
const EMPTY=/^(air|cave_air|void_air|water|flowing_water|lava|flowing_lava|bubble_column|short_grass|tall_grass|nether_portal)$/;
function B(name,o={}){const lvl=o.level??0,b={name,boundingBox:o.bb??(EMPTY.test(name)?"empty":"block"),waterlogged:!!o.wl,metadata:lvl,stateProperties:FLUID.test(name)?{level:lvl}:undefined,_properties:FLUID.test(name)?{level:String(lvl)}:{}};b.getProperties=()=>({...b._properties});return b;}
const AIR=B("air"),CAVE=B("cave_air"),STONE=B("stone"),LAVA=B("lava"),WATER=B("water"),FLOW1=B("water",{level:1}),FLOW2=B("water",{level:2}),OBS=B("obsidian");
const withPos=(b,x,y,z)=>Object.assign(Object.create(b),{position:new Vec3(x,y,z)});
const TGT={x:2,y:42,z:3},NB={x:3,y:42,z:2},FLOWCELL={x:1,y:42,z:3},TGTK=kk(2,42,3),NBK=kk(3,42,2),FLOWK=kk(1,42,3);

function mkSim({blocks,items,hook=null,failScoop=null}){
 const logs=[],events=[],waterClicks=[],scoops=[],airClicks=[],flowClicks=[],gotoLog=[],wet=[],sneaks=[],sneakTrue=[],ops=[],fires=[],sleepLog=[];
 const worldAt=(x,y,z)=>blocks.get(kk(x,y,z))||AIR,item=(n)=>items.find(i=>i.name===n);
 let simNow=0,actN=0,deactN=0,pours=0; const sched=[],at=(t,fn)=>sched.push({t,fn});
 const flushDue=()=>{let moved=true;while(moved){moved=false;for(const e of [...sched])if(e.t<=simNow){sched.splice(sched.indexOf(e),1);moved=true;e.fn();}}};
 const sleep=async(ms)=>{flushDue();simNow+=ms;sleepLog.push(simNow);await Promise.resolve();};
 const bot=new EventEmitter();
 const consume=()=>{const wb=item("water_bucket");if(wb&&wb.count>0)wb.count-=1;let bk=item("bucket");if(!bk){bk={name:"bucket",count:0};items.push(bk);}bk.count+=1;if(bot.heldItem?.name==="water_bucket")bot.heldItem=bk;};
 const emitBlock=(tx,ty,tz,oldB,newB)=>{blocks.set(kk(tx,ty,tz),newB);bot.emit("blockUpdate",withPos(oldB,tx,ty,tz),withPos(newB,tx,ty,tz));};
 Object.assign(bot,{
  entity:{position:v(2.5,41,4.5),eyeHeight:1.62,onGround:true},
  inventory:{items:()=>items,slots:[]},heldItem:null,_toolLock:false,_sneak:false,
  getControlState:(n)=>(n==="sneak"?!!bot._sneak:false),
  setControlState:(n,on)=>{ops.push(`ctl:${n}:${!!on}`);if(n==="sneak"){bot._sneak=!!on;sneaks.push(!!on);if(on)sneakTrue.push(1);}},
  blockAt:(p)=>{const x=Math.floor(p.x),y=Math.floor(p.y),z=Math.floor(p.z);return withPos(worldAt(x,y,z),x,y,z);},
  lookAt:async(pt)=>{bot._aim=pt;},equip:async(it)=>{bot.heldItem=it;return true;},
 });
 bot.activateItem=async()=>{
  actN+=1;const h=bot.heldItem?.name||"",aim=bot._aim;if(!aim)throw new Error("no aim");
  const tx=Math.floor(aim.x),ty=Math.floor(aim.y),tz=Math.floor(aim.z),k=kk(tx,ty,tz);
  if(h==="water_bucket"){
   pours+=1;waterClicks.push({t:simNow,cell:k});
   const res=hook?await hook({tx,ty,tz,k,blocks,emitBlock,consume,at,item,items,worldAt,sim:()=>simNow,pours,fires}):null;
   if(res===false)events.push({type:"place_miss",cell:k});else if(res==="custom")events.push({type:"place_custom",cell:k});else{blocks.set(k,WATER);consume();events.push({type:"water_place",cell:k});}
  }else if(h==="bucket"){
   const cur=worldAt(tx,ty,tz);scoops.push({t:simNow,cell:k,cur:cur.name,pours});
   if(cur.name==="water"){
    if(Number(cur.getProperties?.().level??0)!==0){flowClicks.push(k);events.push({type:"bucket_flow",cell:k});return true;}
    if(failScoop&&failScoop({sim:simNow,pours,k,scoops:scoops.length})){events.push({type:"scoop_fail",cell:k,t:simNow});return true;}
    blocks.set(k,AIR);const bk=item("bucket");bk.count-=1;let wb=item("water_bucket");if(!wb){wb={name:"water_bucket",count:0};items.push(wb);}wb.count+=1;bot.heldItem=wb;events.push({type:"water_scoop",cell:k,t:simNow});
   }else if(cur.name==="air"){airClicks.push(k);events.push({type:"air_click",cell:k});}
   else throw new Error(`bucket at ${cur.name} ${k}`);
  }else throw new Error(`unexpected activate ${h}`);return true;
 };
 bot.deactivateItem=()=>{deactN+=1;};
 const budget={count:0,used:0,max:2},state={};
 const ctx={state,mcData:{itemsByName:{},blocksByName:{}},gotoBudget:budget,log:(s)=>logs.push(String(s)),sleep,
  executeAction:async(_b,cmd)=>{if(cmd.type==="equip")return{ok:true};if(cmd.type!=="goto")return{ok:false,message:`bad ${cmd?.type}`};gotoLog.push({t:simNow,x:cmd.x,y:cmd.y,z:cmd.z});const tx=Math.floor(cmd.x),ty=Math.floor(cmd.y),tz=Math.floor(cmd.z);for(const yy of [ty,ty+1]){const q=worldAt(tx,yy,tz);if(q.waterlogged||FLUID.test(q.name)||HOT.test(q.name))wet.push(kk(tx,ty,tz));}bot.entity.position=v(cmd.x,cmd.y,cmd.z);return{ok:true,message:"arrived"};}};
 const W={bot,blocks,items,item,state,ctx,budget,logs,events,waterClicks,scoops,airClicks,flowClicks,gotoLog,wet,sneaks,sneakTrue,ops,fires,sleepLog,worldAt,now:()=>simNow,listeners:()=>bot.listenerCount("blockUpdate")};
 Object.defineProperty(W,"actN",{get:()=>actN});Object.defineProperty(W,"deactN",{get:()=>deactN});return W;
}
function lakeSim({wb=1,bucket=0,hook=null,failScoop=null}={}){
 const blocks=new Map(),put=(x,y,z,b)=>blocks.set(kk(x,y,z),b),sources=[];
 for(let x=0;x<=4;x+=1)for(let z=0;z<=2;z+=1){put(x,40,z,LAVA);sources.push({x,y:40,z});}
 put(2,41,3,STONE);for(let x=-1;x<=6;x+=1)put(x,40,4,STONE);
 put(TGT.x,TGT.y,TGT.z,CAVE);put(NB.x,NB.y,NB.z,AIR);
 const items=[{name:"iron_pickaxe",count:1,maxDurability:250,durabilityUsed:0,used:0},{name:"water_bucket",count:wb},{name:"bucket",count:bucket}];
 const pool={key:"qa-m2b64-lake",pos:{x:2.5,y:40,z:4.5},sources};
 return {...mkSim({blocks,items,hook,failScoop}),pool};
}
const ironDelta=(w)=>{const it=w.item("iron_pickaxe");return[it.used||0,it.durabilityUsed||0];};
const note=(label,w)=>noteRun({label,max:w.budget.max,count:w.budget.count,gotosMax:w.gotoLog.length,wet:w.wet.length,iron:ironDelta(w),sneak:w.sneakTrue.length,bal:w.actN===w.deactN,listen:w.listeners()});
const clean=(w)=>w.sneaks.every(x=>x===false)&&w.sneakTrue.length===0&&w.bot._sneak===false&&w.bot._toolLock===false&&w.actN===w.deactN&&w.wet.length===0&&ironDelta(w)[0]===0&&ironDelta(w)[1]===0&&w.listeners()===0&&w.budget.max<=2&&w.budget.count<=2;
const runCool=async(w,mod=S)=>{const r=await mod.coolStarterPadStep(w.bot,w.state,w.pool,w.ctx,null,(s)=>w.logs.push(String(s)));return r;};

async function qa1a(mod){
 const w=lakeSim({hook:({tx,ty,tz,blocks,emitBlock,consume,at,sim,fires})=>{
  consume();
  at(sim()+2700,()=>{fires.push({t:sim(),listeners:w.listeners()});blocks.set(kk(tx,ty-1,tz),OBS);emitBlock(tx,ty,tz,CAVE,WATER);});
  return "custom";
 }});
 const r=await runCool(w,mod);note("qa1a",w);
 const good=r&&r.ok===true&&r.acted===true&&r.cooled===true&&r.padCooled===true&&r.reason==="speedrun-cool"&&w.waterClicks.length===1&&w.waterClicks[0].cell===TGTK&&w.fires.length===1&&w.fires[0].listeners===1&&w.scoops.length===1&&w.scoops[0].cell===TGTK&&w.scoops[0].cur==="water"&&(w.scoops[0].t-w.fires[0].t)<=1700&&w.item("water_bucket").count===1&&w.item("bucket").count===0&&w.airClicks.length===0&&w.flowClicks.length===0&&w.gotoLog.length===0&&w.budget.count===0&&w.logs.some(l=>/recovered=true newObs=1/.test(l))&&clean(w);
 return{good,r,w,fires:w.fires,scoops:w.scoops,sim:w.now()};
}
async function qa1b(mod){
 const w=lakeSim({hook:({tx,ty,tz,blocks,consume})=>{consume();blocks.set(NBK,WATER);blocks.set(FLOWK,FLOW2);blocks.set(kk(NB.x,ty-1,NB.z),OBS);blocks.set(kk(NB.x,ty-1,NB.z-1),OBS);return "custom";}});
 const r=await runCool(w,mod);note("qa1b",w);
 const fb=w.worldAt(FLOWCELL.x,FLOWCELL.y,FLOWCELL.z),good=r&&r.ok===true&&r.acted===true&&r.cooled===true&&w.waterClicks.length===1&&w.waterClicks[0].cell===TGTK&&w.scoops.length===1&&w.scoops[0].cell===NBK&&w.scoops[0].cur==="water"&&w.worldAt(NB.x,NB.y,NB.z).name==="air"&&fb.name==="water"&&Number(fb.getProperties().level)===2&&w.worldAt(TGT.x,TGT.y,TGT.z).name==="cave_air"&&w.item("water_bucket").count===1&&w.item("bucket").count===0&&w.airClicks.length===0&&w.flowClicks.length===0&&w.gotoLog.length===0&&w.budget.count===0&&w.logs.some(l=>/recovered=true newObs=2/.test(l))&&clean(w);
 return{good,r,w,fb,scoops:w.scoops,sim:w.now()};
}
async function qa2a(mod){
 const w=lakeSim({hook:({tx,ty,tz,blocks,consume,pours})=>{consume();if(pours===1){blocks.set(NBK,WATER);return "custom";}blocks.set(kk(tx,ty-1,tz),OBS);blocks.set(kk(tx,ty,tz),WATER);return "custom";}});
 const r=await runCool(w,mod);note("qa2a",w);
 const good=r&&r.ok===true&&r.acted===true&&r.cooled===true&&w.waterClicks.length===2&&w.waterClicks.every(c=>c.cell===TGTK)&&w.scoops.length===2&&w.scoops[0].cell===NBK&&w.scoops[0].cur==="water"&&w.scoops[1].cell===TGTK&&w.scoops[1].cur==="water"&&w.worldAt(NB.x,NB.y,NB.z).name==="air"&&w.worldAt(TGT.x,TGT.y,TGT.z).name==="air"&&w.item("water_bucket").count===1&&w.item("bucket").count===0&&w.airClicks.length===0&&w.flowClicks.length===0&&w.gotoLog.length===0&&w.budget.count===0&&w.logs.some(l=>/cool miss .*actual=cave_air\[0\] invWater=0/.test(l))&&w.logs.some(l=>/recovered=true newObs=1/.test(l))&&clean(w);
 return{good,r,w,scoops:w.scoops,sim:w.now()};
}
async function qa2bRefill(mod,{bucket=0}={}){
 const w=lakeSim({bucket,hook:({blocks,consume})=>{consume();blocks.set(NBK,WATER);return "custom";}});
 const r=await runCool(w,mod);note(`qa2b-refill-b${bucket}`,w);
 return{r,w,wb:w.item("water_bucket").count,nbName:w.worldAt(NB.x,NB.y,NB.z).name,airClicks:w.airClicks,gotoLog:w.gotoLog,logs:w.logs,clean:clean(w)};
}
async function qa2bFailScoop(mod,mode){
 let K=1,failed=0;
 const w=lakeSim({hook:({blocks,consume})=>{consume();blocks.set(NBK,WATER);return "custom";},failScoop:({pours})=>{if(pours<2)return false;if(mode==="persistent")return true;if(failed<K){failed+=1;return true;}return false;}});
 K=Math.min(3,S.pickVisibleWaterAims(w.bot,v(2.5,41+1.62,4.5),NB).length)||1;
 const r=await runCool(w,mod);note(`qa2b-failscoop-${mode}`,w);
 return{r,w,K,failed,wb:w.item("water_bucket").count,nbName:w.worldAt(NB.x,NB.y,NB.z).name,airClicks:w.airClicks,waterClicks:w.waterClicks,gotoLog:w.gotoLog,logs:w.logs,clean:clean(w)};
}
async function qa3a(mod){
 const w=lakeSim({hook:()=>"custom"});
 const r=await runCool(w,mod);note("qa3a",w);
 const good=r&&r.ok===false&&/speedrun-cast: cool water did not land/.test(String(r.message||""))&&w.waterClicks.length===2&&w.waterClicks.every(c=>c.cell===TGTK)&&w.item("water_bucket").count===1&&w.item("bucket").count===0&&w.now()<=6000&&w.airClicks.length===0&&w.gotoLog.length===0&&w.budget.count===0&&w.listeners()===0&&clean(w);
 return{good,r,w,sim:w.now(),sleeps:w.sleepLog.length};
}
async function qa3b(mod){
 const w=lakeSim({hook:({tx,ty,tz,blocks,consume})=>{consume();blocks.set(kk(tx,ty,tz),FLOW1);return "custom";}});
 const r=await runCool(w,mod);note("qa3b",w);
 const good=r&&r.ok===false&&/speedrun-cast: cool water did not land/.test(String(r.message||""))&&w.waterClicks.length===1&&w.now()<=1500&&w.item("water_bucket").count===0&&w.item("bucket").count===1&&w.worldAt(TGT.x,TGT.y,TGT.z).name==="water"&&Number(w.worldAt(TGT.x,TGT.y,TGT.z).getProperties().level)===1&&w.airClicks.length===0&&w.gotoLog.length===0&&w.budget.count===0&&w.listeners()===0&&clean(w);
 return{good,r,w,sim:w.now()};
}
async function qa3c(mod){
 const w=lakeSim({hook:({blocks,consume})=>{consume();blocks.set(FLOWK,FLOW2);return "custom";}});
 const r=await runCool(w,mod);note("qa3c",w);
 const fb=w.worldAt(FLOWCELL.x,FLOWCELL.y,FLOWCELL.z),good=r&&r.ok===false&&/speedrun-cast: cool water did not land/.test(String(r.message||""))&&w.waterClicks.length===1&&w.now()>=3600&&w.now()<=3900&&w.item("water_bucket").count===0&&w.item("bucket").count===1&&fb.name==="water"&&Number(fb.getProperties().level)===2&&w.worldAt(TGT.x,TGT.y,TGT.z).name==="cave_air"&&w.scoops.length===0&&w.airClicks.length===0&&w.flowClicks.length===0&&w.gotoLog.length===0&&w.budget.count===0&&w.listeners()===0&&w.logs.some(l=>/cool miss .*actual=cave_air\[0\] invWater=0/.test(l))&&clean(w);
 return{good,r,w,sim:w.now(),fb};
}

suite("[QA-1] extended 2400ms confirmation on consumed pending + 8-neighbor scan (delayed 2700ms and diagonal reject/flow ignore)",async(check)=>{
 await check("(a) delayed blockUpdate at 2700ms with wb 1->0: early waitWaterSource exit (not 3600ms), listener active then cleaned, spread newObs=1, 1 pour, tgt scooped back (wb=1), ok/cooled",async()=>{
  const t=await qa1a(S);ok(t.good,`QA-1a bad: r=${JSON.stringify(t.r)} fires=${JSON.stringify(t.fires)} scoops=${JSON.stringify(t.scoops)} wc=${t.w.waterClicks.length} sim=${t.sim} wb=${t.w.item("water_bucket").count} logs=${JSON.stringify(t.w.logs)}`);
  eq([t.w.waterClicks.length,t.fires.length,t.fires[0].listeners,t.scoops.length,t.scoops[0].cell,t.w.item("water_bucket").count,t.w.item("bucket").count,t.w.listeners(),t.w.gotoLog.length,t.w.budget.count,t.w.bot._sneak===false,t.w.bot._toolLock===false,t.w.actN===t.w.deactN],[1,1,1,1,TGTK,1,0,0,0,0,true,true,true],"QA-1a invariants");
  ok(t.scoops[0].t-t.fires[0].t<=1700,`wait did not exit early: fire=${t.fires[0].t} scoop=${t.scoops[0].t}`);
 });
 await check("(b) diagonal spill (dx=1,dz=-1) on tgt.y with newObs=2, earlier flowing water[2] neighbor ignored: scan picks strictly isWaterSource nb, nb scooped -> air, wb=1, ok/cooled",async()=>{
  const t=await qa1b(S);ok(t.good,`QA-1b bad: r=${JSON.stringify(t.r)} scoops=${JSON.stringify(t.scoops)} wc=${t.w.waterClicks.length} nb=${t.w.worldAt(NB.x,NB.y,NB.z).name} flow=${t.fb.name}[${t.fb.getProperties().level}] logs=${JSON.stringify(t.w.logs)}`);
  eq([t.w.waterClicks.length,t.w.waterClicks[0].cell,t.scoops.length,t.scoops[0].cell,t.w.worldAt(NB.x,NB.y,NB.z).name,t.fb.name,Number(t.fb.getProperties().level),t.w.item("water_bucket").count,t.w.item("bucket").count,t.w.airClicks.length,t.w.flowClicks.length,t.w.listeners(),t.w.gotoLog.length,t.w.budget.count],[1,TGTK,1,NBK,"air","water",2,1,0,0,0,0,0,0],"QA-1b invariants");
 });
});

suite("[QA-2] neighbor spill with newObs=0: i=0 refill+retry, and critical i=1 last-attempt branches",async(check)=>{
 await check("(a) i=0 spill newObs=0 -> bucket scoopTry(nb) refills (nb->air, wb=1) -> continue -> i=1 second pour cools (newObs=1) and recovers: 2 pours, wb=1, no water left, no pool ban",async()=>{
  const t=await qa2a(S);ok(t.good,`QA-2a bad: r=${JSON.stringify(t.r)} wc=${t.w.waterClicks.length} scoops=${JSON.stringify(t.scoops)} logs=${JSON.stringify(t.w.logs)}`);
  eq([t.w.waterClicks.length,t.w.waterClicks.map(c=>c.cell),t.scoops.map(s=>s.cell),t.w.worldAt(NB.x,NB.y,NB.z).name,t.w.worldAt(TGT.x,TGT.y,TGT.z).name,t.w.item("water_bucket").count,t.w.item("bucket").count,t.w.airClicks.length,t.w.gotoLog.length,t.w.budget.count,t.w.listeners()],[2,[TGTK,TGTK],[NBK,TGTK],"air","air",1,0,0,0,0,0],"QA-2a invariants");
 });
 await check("(b1) i=1 last attempt newObs=0 refilled=true (nb already air, wb=1): must not claim cooled/ok without cooling, must not re-scoop emptied air nb, honest cooling failure (single-kit and spare-bucket)",async()=>{
  const bad=[];
  for(const bucket of [0,1]){
   const t=await qa2bRefill(S,{bucket}),p=(cond,msg)=>{if(!cond)bad.push(`bucket=${bucket} ${msg}`);};
   p(!(t.r?.ok===true&&t.r?.cooled===true),`false success without cooling: r=${JSON.stringify(t.r)} logs=${JSON.stringify(t.logs)}`);
   p(/speedrun-cast: cool water did not land/.test(String(t.r?.message||"")),`honest cooling failure expected, got ${JSON.stringify(t.r?.message)}`);
   p(t.wb===1&&t.nbName==="air"&&t.airClicks.length===0&&t.w.flowClicks.length===0&&t.w.waterClicks.length===2&&t.w.listeners()===0,`recovery invariants wb=${t.wb} nb=${t.nbName} airClicks=${t.airClicks.length} wc=${t.w.waterClicks.length} gotos=${t.gotoLog.length} budget=${t.w.budget.count}`);
   p(t.clean,"clean invariants");
  }
  ok(bad.length===0,bad.join(" | "));
 });
 await check("(b2) i=1 last attempt newObs=0 refilled=false (scoopTry(nb) fails at i=1): transient recovery retry must not return false cooled/ok without cooling; persistent failure must fail honestly with no false success",async()=>{
  const bad=[],p=(cond,msg)=>{if(!cond)bad.push(msg);};
  const tr=await qa2bFailScoop(S,"transient");
  p(!(tr.r?.ok===true&&tr.r?.cooled===true),`transient returned false success without cooling: r=${JSON.stringify(tr.r)} logs=${JSON.stringify(tr.logs)}`);
  p(tr.wb===1&&tr.nbName==="air"&&tr.airClicks.length===0&&tr.w.waterClicks.length===2&&tr.w.scoops.length===5&&tr.w.listeners()===0&&tr.w.gotoLog.length<=2,`transient recovery invariants wb=${tr.wb} nb=${tr.nbName} airClicks=${tr.airClicks.length} scoops=${tr.w.scoops.length} gotos=${tr.w.gotoLog.length} budget=${tr.w.budget.count} K=${tr.K} failed=${tr.failed}`);
  p(tr.clean,"transient clean");
  const pe=await qa2bFailScoop(S,"persistent");
  p(pe.r?.ok!==true&&/not recovered/.test(String(pe.r?.message||"")),`persistent scoop failure must fail honestly: ${JSON.stringify(pe.r)}`);
  p(pe.wb===0&&pe.nbName==="water"&&pe.w.listeners()===0&&pe.clean,`persistent honest fail invariants wb=${pe.wb} nb=${pe.nbName} clean=${pe.clean}`);
  ok(bad.length===0,bad.join(" | "));
 });
});

suite("[QA-3] strict consumedPending gate (invWater>=preWater, WATER_RE water[1]) and no-water 2400ms fallback to original :748 fail",async(check)=>{
 await check("(a) wb not consumed (invWater>=preWater, wb=1): gate false, NO 2400ms extension, original fail('cool water did not land'), 2 retries only",async()=>{
  const t=await qa3a(S);ok(t.good,`QA-3a bad: r=${JSON.stringify(t.r)} sim=${t.sim} sleeps=${t.sleeps} wc=${t.w.waterClicks.length} logs=${JSON.stringify(t.w.logs)}`);
  eq([t.r.ok,t.r.message,t.w.waterClicks.length,t.w.item("water_bucket").count,t.w.listeners(),t.sim<=6000],[false,"speedrun-cast: cool water did not land",2,1,0,true],"QA-3a invariants");
 });
 await check("(b) act=water[level=1] in tgt with invWater=0: WATER_RE guard excludes gate -> no 2400ms wait, sim<=1500, immediate original fail",async()=>{
  const t=await qa3b(S);ok(t.good,`QA-3b bad: r=${JSON.stringify(t.r)} sim=${t.sim} logs=${JSON.stringify(t.w.logs)}`);
  eq([t.r.ok,t.r.message,t.w.waterClicks.length,t.w.now()<=1500,t.w.item("water_bucket").count,t.w.listeners()],[false,"speedrun-cast: cool water did not land",1,true,0,0],"QA-3b invariants");
 });
 await check("(c) cave_air + invWater=0 + no water[0] in tgt or 8 neighbors (only flowing water[2] in a neighbor): full 2400ms wait (3600<=sim<=3900), water[2] ignored, original fail, 0 listeners",async()=>{
  const t=await qa3c(S);ok(t.good,`QA-3c bad: r=${JSON.stringify(t.r)} sim=${t.sim} logs=${JSON.stringify(t.w.logs)}`);
  eq([t.r.ok,t.r.message,t.w.waterClicks.length,t.w.scoops.length,t.sim>=3600,t.sim<=3900,t.w.item("water_bucket").count,t.w.listeners(),Number(t.fb.getProperties().level)],[false,"speedrun-cast: cool water did not land",1,0,true,true,0,0,2],"QA-3c invariants");
 });
});

suite("[QA-4] in-memory negative control (baseline PASS -> mutant FAIL) on all 3 key branches",async(check)=>{
 await check("(a) disable extended waitWaterSource(..., 2400, 120) -> QA-1a fails (2700ms delayed water missed)",async()=>{
  const base=await qa1a(S);ok(base.good,`baseline QA-1a must pass: ${JSON.stringify(base.r)}`);
  const M=await loadMod("neg-2400",(s)=>rep(s,"if (await waitWaterSource(bot, tgt, ctx, 2400, 120)) {","if (false) {")),m=await qa1a(M);
  ok(!m.good,`QA-1a mutant must fail: good=${m.good} r=${JSON.stringify(m.r)}`);eq([base.r.ok,m.r.ok,/cool water did not land/.test(String(m.r.message||"")),m.w.waterClicks.length,m.w.item("water_bucket").count],[true,false,true,1,0],"mutant A");
 });
 await check("(b) disable 8-neighbor scan match -> QA-1b fails (diagonal nb not found, cool water did not land)",async()=>{
  const base=await qa1b(S);ok(base.good,`baseline QA-1b must pass: ${JSON.stringify(base.r)}`);
  const M=await loadMod("neg-scan",(s)=>rep(s,"if (isWaterSource(blockAt(bot, c.x, c.y, c.z))) { nb = c; break; }","if (false) { nb = c; break; }")),m=await qa1b(M);
  ok(!m.good,`QA-1b mutant must fail: good=${m.good} r=${JSON.stringify(m.r)}`);eq([base.r.ok,m.r.ok,/cool water did not land/.test(String(m.r.message||"")),m.w.scoops.length,m.w.item("water_bucket").count],[true,false,true,0,0],"mutant B");
 });
 await check("(c) disable newObs===0 refill+continue gate -> QA-2a fails (no refill, no 2nd pour)",async()=>{
  const base=await qa2a(S);ok(base.good,`baseline QA-2a must pass: ${JSON.stringify(base.r)}`);
  const M=await loadMod("neg-refill",(s)=>rep(s,"if (refilled && i + 1 < 2) continue;","if (false) continue;")),m=await qa2a(M);
  ok(!m.good,`QA-2a mutant must fail: good=${m.good} r=${JSON.stringify(m.r)}`);eq([base.w.waterClicks.length,m.w.waterClicks.length,m.r.ok,Boolean(m.r.cooled)],[2,1,false,false],"mutant C");
 });
});

const ANCHORS=[
 "const SPEEDRUN_REACH = 4.0","EYE_STAND = 1.62, EYE_SNEAK = 1.27","Math.min(2, Number(budget.max ?? 2))","rawSources < 14 || sources.length < 10",
 "if (sc.stalls >= 3) return await escalateSpeedrun","(Number(sc.padAttempts) || 0) < 2",'if (itemCount(bot, "water_bucket") < 1 && !(st._speedrunCast && st._speedrunCast.site))',
 "bot._toolLock = hadLock","if (invWater >= 1 && i + 1 < picks.length) continue;","if (picks.length === 1 && invWater >= 1 && i + 1 < 2) continue;",
 "if (invWater >= preWater && invWater >= 1) { if (await waitWaterSource(bot, tgt, ctx, 1200, 120))","if (pending) { if (await waitWaterSource(bot, tgt, ctx, 1200, 120))",
 "await pause(ctx, 240)","waitWaterSource(bot, tgt, ctx, 1200, 120)","maxMs = 1200, stepMs = 120","if (onUpd && offName)","for (const t of timers) clearTimeout(t); timers.clear();",
 "recovered=false","recovered=true","isWaterSource","phase0SealCell","pickVisibleWaterAim","|| !pickVisibleWaterAim","out.truncated = head < queue.length;",
 "[speedrun] cool miss border=","const pts =","slice(0, 3)","function bfsPath(bfs, targetKey) {","function isTimeoutReason(r) {","function botCellKey(bot) {",
 "const _useAt = useAt;","clearMoveControls(bot);","async function clickUseItem(bot, pt, ctx)","await bot.activateItem(); if (isLavaHazardNow(bot)) return lavaAbort(); await pause(ctx, 120);",
 "finally { try { bot.deactivateItem?.(); } catch { /* no controls */ } }","function predictedWaterKeys(bot, site, ph) {","const waterOpen = (b) => Boolean(b) && (dryPassable(b) || WATER_RE.test(bname(b)));",
 'const safe = stands.filter((s) => standSafeAfterWater(s, pKeys)), list = safe.length ? safe : stands, used = await useAt(bot, sc, list, "water_bucket", face, ctx, runAction);',
 "for (const yy of [y - 1, y, y + 1])","let rimWater = false; if (path && hops > 1)","if (b && (b.waterlogged || WATER_RE.test(bname(b)))) rimWater = true;","if (path && hops > 1 && rimWater)",
 "const shore = safe.filter((s) => s.y <= wc.y);","scoopRayHit","scoopAimPoints","scoopAimVisible","Date.now() + 45000","if (!pairBanned(combo)) out.push(combo);","if (pairBanned(combo)) continue;",
 "attempts >= 4","newObs >= 8 || (newObs >= 6 && maxFlowDist >= 3 && elapsed + stepMs >= 900)","(fluidLevel(b) > 0 || (dx === 0 && dz === 0))","if (dPath && dPath.length - 1 > 3 && gbFree)",
 'reason: "speedrun-resume-descend"',"if (hopCap > 1) { sc.waypointHopCap = 1; continue; }","PORTAL_LIT via speedrun-cast","no dry lighting stance","frame complete, interior dry, front lip removed",
 'if (res?.reason === "speedrun-cast: all scoop stands refused" && gbSpent) return budgetStop(null);'
];
const ADDED13=[
 'const consumedPending = invWater < preWater && invWater === 0 && !pending && !WATER_RE.test(bname(act));',
 'if (consumedPending) {',
 'if (await waitWaterSource(bot, tgt, ctx, 2400, 120)) { spread = await waitCoolSpread(bot, tgt, beforeObs, ctx); pick = cand; target = tgt; break; }',
 'let nb = null; for (const [dx, dz] of [[-1, 0], [1, 0], [0, -1], [0, 1], [-1, -1], [-1, 1], [1, -1], [1, 1]]) { const c = { x: tgt.x + dx, y: tgt.y, z: tgt.z + dz }; if (isWaterSource(blockAt(bot, c.x, c.y, c.z))) { nb = c; break; } }',
 'if (nb) {','const spilled = await waitCoolSpread(bot, nb, beforeObs, ctx);','if (spilled.newObs > 0) { spread = spilled; pick = cand; target = nb; break; }','let refilled = false;',
 'if (itemCount(bot, "bucket") > 0 && (await equipItem(bot, "bucket")) && heldName(bot) === "bucket") { const sc2 = await scoopTry(bot, nb, ctx); if (sc2?.nostall) return sc2; if (isLavaHazardNow(bot)) return lavaAbort(); refilled = itemCount(bot, "water_bucket") >= 1; }',
 'if (refilled && i + 1 < 2) continue;','spread = spilled; pick = cand; target = nb; break;','}','}'
];

suite("[QA-5] immutable git audit ac49378..46cb7c2, anchors, line audit, invariants and hygiene",async(check)=>{
 const repo=new URL("../../",import.meta.url),git=(...args)=>execFileSync("git",args,{cwd:repo,encoding:"utf8"}),base="ac49378",author="46cb7c2";
 const cast="agent/src/stages/overworld/speedrun-cast.js",econ="agent/src/stages/nether/economy-turbo.js";
 await check("(a) pinned 1 file +13/-0 (net +13<=30, 814<=831), line-by-line audit of 13 added lines, Vec3-only, 18 exports, MOLD/anchors/:748 intact, 0 diff untouched/frozen/tests, no seed/4.2/sneak",async()=>{
  eq(git("branch","--show-current").trim(),"work/legit-dragon");
  eq(git("diff","--numstat",base,author,"--","agent/src/").trim().split("\n").map(l=>l.split("\t")),[["13","0",cast]],"only speedrun-cast +13/-0");
  ok(13<=30,"net +13 <= +30");
  const src=git("show",`${author}:${cast}`),bsrc=git("show",`${base}:${cast}`),L=src.split("\n"),n=lines(src);
  eq([n,n<=831],[814,true],"wc 814 <= 831");
  eq(src.split("\n").filter(l=>/^\s*import\b/.test(l)),['import { Vec3 } from "vec3";'],"Vec3-only import");
  const names=["SPEEDRUN_REACH","SPEEDRUN_MOLD_PLAN","isWaterSource","EYE_STAND","EYE_SNEAK","effectiveEyeHeight","lookAim","speedrunFootSafe","speedrunBfsReachable","rayHitsTopFace","pickVisibleWaterAim","pickVisibleWaterAims","withSafeSpeedrunMovements","planSpeedrunSite","waitCoolSpread","waitWaterDrain","coolStarterPadStep","executeSpeedrunCastStep"];
  eq(Object.keys(S).sort(),names.slice().sort(),"18 exports");ok(names.length===18,"18 exports count");eq([S.SPEEDRUN_REACH,S.EYE_STAND,S.EYE_SNEAK],[4.0,1.62,1.27],"constants");
  const planLit=(s)=>{const i=s.indexOf("const P = {"),j=s.indexOf("\n};",i);return s.slice(i,j+3);};eq(planLit(src),planLit(bsrc),"MOLD plan changed");
  eq([S.SPEEDRUN_MOLD_PLAN.frame.length,S.SPEEDRUN_MOLD_PLAN.interior.length,S.SPEEDRUN_MOLD_PLAN.mold.length,S.SPEEDRUN_MOLD_PLAN.lip.length,S.SPEEDRUN_MOLD_PLAN.phases.map(p=>p.water)],[10,6,17,2,[[1,4,-1],[2,4,-1]]],"MOLD shape");ok(Object.isFrozen(S.SPEEDRUN_MOLD_PLAN)&&Object.isFrozen(S.SPEEDRUN_MOLD_PLAN.frame),"MOLD_PLAN frozen");
  ok(L[699].startsWith("export async function coolStarterPadStep("),"coolStarterPadStep start shifted");
  eq(L.slice(730,743).map(l=>l.trim()),ADDED13,"13 added lines at :731-743 audit");
  ok(L[747].includes('if (!isWaterSource(blockAt(bot, tgt.x, tgt.y, tgt.z))) return fail("speedrun-cast: cool water did not land"); pick = cand; target = tgt; break; }'),":748 fail missing");
  ok(L[759].trim()==="}","coolStarterPadStep end shifted");
  for(const tok of ANCHORS)ok(src.includes(tok),`anchor missing: ${tok.slice(0,80)}`);
  const dU0=git("diff","-U0",base,author,"--",cast).split("\n"),added=dU0.filter(l=>/^\+(?!\+)/.test(l)).map(l=>l.slice(1)),removed=dU0.filter(l=>/^-(?!-)/.test(l)).map(l=>l.slice(1));
  eq([added.length,removed.length],[13,0],"hunk +13/-0 audited");eq(added.map(l=>l.trim()),ADDED13,"git added lines audit");
  for(const bad of ["4.2","sneak = true","waitForTicks","110,61,186","110,62,186","109,63,188","109,61,189","13,23","14,23","108,62,187","108,61,189","107,62,189"])ok(!added.join("\n").includes(bad),`forbidden ${bad}`);
  assert.doesNotMatch(added.join("\n"),/\b(?:[1-9]\d+|\d{2,})\s*,\s*\d+\s*,\s*\d+\b/);
  for(const f of ["agent/src/stages/overworld/portal.js","agent/src/clear-run.js","agent/src/stages/nether/equipment.js","agent/src/stages/nether/expedition.js","agent/src/stages/overworld/lava-mold.js","agent/src/stages/overworld/shoreline.js","agent/src/combat-reflex.js",econ,"agent/src/planner/goal-planner.js","agent/src/stepctl.js","agent/src/fire-utils.js","agent/test/"])eq(git("diff",base,author,"--",f),"",`untouched ${f}`);
  eq([lines(git("show",`${base}:${econ}`)),lines(git("show",`${author}:${econ}`))],[350,350],"economy 350/350");
  const frozen=["progression","selftest","actions","insurance","runharness"].map(nm=>`agent/src/${nm}.js`);
  for(const from of ["875ed33",base])eq(git("diff",from,author,"--",...frozen),"",`frozen ${from}`);
 });
 await check("(b) ledger invariants (budget<=2, 0 wet, iron [0,0], 0 sneak, act balance, 0 listeners), 0 warnings, <=520 lines, clean EOF, pinned range only",async()=>{
  ok(ledger.length>=12,`ledger ${ledger.length}`);for(const e of [...ledger])eq([e.max<=2,e.count<=2,e.gotosMax<=2,e.wet,e.iron,e.sneak,e.bal,e.listen],[true,true,true,0,[0,0],0,true,0],e.label);
  await settle();eq(warnings,[]);
  const self=readFileSync(new URL(import.meta.url),"utf8"),n=lines(self);
  assert.ok(n<=520,`wc ${n} <= 520`);assert.ok(self.endsWith("\n")&&!self.endsWith("\n\n"),"clean EOF");assert.doesNotMatch(self,/[ \t]+\n/);assert.doesNotMatch(self,/\bsetTimeout\s*\(/);
  assert.doesNotMatch(self,/git\([^)]*"HEAD"/);assert.doesNotMatch(self,/git\("diff",\s*"46cb7c2"\s*[,)]/);
  for(const m of self.matchAll(/git\("diff"[^)]*\)/g))ok(m[0].includes("base")||m[0].includes("from")||m[0].includes("author"),`unpinned diff: ${m[0]}`);
 });
});
