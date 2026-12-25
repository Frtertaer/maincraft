// m2b63-qa independent adversarial suite for pinned author range 95fca6b..358d439 (TEMP_SAME_FAMILY_QA)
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
function suite(name,run){test(name,async()=>{const fails=[],check=async(label,probe)=>{try{await probe();}catch(e){fails.push(`${label} -> ${e.message}`);}};await run(check);await settle();if(fails.length)assert.fail(fails.join("\n"));});}

const SURL=new URL("../src/stages/overworld/speedrun-cast.js",import.meta.url);
const S=await import(SURL);
const rep=(s,a,b)=>{if(!s.includes(a))throw new Error(`anchor missing: ${a.slice(0,80)}`);return s.replace(a,b);};
const EXPOSE=(s)=>{for(const nm of ["clickUseItem","lightStageStep"])s=rep(s,`async function ${nm}(`,`export async function ${nm}(`);s=rep(s,"function standCells(","export function standCells(");return s;};
async function loadMod(tag,transform=EXPOSE){const url=new URL(SURL.href+`?qa-m2b63-${tag}`);const hook=registerHooks({load(id,ctx,next){const mod=next(id,ctx);if(id===url.href)return{...mod,source:transform(String(mod.source))};return mod;}});try{return await import(url.href);}finally{hook.deregister();}}
const E=await loadMod("expose");

const FLUID_RE=/^(water|flowing_water|lava|flowing_lava|bubble_column)$/;
const B=(name,o={})=>{const lvl=o.level??0,b={name,boundingBox:o.bb??(FLUID_RE.test(name)?"empty":(o.solid===false?"empty":"block")),waterlogged:!!o.wl,metadata:lvl,stateProperties:FLUID_RE.test(name)?{level:lvl}:undefined,_properties:FLUID_RE.test(name)?{level:lvl}:{}};b.getProperties=()=>({...b._properties});return b;};
const AIR=B("air",{solid:false}), STONE=B("stone"), OBS=B("obsidian"), PORTAL=B("nether_portal"), WATER=B("water");
const SITE={ox:0,oy:60,oz:0,ux:1,uz:0,wx:0,wz:1,key:"qa-m2b63-s1",needed:10,blockedKeys:new Set()};
const P=S.SPEEDRUN_MOLD_PLAN;
const scell=(uv)=>({x:SITE.ox+uv[0]*SITE.ux+uv[2]*SITE.wx,y:SITE.oy+uv[1],z:SITE.oz+uv[0]*SITE.uz+uv[2]*SITE.wz});
function mkWorld(extra=[]){const blocks=new Map(),put=(x,y,z,b)=>blocks.set(kk(x,y,z),b);for(let x=-2;x<=8;x+=1)for(let z=-3;z<=6;z+=1)put(x,59,z,STONE);for(const uv of P.frame){const c=scell(uv);put(c.x,c.y,c.z,OBS);}for(const [x,y,z,b] of extra)put(x,y,z,b);return blocks;}
const lightAll=(blocks)=>{for(const uv of P.interior){const c=scell(uv);blocks.set(kk(c.x,c.y,c.z),PORTAL);}};
const frameOk=(blocks)=>P.frame.every((uv)=>{const c=scell(uv),b=blocks.get(kk(c.x,c.y,c.z));return b&&b.name==="obsidian";});
const portalCountOf=(w)=>P.interior.filter((uv)=>{const c=scell(uv);return w.at(c.x,c.y,c.z).name==="nether_portal";}).length;
const PLACE_KEYS=["cursorX","cursorY","cursorZ","direction","hand","insideBlock","location","sequence","worldBorderHit"], DIR_N=[[0,-1,0],[0,1,0],[0,0,-1],[0,0,1],[-1,0,0],[1,0,0]];
function placeShape(pkt){if(!pkt||typeof pkt!=="object")return null;if(Object.keys(pkt).sort().join(",")!==PLACE_KEYS.join(","))return null;const l=pkt.location;if(!l||!Number.isFinite(l.x)||!Number.isFinite(l.y)||!Number.isFinite(l.z))return null;if(![0,1,2,3,4,5].includes(pkt.direction)||pkt.hand!==0||pkt.insideBlock!==false||typeof pkt.sequence!=="number"||typeof pkt.worldBorderHit!=="boolean")return null;for(const k of ["cursorX","cursorY","cursorZ"])if(!Number.isFinite(pkt[k])||pkt[k]<0||pkt[k]>1)return null;const d=DIR_N[pkt.direction];return{x:Math.floor(l.x)+d[0],y:Math.floor(l.y)+d[1],z:Math.floor(l.z)+d[2]};}
function paperPlace(pkt,blocks){const t=placeShape(pkt);if(!t)return null;const isInt=P.interior.some((uv)=>{const c=scell(uv);return c.x===t.x&&c.y===t.y&&c.z===t.z;});if(!isInt||!frameOk(blocks))return null;lightAll(blocks);return t;}
const budgetOf=(c=0,max=2)=>({count:c,used:c,max});
function mkBot(blocks,start=[1.5,60,1.5],{flint=1,fire=0,wb=0,lb=0,write=true,actBlock=true}={}){
  const inv=[{name:"iron_pickaxe",count:1,maxDurability:250,durabilityUsed:0,used:0},{name:"flint_and_steel",count:flint},{name:"fire_charge",count:fire},{name:"water_bucket",count:wb},{name:"lava_bucket",count:lb},{name:"bucket",count:0},{name:"cobblestone",count:0}];
  const w={bot:new EventEmitter(),blocks,inv,writes:[],swings:[],ab:[],activates:[],deactivates:[],gotos:[],sleeps:[],wet:[],sneakTrue:[],controls:{},onWrite:null,onActivateBlock:null};
  const at=(x,y,z)=>blocks.get(kk(x,y,z))||AIR, item=(n)=>inv.find(i=>i.name===n), count=(n)=>item(n)?.count||0;
  w.at=at; w.item=item; w.count=count;
  const bot=w.bot;
  Object.assign(bot,{entity:{position:v(...start),velocity:v(0,0,0),height:1.8,eyeHeight:1.62,onGround:true},inventory:{items:()=>inv,slots:[]},heldItem:null,_toolLock:false,
    getControlState:(n)=>(n==="sneak"?false:!!w.controls[n]),
    setControlState:(n,on)=>{w.controls[n]=!!on;if(n==="sneak"&&on)w.sneakTrue.push(1);},
    blockAt:(p)=>{const x=Math.floor(p.x),y=Math.floor(p.y),z=Math.floor(p.z),b=at(x,y,z);return Object.assign(Object.create(b),{position:v(x,y,z)});},
    lookAt:async(pt)=>{bot._aim=pt;},equip:async(it)=>{bot.heldItem=it;return true;},placeBlock:async()=>false,
    activateItem:async()=>{w.activates.push(1);return true;},deactivateItem:()=>{w.deactivates.push(1);},swingArm:(hand)=>w.swings.push(hand)});
  if(write)bot._client={write:(name,pkt)=>{w.writes.push([name,pkt]);w.onWrite?.(name,pkt);}};
  if(actBlock)bot.activateBlock=async(block,dir,cursor)=>{w.ab.push({block,dir,cursor});return w.onActivateBlock?await w.onActivateBlock(block,dir,cursor):true;};
  w.listeners=()=>bot.eventNames().reduce((n,e)=>n+bot.listenerCount(e),0);
  w.iron=()=>{const it=item("iron_pickaxe");return[it.used||0,it.durabilityUsed||0];};
  w.bal=()=>w.activates.length===w.deactivates.length;
  return w;
}
function makeCtx(w,{budget=budgetOf(0),mode="ok"}={}){
  return{gotoBudget:budget,state:{},mcData:{},sleep:async(ms)=>{w.sleeps.push(ms);},log:()=>{},
    executeAction:async(_b,cmd)=>{if(!cmd||cmd.type!=="goto")return{ok:false,message:`bad ${cmd?.type}`};const tx=Math.floor(cmd.x),ty=Math.floor(cmd.y),tz=Math.floor(cmd.z);w.gotos.push(kk(tx,ty,tz));
      if(typeof mode==="function")return await mode(cmd,w);
      if(mode==="lava")return{ok:false,reason:"speedrun-lava",message:"speedrun-cast: aborted (in lava / rescue active)"};
      if(mode==="budget")return{ok:false,reason:"goto-budget",message:"speedrun goto budget spent"};
      if(mode==="no_path")return{ok:false,reason:"no_path",message:"no path found"};
      for(const yy of [ty,ty+1]){const q=w.at(tx,yy,tz);if(q.waterlogged||FLUID_RE.test(q.name))w.wet.push(kk(tx,ty,tz));}
      w.bot.entity.position=v(cmd.x,cmd.y,cmd.z);return{ok:true,message:"arrived"};}};
}
const note=(label,w,budget)=>ledger.push({label,max:budget?.max??2,count:budget?.count??0,gotosMax:w.gotos.length,wet:w.wet.length,iron:w.iron(),sneak:w.sneakTrue.length,bal:w.bal(),listen:w.listeners()});
const mkSc=(over={})=>({poolKey:"qa-pool",site:SITE,siteKey:SITE.key,stage:"light",stalls:0,standBans:{},phaseIdx:0,cellIdx:0,phaseWater:false,lightTries:0,...over});
const faceFor=(u,item="flint_and_steel")=>{const base=scell([u,0,0]),target=scell([u,1,0]),pt=v(base.x+0.5,base.y+1,base.z+0.5);pt.rayRef=base;pt.rayTarget=target;pt.rayItem=item;return{base,target,pt};};
const bfsOf=(w)=>S.speedrunBfsReachable(w.bot,w.bot.entity.position,420);

async function paperCase(mod,{item="flint_and_steel",off=0}={}){
  const blocks=mkWorld(), w=mkBot(blocks,[1.5+off,60,1.5],{flint:item==="flint_and_steel"?1:0,fire:item==="fire_charge"?1:0});
  const sc=mkSc(), budget=budgetOf(0), ctx=makeCtx(w,{budget}), says=[];
  w.onWrite=(name,pkt)=>{if(name==="block_place")paperPlace(pkt,blocks);};
  const r=await mod.lightStageStep(w.bot,sc,SITE,ctx,null,bfsOf(w),(m)=>says.push(m));
  note(`qa1a-${item}-${off}`,w,budget);
  const bp=w.writes.filter(([n])=>n==="block_place"), pkt=bp[0]?.[1], portalCount=portalCountOf(w);
  const pktExact=bp.length===1&&pkt&&Object.keys(pkt).sort().join(",")===PLACE_KEYS.join(",")&&pkt.location&&pkt.location.x===1&&pkt.location.y===60&&pkt.location.z===0&&pkt.direction===1&&pkt.hand===0&&pkt.cursorX===0.5&&pkt.cursorY===1&&pkt.cursorZ===0.5&&pkt.insideBlock===false&&pkt.sequence===0&&pkt.worldBorderHit===false;
  const good=r&&r.ok===true&&r.acted===true&&r.done===true&&r.lit===true&&r.fallback===false&&r.reason==="speedrun-light"&&r.message==="PORTAL_LIT via speedrun-cast"&&portalCount===6&&pktExact&&w.activates.length===0&&w.deactivates.length===0&&w.swings.length===1&&w.swings[0]==="right"&&w.ab.length===0&&w.sleeps.length===1&&w.sleeps[0]===120&&w.gotos.length===0&&w.bal()&&w.wet.length===0&&w.sneakTrue.length===0&&w.iron()[0]===0&&w.iron()[1]===0&&w.listeners()===0&&budget.count<=2&&sc.lightTries===0&&says.includes("PORTAL_LIT via speedrun-cast");
  return{good,r,w,sc,budget,item,off,bp,pkt,portalCount,pktExact,says};
}
async function qa1a(mod){const cases=[];for(const c of [{item:"flint_and_steel",off:0},{item:"fire_charge",off:0},{item:"flint_and_steel",off:0.45},{item:"flint_and_steel",off:-0.45}])cases.push(await paperCase(mod,c));return{good:cases.every(c=>c.good),cases};}
async function qa1b(mod){
  const blocks=mkWorld(), w=mkBot(blocks,[1.5,60,1.5],{flint:1,write:false,actBlock:true});
  const sc=mkSc(), budget=budgetOf(0), ctx=makeCtx(w,{budget}), says=[];
  w.onActivateBlock=async(block,dir,cursor)=>{const okb=block&&block.name==="obsidian"&&block.position&&block.position.x===1&&block.position.y===60&&block.position.z===0,okd=dir&&dir.x===0&&dir.y===1&&dir.z===0,okc=cursor&&cursor.x===0.5&&cursor.y===1&&cursor.z===0.5;if(okb&&okd&&okc&&frameOk(blocks)){lightAll(blocks);return true;}return false;};
  const r=await mod.lightStageStep(w.bot,sc,SITE,ctx,null,bfsOf(w),(m)=>says.push(m));
  note("qa1b",w,budget);
  const portalCount=portalCountOf(w), call=w.ab[0];
  const good=r&&r.ok===true&&r.acted===true&&r.done===true&&r.lit===true&&r.message==="PORTAL_LIT via speedrun-cast"&&r.reason==="speedrun-light"&&portalCount===6&&w.ab.length===1&&call&&call.block&&call.block.name==="obsidian"&&call.block.position.x===1&&call.block.position.y===60&&call.block.position.z===0&&call.dir&&call.dir.x===0&&call.dir.y===1&&call.dir.z===0&&call.cursor&&call.cursor.x===0.5&&call.cursor.y===1&&call.cursor.z===0.5&&w.writes.length===0&&w.activates.length===0&&w.deactivates.length===0&&w.swings.length===0&&w.sleeps.length===1&&w.sleeps[0]===120&&w.gotos.length===0&&w.bal()&&w.wet.length===0&&w.sneakTrue.length===0&&w.iron()[0]===0&&w.iron()[1]===0&&w.listeners()===0&&budget.count<=2&&sc.lightTries===0;
  return{good,r,w,sc,budget,portalCount,call,says};
}
async function qa1cCase(mod,{extra,start}){
  const blocks=mkWorld(extra), w=mkBot(blocks,start,{flint:1,write:true,actBlock:true}), budget=budgetOf(0), ctx=makeCtx(w,{budget}), {pt}=faceFor(1,"flint_and_steel");
  const r=await mod.clickUseItem(w.bot,pt,ctx);
  note("qa1c",w,budget);
  const good=r&&r.ok===false&&r.reason==="ray-blocked"&&w.writes.length===0&&w.ab.length===0&&w.activates.length===0&&w.deactivates.length===0&&w.swings.length===0&&w.sleeps.length===0&&w.gotos.length===0&&w.bal()&&w.wet.length===0&&w.sneakTrue.length===0&&w.iron()[0]===0&&w.iron()[1]===0&&w.listeners()===0&&budget.count<=2;
  return{good,r,w,budget,blocks,pt};
}
async function qa1dBucket(mod,item){
  const blocks=mkWorld(), w=mkBot(blocks,[1.5,60,1.5],{wb:item==="water_bucket"?1:0,lb:item==="lava_bucket"?1:0,write:true,actBlock:true});
  w.bot.heldItem=w.item(item); const budget=budgetOf(0), ctx=makeCtx(w,{budget}), {pt}=faceFor(1,item);
  const r=await mod.clickUseItem(w.bot,pt,ctx);
  note(`qa1d-${item}`,w,budget);
  const bp=w.writes.filter(([n])=>n==="block_place");
  const good=r&&r.ok===true&&bp.length===0&&w.writes.length===0&&w.ab.length===0&&w.activates.length===1&&w.deactivates.length===1&&w.bal()&&w.swings.length===0&&w.sleeps.length===1&&w.sleeps[0]===120&&w.gotos.length===0&&w.wet.length===0&&w.sneakTrue.length===0&&w.iron()[0]===0&&w.iron()[1]===0&&w.listeners()===0&&budget.count<=2;
  return{good,r,w,budget,bp};
}
async function qa1eLegacy(mod){
  const blocks=mkWorld(), w=mkBot(blocks,[1.5,60,1.5],{flint:1,write:false,actBlock:false}), budget=budgetOf(0), ctx=makeCtx(w,{budget}), {pt}=faceFor(1,"flint_and_steel");
  const r=await mod.clickUseItem(w.bot,pt,ctx);
  note("qa1e",w,budget);
  const good=r&&r.ok===true&&w.writes.length===0&&w.ab.length===0&&w.activates.length===1&&w.deactivates.length===1&&w.bal()&&w.swings.length===0&&w.sleeps.length===1&&w.sleeps[0]===120&&w.gotos.length===0&&w.wet.length===0&&w.sneakTrue.length===0&&w.iron()[0]===0&&w.iron()[1]===0&&w.listeners()===0&&budget.count<=2;
  return{good,r,w,budget};
}

async function qa2a(mod){
  const blocks=mkWorld(), w=mkBot(blocks,[1.5,60,1.5],{flint:1});
  const sc=mkSc({lightTries:0}), budget=budgetOf(0), ctx=makeCtx(w,{budget}), says=[];
  let curTick=0, t1Polls=0, t2Polls=0, pendingBase1=false, base0Tries=0, base1Clicks=0;
  ctx.sleep=async(ms)=>{w.sleeps.push(ms);if(ms===50){if(curTick===1)t1Polls+=1;else if(curTick===2){t2Polls+=1;if(pendingBase1&&t2Polls===12)lightAll(blocks);}}};
  w.onWrite=(name,pkt)=>{if(name!=="block_place")return;const t=placeShape(pkt);if(!t)return;if(t.x===1&&t.y===61&&t.z===0){base0Tries+=1;return;}if(t.x===2&&t.y===61&&t.z===0&&frameOk(blocks)){base1Clicks+=1;pendingBase1=true;t2Polls=0;}};
  const bfs=bfsOf(w);
  curTick=1; const r1=await mod.lightStageStep(w.bot,sc,SITE,ctx,null,bfs,(m)=>says.push(m));
  const lt1=sc.lightTries, t1Writes=w.writes.length;
  curTick=2; const r2=await mod.lightStageStep(w.bot,sc,SITE,ctx,null,bfs,(m)=>says.push(m));
  note("qa2a",w,budget);
  const bp=w.writes.filter(([n])=>n==="block_place"), portalCount=portalCountOf(w);
  const good=r1&&r1.ok===true&&r1.acted===false&&r1.done===false&&r1.fallback===false&&r1.reason==="speedrun-light"&&r1.message==="speedrun-cast: ignition did not verify yet"&&lt1===1&&t1Polls===16&&t1Writes===1&&base0Tries===1&&r2&&r2.ok===true&&r2.acted===true&&r2.done===true&&r2.lit===true&&r2.fallback===false&&r2.reason==="speedrun-light"&&r2.message==="PORTAL_LIT via speedrun-cast"&&sc.lightTries===1&&t2Polls===12&&base1Clicks===1&&bp.length===2&&bp[0][1].location.x===1&&bp[1][1].location.x===2&&w.activates.length===0&&w.deactivates.length===0&&w.bal()&&w.gotos.length===0&&budget.count<=2&&w.wet.length===0&&w.sneakTrue.length===0&&w.iron()[0]===0&&w.iron()[1]===0&&w.listeners()===0&&portalCount===6&&Object.keys(sc.standBans).length===0&&sc.stalls===0&&says.includes("PORTAL_LIT via speedrun-cast");
  return{good,r1,r2,sc,w,budget,t1Polls,t2Polls,base0Tries,base1Clicks,bp,portalCount,lt1,t1Writes};
}
async function qa2b(mod){
  const blocks=mkWorld([[1,61,1,STONE]]), w=mkBot(blocks,[2.5,60,1.5],{flint:1});
  const sc=mkSc({lightTries:0}), budget=budgetOf(0), ctx=makeCtx(w,{budget,mode:"no_path"}), says=[], state={_speedrunCast:sc};
  const bfs=new Map([["2,60,1",{x:2,y:60,z:1,key:"2,60,1",hops:0,parent:null}],["2,60,-1",{x:2,y:60,z:-1,key:"2,60,-1",hops:1,parent:"2,60,1"}]]);
  w.onWrite=(name,pkt)=>{if(name==="block_place")paperPlace(pkt,blocks);};
  const r=await mod.lightStageStep(w.bot,sc,SITE,ctx,null,bfs,(m)=>says.push(m));
  note("qa2b",w,budget);
  const bp=w.writes.filter(([n])=>n==="block_place"), portalCount=portalCountOf(w);
  const good=r&&r.ok===true&&r.acted===true&&r.done===true&&r.lit===true&&r.message==="PORTAL_LIT via speedrun-cast"&&r.reason==="speedrun-light"&&!String(r.message).includes("no dry lighting stance")&&portalCount===6&&w.gotos.length===1&&w.gotos[0]==="2,60,-1"&&budget.count===1&&bp.length===1&&bp[0][1].location.x===2&&bp[0][1].direction===1&&w.activates.length===0&&w.deactivates.length===0&&w.bal()&&w.wet.length===0&&w.sneakTrue.length===0&&w.iron()[0]===0&&w.iron()[1]===0&&w.listeners()===0&&sc.lightTries===0&&sc.stalls===0&&sc.site===SITE&&!state._speedrunBannedSites&&Object.keys(sc.standBans).join(",")==="2,60,-1";
  return{good,r,w,sc,budget,state,portalCount,bp};
}

async function qa3a(mod){
  const blocks=mkWorld(); lightAll(blocks);
  const w=mkBot(blocks,[1.5,60,1.5],{flint:1}), sc=mkSc({lightTries:5}), budget=budgetOf(0), ctx=makeCtx(w,{budget}), says=[], bans0=JSON.stringify(sc.standBans);
  const r=await mod.lightStageStep(w.bot,sc,SITE,ctx,null,new Map(),(m)=>says.push(m));
  note("qa3a",w,budget);
  const good=r&&r.ok===true&&r.acted===true&&r.done===true&&r.lit===true&&r.fallback===false&&r.reason==="speedrun-light"&&r.message==="PORTAL_LIT via speedrun-cast"&&r.portal&&r.portal.x===1&&r.portal.y===61&&r.portal.z===0&&w.writes.length===0&&w.ab.length===0&&w.activates.length===0&&w.deactivates.length===0&&w.swings.length===0&&w.gotos.length===0&&w.sleeps.length===0&&w.bal()&&w.wet.length===0&&w.sneakTrue.length===0&&w.iron()[0]===0&&w.iron()[1]===0&&w.listeners()===0&&sc.lightTries===5&&JSON.stringify(sc.standBans)===bans0&&sc.stalls===0&&sc.site===SITE&&says.includes("PORTAL_LIT via speedrun-cast");
  return{good,r,w,sc,budget};
}
async function qa3bLava(mod){
  const blocks=mkWorld([[11,59,1,WATER]]), w=mkBot(blocks,[10.5,60,1.5],{flint:1}), sc=mkSc({lightTries:0,stalls:0}), budget=budgetOf(0), ctx=makeCtx(w,{budget,mode:"lava"}), says=[], state={_speedrunCast:sc};
  const bfs=new Map([["10,60,1",{x:10,y:60,z:1,key:"10,60,1",hops:0,parent:null}],["11,60,1",{x:11,y:60,z:1,key:"11,60,1",hops:1,parent:"10,60,1"}],["1,60,1",{x:1,y:60,z:1,key:"1,60,1",hops:2,parent:"11,60,1"}]]);
  const r=await mod.lightStageStep(w.bot,sc,SITE,ctx,null,bfs,(m)=>says.push(m));
  note("qa3b-lava",w,budget);
  const good=r&&r.ok===true&&r.acted===false&&r.fallback===false&&r.nostall===true&&r.reason==="speedrun-lava"&&r.message==="speedrun-cast: aborted (in lava / rescue active)"&&sc.lightTries===0&&sc.stalls===0&&sc.site===SITE&&!state._speedrunBannedSites&&Object.keys(sc.standBans).length===0&&w.writes.length===0&&w.ab.length===0&&w.activates.length===0&&w.deactivates.length===0&&w.swings.length===0&&w.gotos.length===1&&w.gotos[0]==="11,60,1"&&budget.count===1&&w.sleeps.length===0&&w.wet.length===0&&w.sneakTrue.length===0&&w.iron()[0]===0&&w.iron()[1]===0&&w.listeners()===0&&w.bal();
  return{good,r,w,sc,budget,state,blocks};
}
async function qa3bBudget(mod){
  const blocks=mkWorld(), w=mkBot(blocks,[10.5,60,1.5],{flint:1}), sc=mkSc({lightTries:0,stalls:0}), budget=budgetOf(2,2), ctx=makeCtx(w,{budget}), says=[], state={_speedrunCast:sc};
  const bfs=new Map([["10,60,1",{x:10,y:60,z:1,key:"10,60,1",hops:0,parent:null}],["1,60,1",{x:1,y:60,z:1,key:"1,60,1",hops:1,parent:"10,60,1"}]]);
  const r=await mod.lightStageStep(w.bot,sc,SITE,ctx,null,bfs,(m)=>says.push(m));
  note("qa3b-budget",w,budget);
  const good=r&&r.ok===true&&r.acted===false&&r.done===false&&r.fallback===false&&r.nostall===true&&r.reason==="speedrun-budget"&&r.message==="speedrun goto budget spent"&&sc.lightTries===0&&sc.stalls===0&&sc.site===SITE&&!state._speedrunBannedSites&&Object.keys(sc.standBans).length===0&&w.writes.length===0&&w.ab.length===0&&w.activates.length===0&&w.deactivates.length===0&&w.swings.length===0&&w.gotos.length===0&&budget.count===2&&w.sleeps.length===0&&w.wet.length===0&&w.sneakTrue.length===0&&w.iron()[0]===0&&w.iron()[1]===0&&w.listeners()===0&&w.bal();
  return{good,r,w,sc,budget,state};
}
async function qa3c(mod){
  const blocks=mkWorld(), w=mkBot(blocks,[25.5,60,1.5],{flint:1}), sc=mkSc({lightTries:0}), budget=budgetOf(0), ctx=makeCtx(w,{budget}), says=[];
  const bfs=new Map([["20,60,1",{x:20,y:60,z:1,key:"20,60,1",hops:0,parent:null}],["21,60,1",{x:21,y:60,z:1,key:"21,60,1",hops:1,parent:"20,60,1"}],["22,60,1",{x:22,y:60,z:1,key:"22,60,1",hops:2,parent:"21,60,1"}],["23,60,1",{x:23,y:60,z:1,key:"23,60,1",hops:3,parent:"22,60,1"}],["2,60,2",{x:2,y:60,z:2,key:"2,60,2",hops:4,parent:"23,60,1"}],["3,60,1",{x:3,y:60,z:1,key:"3,60,1",hops:1,parent:"21,60,1"}]]);
  const {base,pt}=faceFor(1,"flint_and_steel"), stands=E.standCells(w.bot,bfs,sc,P.interior.map(scell),pt,{rayIgnore:kk(base.x,base.y,base.z),faceNormal:v(0,1,0)}), mm={};
  for(const s of stands)mm[s.cell.key]=s.margin;
  w.onWrite=(name,pkt)=>{if(name==="block_place")paperPlace(pkt,blocks);};
  const r=await mod.lightStageStep(w.bot,sc,SITE,ctx,null,bfs,(m)=>says.push(m));
  note("qa3c",w,budget);
  const bp=w.writes.filter(([n])=>n==="block_place"), portalCount=portalCountOf(w);
  const good=mm["3,60,1"]===0&&mm["2,60,2"]===1&&r&&r.ok===true&&r.acted===true&&r.done===true&&r.lit===true&&r.message==="PORTAL_LIT via speedrun-cast"&&portalCount===6&&w.gotos.length===1&&w.gotos[0]==="2,60,2"&&budget.count===1&&bp.length===1&&w.activates.length===0&&w.deactivates.length===0&&w.bal()&&w.wet.length===0&&w.sneakTrue.length===0&&w.iron()[0]===0&&w.iron()[1]===0&&w.listeners()===0&&sc.lightTries===0&&Object.keys(sc.standBans).length===0;
  return{good,r,w,sc,budget,mm,stands,bp,portalCount};
}

suite("[QA-1] clickUseItem block_place 1.21.1 for flint_and_steel+fire_charge, activateBlock fallback, ray/reach refusal, untouched buckets, legacy",async(check)=>{
  await check("(a) Paper 1.21.1 simulator (write present, use_item rejected): flint_and_steel, fire_charge and +/-0.45 stand offsets send exactly 1 block_place with exact fields + swingArm, 0 activateItem/deactivateItem, 6/6 nether_portal",async()=>{
    const t=await qa1a(E); ok(t.good,`QA-1a bad: ${JSON.stringify(t.cases.map(c=>({item:c.item,off:c.off,good:c.good,r:c.r,writes:c.w.writes.length,acts:c.w.activates,deacts:c.w.deactivates,swings:c.w.swings,portal:c.portalCount})))}`);
    eq(t.cases.length,4,"4 variants");
    for(const c of t.cases){eq([c.bp.length,c.w.activates.length,c.w.deactivates.length,c.w.swings.length,c.w.swings[0],c.w.ab.length,c.w.gotos.length,c.portalCount,c.budget.count<=2,c.r.done,c.r.lit,c.r.message,c.r.reason,c.r.fallback],[1,0,0,1,"right",0,0,6,true,true,true,"PORTAL_LIT via speedrun-cast","speedrun-light",false],`${c.item} off=${c.off}`);eq(Object.keys(c.pkt).sort(),PLACE_KEYS,`block_place fields ${c.item}`);eq([c.pkt.location.x,c.pkt.location.y,c.pkt.location.z,c.pkt.direction,c.pkt.hand,c.pkt.cursorX,c.pkt.cursorY,c.pkt.cursorZ,c.pkt.insideBlock,c.pkt.sequence,c.pkt.worldBorderHit],[1,60,0,1,0,0.5,1,0.5,false,0,false],`block_place 1.21.1 values ${c.item} off=${c.off}`);}
    eq([ledger.filter(e=>e.label.startsWith("qa1a")).length,t.cases.every(c=>c.w.sleeps.length===1&&c.w.sleeps[0]===120)],[4,true],"one pause(120) per Paper click");
  });
  await check("(b) no _client.write but activateBlock present: calls activateBlock(block@base, Vec3(0,1,0), Vec3(0.5,1,0.5)) with 0 activateItem/deactivateItem and PORTAL_LIT",async()=>{
    const t=await qa1b(E); ok(t.good,`QA-1b bad: r=${JSON.stringify(t.r)} ab=${JSON.stringify(t.w.ab.map(x=>({n:x.block?.name,pos:x.block?.position,d:x.dir,c:x.cursor})))} writes=${t.w.writes.length} acts=${t.w.activates}`);
    eq([t.w.ab.length,t.w.ab[0].block.name,t.w.ab[0].block.position.x,t.w.ab[0].block.position.y,t.w.ab[0].block.position.z,t.w.ab[0].dir.x,t.w.ab[0].dir.y,t.w.ab[0].dir.z,t.w.ab[0].cursor.x,t.w.ab[0].cursor.y,t.w.ab[0].cursor.z],[1,"obsidian",1,60,0,0,1,0,0.5,1,0.5],"activateBlock args");
    eq([t.w.activates.length,t.w.deactivates.length,t.w.writes.length,t.w.swings.length,t.w.gotos.length,t.portalCount,t.r.done,t.r.lit,t.r.message],[0,0,0,0,0,6,true,true,"PORTAL_LIT via speedrun-cast"],"fallback invariants");
  });
  await check("(c) solid block on eye->aim line or eye distance >4.0: ray-blocked with strictly 0 block_place/activateBlock/activateItem packets",async()=>{
    const obs=await qa1cCase(E,{extra:[[1,61,0,STONE]],start:[1.5,60,1.5]}); ok(obs.good,`QA-1c obstruction bad: r=${JSON.stringify(obs.r)} writes=${obs.w.writes.length} ab=${obs.w.ab.length} acts=${obs.w.activates}`);
    ok(obs.blocks.get("1,61,0")?.name==="stone","obstruction block on line"); eq([obs.r.ok,obs.r.reason,obs.w.writes.length,obs.w.ab.length,obs.w.activates.length,obs.w.deactivates.length,obs.w.swings.length,obs.w.sleeps.length],[false,"ray-blocked",0,0,0,0,0,0],"obstruction refusal");
    const far=await qa1cCase(E,{extra:[],start:[1.5,60,5.5]}); ok(far.good,`QA-1c reach bad: r=${JSON.stringify(far.r)} writes=${far.w.writes.length}`); const eye=v(1.5,60+1.62,5.5),face=v(1.5,61,0.5); ok(eye.distanceTo(face)>4.0,`distance ${eye.distanceTo(face)} > 4.0`); eq([far.r.ok,far.r.reason,far.w.writes.length,far.w.ab.length,far.w.activates.length,far.w.deactivates.length,far.w.swings.length,far.w.sleeps.length],[false,"ray-blocked",0,0,0,0,0,0],"reach refusal");
  });
  await check("(d) bucket branches untouched: lava_bucket and water_bucket still use activateItem/deactivateItem (1===1), 0 block_place, 0 activateBlock",async()=>{
    for(const item of ["lava_bucket","water_bucket"]){const t=await qa1dBucket(E,item); ok(t.good,`QA-1d ${item} bad: r=${JSON.stringify(t.r)} writes=${JSON.stringify(t.w.writes.map(w=>w[0]))} acts=${t.w.activates} deacts=${t.w.deactivates}`); eq([t.bp.length,t.w.writes.length,t.w.ab.length,t.w.activates.length,t.w.deactivates.length,t.w.swings.length,t.w.sleeps.length,t.w.sleeps[0],t.w.bal(),t.r.ok],[0,0,0,1,1,0,1,120,true,true],`${item} invariants`);}
  });
  await check("(e) legacy activateItem/deactivateItem fallback only when both _client.write and activateBlock are absent (1===1 balance)",async()=>{
    const t=await qa1eLegacy(E); ok(t.good,`QA-1e bad: r=${JSON.stringify(t.r)} acts=${t.w.activates} deacts=${t.w.deactivates}`); eq([t.w.activates.length,t.w.deactivates.length,t.w.bal(),t.w.writes.length,t.w.ab.length,t.w.swings.length,t.w.sleeps[0],t.r.ok],[1,1,true,0,0,0,120,true],"legacy fallback");
  });
});

suite("[QA-2] lightStageStep candidate rotation, same-tick 2nd candidate, and 16x50ms poll with early exit",async(check)=>{
  await check("(a) rotation by sc.lightTries: tick1 rejects base0 -> 16 polls, acted:false + lightTries=1; tick2 starts at base1, portal appears on 12th poll -> early exit PORTAL_LIT, 0 use_item/site ban",async()=>{
    const t=await qa2a(E); ok(t.good,`QA-2a bad: r1=${JSON.stringify(t.r1)} r2=${JSON.stringify(t.r2)} t1Polls=${t.t1Polls} t2Polls=${t.t2Polls} base0=${t.base0Tries} base1=${t.base1Clicks} bp=${t.bp.map(b=>b[1].location.x)} sc=${JSON.stringify({lt:t.sc.lightTries,bans:t.sc.standBans,stalls:t.sc.stalls})}`);
    eq([t.r1.ok,t.r1.acted,t.r1.done,t.r1.reason,t.r1.message,t.lt1,t.t1Polls,t.t1Writes,t.base0Tries],[true,false,false,"speedrun-light","speedrun-cast: ignition did not verify yet",1,16,1,1],"tick1");
    eq([t.r2.ok,t.r2.acted,t.r2.done,t.r2.lit,t.r2.reason,t.r2.message,t.t2Polls,t.base1Clicks,t.bp.length,t.bp[0][1].location.x,t.bp[1][1].location.x,t.w.activates.length,t.w.deactivates.length,t.portalCount,t.sc.lightTries],[true,true,true,true,"speedrun-light","PORTAL_LIT via speedrun-cast",12,1,2,1,2,0,0,6,1],"tick2 early exit on 12th poll");
    ok(t.t2Polls>8&&t.t2Polls<=16,`tick2 polls ${t.t2Polls} in (8,16]`); eq([Object.keys(t.sc.standBans).length,t.sc.stalls,t.w.gotos.length,t.w.bal(),t.w.wet,t.w.sneakTrue,t.w.iron(),t.w.listeners(),t.budget.count<=2],[0,0,0,true,[],[],[0,0],0,true],"QA-2a invariants");
  });
  await check("(b) unreachable stands for 1st candidate (!used.ok && !nostall): same tick switches to 2nd candidate base1 and lights PORTAL_LIT, not no dry lighting stance",async()=>{
    const t=await qa2b(E); ok(t.good,`QA-2b bad: r=${JSON.stringify(t.r)} gotos=${t.w.gotos} bans=${Object.keys(t.sc.standBans)} bp=${t.bp.length} lt=${t.sc.lightTries}`);
    eq([t.r.done,t.r.lit,t.r.message,t.r.reason,t.w.gotos,t.budget.count,t.bp.length,t.bp[0][1].location.x,t.bp[0][1].direction,t.portalCount,t.sc.lightTries,t.sc.stalls,t.sc.site===SITE,Boolean(t.state._speedrunBannedSites)],[true,true,"PORTAL_LIT via speedrun-cast","speedrun-light",["2,60,-1"],1,1,2,1,6,0,0,true,false],"QA-2b same-tick switch");
    ok(!String(t.r.message).includes("no dry lighting stance"),"must not fail with no dry lighting stance");
  });
});

suite("[QA-3] prelit portal early PORTAL_LIT, used.nostall without lightTries++, and 9-point margin stand selection",async(check)=>{
  await check("(a) already lit P.interior: lightStageStep returns PORTAL_LIT immediately with 0 clicks/block_place/activateBlock/activateItem/goto, lightTries unchanged",async()=>{
    const t=await qa3a(E); ok(t.good,`QA-3a bad: r=${JSON.stringify(t.r)} writes=${t.w.writes.length} acts=${t.w.activates} gotos=${t.w.gotos.length} sleeps=${t.w.sleeps.length} lt=${t.sc.lightTries}`);
    eq([t.r.ok,t.r.acted,t.r.done,t.r.lit,t.r.fallback,t.r.message,t.r.reason,t.r.portal.x,t.r.portal.y,t.r.portal.z,t.sc.lightTries,t.w.writes.length,t.w.ab.length,t.w.activates.length,t.w.deactivates.length,t.w.gotos.length,t.w.sleeps.length,t.w.bal()],[true,true,true,true,false,"PORTAL_LIT via speedrun-cast","speedrun-light",1,61,0,5,0,0,0,0,0,0,true],"QA-3a invariants");
  });
  await check("(b) useAt nostall via speedrun-lava and via gotoBudget 2/2 -> immediate nostall return without lightTries++/stalls++/site reset",async()=>{
    const lava=await qa3bLava(E); ok(lava.good,`QA-3b lava bad: r=${JSON.stringify(lava.r)} gotos=${lava.w.gotos} budget=${JSON.stringify(lava.budget)} lt=${lava.sc.lightTries}`); eq([lava.r.nostall,lava.r.reason,lava.r.ok,lava.r.acted,lava.w.gotos,lava.budget.count,lava.w.writes.length,lava.w.activates.length,lava.sc.lightTries,lava.sc.stalls,lava.sc.site===SITE,Boolean(lava.state._speedrunBannedSites)],[true,"speedrun-lava",true,false,["11,60,1"],1,0,0,0,0,true,false],"lava nostall");
    const bud=await qa3bBudget(E); ok(bud.good,`QA-3b budget bad: r=${JSON.stringify(bud.r)} budget=${JSON.stringify(bud.budget)} lt=${bud.sc.lightTries}`); eq([bud.r.nostall,bud.r.reason,bud.r.message,bud.r.ok,bud.r.done,bud.w.gotos.length,bud.budget.count,bud.w.writes.length,bud.w.activates.length,bud.sc.lightTries,bud.sc.stalls,bud.sc.site===SITE,Boolean(bud.state._speedrunBannedSites)],[true,"speedrun-budget","speedrun goto budget spent",true,false,0,2,0,0,0,0,true,false],"budget nostall");
  });
  await check("(c) 9-point margin: S_edge (margin 0, hops 1) vs S_clean (margin 1, hops 4) -> picks S_clean via goto, ray from arrived real position clean -> PORTAL_LIT",async()=>{
    const t=await qa3c(E); ok(t.good,`QA-3c bad: margins=${JSON.stringify(t.mm)} gotos=${t.w.gotos} r=${JSON.stringify(t.r)} bp=${t.bp.length}`); eq([t.mm["3,60,1"],t.mm["2,60,2"],t.w.gotos,t.budget.count,t.bp.length,t.portalCount,t.r.done,t.r.lit,t.r.message],[0,1,["2,60,2"],1,1,6,true,true,"PORTAL_LIT via speedrun-cast"],"margin selection");
  });
});

suite("[QA-4] in-memory negative control (baseline PASS -> mutant FAIL) on all 3 key branches",async(check)=>{
  await check("(a) disable block_place/activateBlock branch for flint/fire in clickUseItem -> QA-1a Paper case fails (0 block_place, use_item path non-lighting, no PORTAL_LIT)",async()=>{
    const base=await qa1a(E); ok(base.good,`baseline QA-1a must pass: ${JSON.stringify(base.cases[0].bp.length)}`); eq([base.cases[0].bp.length,base.cases[0].w.activates.length,base.cases[0].r.done],[1,0,true],"baseline evidence");
    const M=await loadMod("neg-place",(s)=>EXPOSE(rep(s,'if ((held === "flint_and_steel" || held === "fire_charge") && ref && target && pt) {','if (false && ref && target && pt) {'))), m=await qa1a(M), c=m.cases[0];
    ok(!m.good,`QA-1a mutant must fail: good=${m.good}`); eq([c.bp.length,c.portalCount,c.r.done,Boolean(c.r.lit),c.w.activates.length,c.w.deactivates.length,c.w.bal()],[0,0,false,false,1,1,true],"mutant uses legacy activateItem without block_place");
  });
  await check("(b) disable start rotation (sc.lightTries % cands.length) -> QA-2a tick2 hits rejected base0 again, never reaches base1",async()=>{
    const base=await qa2a(E); ok(base.good,`baseline QA-2a must pass: ${JSON.stringify({r2:base.r2.done,base1:base.base1Clicks})}`);
    const M=await loadMod("neg-rot",(s)=>EXPOSE(rep(s,"const start = (Number(sc.lightTries) || 0) % cands.length;","const start = 0;"))), m=await qa2a(M);
    ok(!m.good,`QA-2a rotation mutant must fail: good=${m.good} r2=${JSON.stringify(m.r2)}`); eq([base.base0Tries,base.base1Clicks,base.r2.done,m.base0Tries,m.base1Clicks,m.r2.done],[1,1,true,2,0,false],"mutant stuck on base0");
  });
  await check("(c) shrink verify poll 16->8 -> QA-2a fails on tick2 at 12th poll (portal appears after 12x50ms, mutant stops at 8)",async()=>{
    const base=await qa2a(E); ok(base.good,`baseline QA-2a must pass: ${JSON.stringify({t2:base.t2Polls,r2:base.r2.done})}`); eq([base.t2Polls,base.r2.done],[12,true],"baseline 12th-poll early exit");
    const M=await loadMod("neg-poll",(s)=>EXPOSE(rep(s,"for (let t = 0; t < 16; t += 1)","for (let t = 0; t < 8; t += 1)"))), m=await qa2a(M);
    ok(!m.good,`QA-2a poll mutant must fail: good=${m.good} done=${m.r2.done} t2Polls=${m.t2Polls}`); eq([m.t2Polls,m.r2.done,m.r2.lit],[8,false,undefined],"mutant truncates at 8 polls, misses 12th-tick portal");
  });
});

const M2B63_ANCHORS=[
  'if ((held === "flint_and_steel" || held === "fire_charge") && ref && target && pt) {',
  'const rp = bot.entity.position, realEye = new Vec3(rp.x, rp.y + EYE_STAND, rp.z);',
  'if (!(rayHitsRefFace(bot, realEye, ref, target, pt, SPEEDRUN_REACH))) return { ok: false, reason: "ray-blocked", message: "speedrun-cast: ray blocked" };',
  'if (typeof bot._client?.write === "function" || typeof bot.activateBlock === "function") {',
  'direction = dy < 0 ? 0 : dy > 0 ? 1 : dz < 0 ? 2 : dz > 0 ? 3 : dx < 0 ? 4 : 5',
  'cl = (v) => Math.max(0, Math.min(1, v))',
  'cursor = new Vec3(cl(pt.x - ref.x), cl(pt.y - ref.y), cl(pt.z - ref.z));',
  'bot._client.write("block_place", { location: new Vec3(ref.x, ref.y, ref.z), direction, hand: 0, cursorX: cursor.x, cursorY: cursor.y, cursorZ: cursor.z, insideBlock: false, sequence: 0, worldBorderHit: false }); bot.swingArm?.("right");',
  'else await bot.activateBlock(blockAt(bot, ref.x, ref.y, ref.z) || { position: new Vec3(ref.x, ref.y, ref.z) }, new Vec3(dx, dy, dz), cursor);',
  'if (isLavaHazardNow(bot)) return lavaAbort(); await pause(ctx, 120); if (isLavaHazardNow(bot)) return lavaAbort(); return { ok: true };',
  'const interior = P.interior.map((uv) => siteCell(site, uv)), litAt = () => { for (const p of interior) if (bname(blockAt(bot, p.x, p.y, p.z)) === "nether_portal") return p; return null; };',
  'const done = (p) => { say?.("PORTAL_LIT via speedrun-cast"); return { ok: true, acted: true, done: true, lit: true, fallback: false, portal: { x: p.x, y: p.y, z: p.z }, message: "PORTAL_LIT via speedrun-cast", reason: "speedrun-light" }; };',
  'const pre = litAt(); if (pre) return done(pre);',
  'const cands = P.frame.filter(([u, v, w]) => v === 0 && w === 0).map(([u, , w]) => { const base = siteCell(site, [u, 0, w]), target = siteCell(site, [u, 1, w]), face = new Vec3(base.x + 0.5, base.y + 1, base.z + 0.5); face.rayRef = base; face.rayTarget = target; face.rayItem = lighter; return { base, face }; });',
  'const start = (Number(sc.lightTries) || 0) % cands.length; let hadStands = false;',
  'for (let i = 0; i < cands.length; i += 1) {',
  'const { base, face } = cands[(start + i) % cands.length], stands = standCells(bot, bfs, sc, interior, face, { rayIgnore: keyOf(base.x, base.y, base.z), faceNormal: new Vec3(0, 1, 0) }); if (!stands.length) continue;',
  'hadStands = true;',
  'const used = await useAt(bot, sc, stands, lighter, face, ctx, runAction, bfs);',
  'if (used.nostall) return used.reason === "speedrun-lava" ? lavaAbort() : budgetStop(used);',
  'if (!used.ok) continue;',
  'for (let t = 0; t < 16; t += 1) { const p = litAt(); if (p) return done(p); await pause(ctx, 50); }',
  'const p = litAt(); if (p) return done(p);',
  'sc.lightTries = (Number(sc.lightTries) || 0) + 1; return { ok: true, acted: false, done: false, fallback: false, reason: "speedrun-light", message: "speedrun-cast: ignition did not verify yet" };',
  'sc.lightTries = (Number(sc.lightTries) || 0) + 1; return hadStands ? { ok: true, acted: false, done: false, fallback: false, reason: "speedrun-light", message: "speedrun-cast: ignition did not verify yet" } : { acted: false, message: "speedrun-cast: no dry lighting stance", reason: "speedrun-light" };'
];

suite("[QA-5] immutable git audit 95fca6b..358d439, anchors, invariants and hygiene",async(check)=>{
  const repo=new URL("../../",import.meta.url), git=(...args)=>execFileSync("git",args,{cwd:repo,encoding:"utf8"}), base="95fca6b", author="358d439";
  const cast="agent/src/stages/overworld/speedrun-cast.js", econ="agent/src/stages/nether/economy-turbo.js";
  await check("(a) pinned 1 file +28/-8 (net +20<=35, 801<=816), Vec3-only, 18 exports, MOLD/functions/m2b45..62 anchors + m2b63, 0 diff untouched/frozen/tests, no seed/4.2/sneak",async()=>{
    eq(git("branch","--show-current").trim(),"work/legit-dragon");
    eq(git("diff","--numstat",base,author,"--","agent/src/").trim().split("\n").map(l=>l.split("\t")),[["28","8",cast]],"only speedrun-cast +28/-8");
    ok(28-8===20&&20<=35,"net +20 <= +35");
    const src=git("show",`${author}:${cast}`), bsrc=git("show",`${base}:${cast}`), n=lines(src);
    eq([n,n<=816],[801,true],"wc 801 <= 816");
    eq(src.split("\n").filter(l=>/^\s*import\b/.test(l)),['import { Vec3 } from "vec3";'],"Vec3-only import");
    const names=["SPEEDRUN_REACH","SPEEDRUN_MOLD_PLAN","isWaterSource","EYE_STAND","EYE_SNEAK","effectiveEyeHeight","lookAim","speedrunFootSafe","speedrunBfsReachable","rayHitsTopFace","pickVisibleWaterAim","pickVisibleWaterAims","withSafeSpeedrunMovements","planSpeedrunSite","waitCoolSpread","waitWaterDrain","coolStarterPadStep","executeSpeedrunCastStep"];
    eq(Object.keys(S).sort(),names.slice().sort(),"18 exports"); ok(names.length===18,"18 exports count");
    const planLit=(s)=>{const i=s.indexOf("const P = {"),j=s.indexOf("\n};",i);return s.slice(i,j+3);}; eq(planLit(src),planLit(bsrc),"MOLD plan changed");
    eq([S.SPEEDRUN_MOLD_PLAN.frame.length,S.SPEEDRUN_MOLD_PLAN.interior.length,S.SPEEDRUN_MOLD_PLAN.mold.length,S.SPEEDRUN_MOLD_PLAN.lip.length,S.SPEEDRUN_MOLD_PLAN.phases.map((p)=>p.water)],[10,6,17,2,[[1,4,-1],[2,4,-1]]],"MOLD shape");
    ok(Object.isFrozen(S.SPEEDRUN_MOLD_PLAN)&&Object.isFrozen(S.SPEEDRUN_MOLD_PLAN.frame),"MOLD_PLAN frozen");
    const slice=(s,a,b)=>{const i=s.indexOf(a),j=s.indexOf(b,i);return i>=0&&j>i?s.slice(i,j):"";};
    for(const [a,b,nm] of [["async function scoopLavaStep(","function phase0SealCell(","scoopLavaStep"],["async function reachStand(","async function useAt(","reachStand"],["async function placePhaseWater(","async function scoopTry(","placePhaseWater"],["async function cleanStageStep(","async function lightStageStep(","cleanStageStep"]])eq(slice(src,a,b),slice(bsrc,a,b),`${nm} changed`);
    const qstrs=(l)=>{const out=[];for(const m of l.matchAll(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g)){const s=m[0];out.push(s[0]==='"'?JSON.parse(s):s.slice(1,-1).replace(/\\(['\\])/g,"$1"));}return out;};
    const p62=readFileSync(new URL("./m2b62-qa-adversarial.test.js",import.meta.url),"utf8").split("\n"), p61=readFileSync(new URL("./m2b61-qa-adversarial.test.js",import.meta.url),"utf8").split("\n"), anchors=[];
    for(const l of p62)if(/^const (BASE_ANCHORS|NEW_ANCHORS) = \[/.test(l))anchors.push(...qstrs(l));
    for(const l of p61)if(/^\s*const anchor = \[/.test(l)||(/^\s*for \(const (msg|tok) of \[/.test(l)&&/(src\.includes|added\.join)/.test(l)))anchors.push(...qstrs(l));
    anchors.push(...M2B63_ANCHORS);
    ok(anchors.length>=180,`anchors ${anchors.length}`);
    for(const tok of anchors)ok(src.includes(tok),`anchor missing: ${tok.slice(0,90)}`);
    const dU0=git("diff","-U0",base,author,"--",cast).split("\n"), added=dU0.filter((l)=>/^\+(?!\+)/.test(l)).map((l)=>l.slice(1)), removed=dU0.filter((l)=>/^-(?!-)/.test(l)).map((l)=>l.slice(1));
    eq([added.length,removed.length],[28,8],"hunk +28/-8 audited");
    for(const tok of ["if ((held === \"flint_and_steel\" || held === \"fire_charge\") && ref && target && pt) {","const rp = bot.entity.position, realEye = new Vec3(rp.x, rp.y + EYE_STAND, rp.z);","if (!(rayHitsRefFace(bot, realEye, ref, target, pt, SPEEDRUN_REACH))) return { ok: false, reason: \"ray-blocked\", message: \"speedrun-cast: ray blocked\" };","if (typeof bot._client?.write === \"function\" || typeof bot.activateBlock === \"function\") {","direction = dy < 0 ? 0 : dy > 0 ? 1 : dz < 0 ? 2 : dz > 0 ? 3 : dx < 0 ? 4 : 5","cl = (v) => Math.max(0, Math.min(1, v))","cursor = new Vec3(cl(pt.x - ref.x), cl(pt.y - ref.y), cl(pt.z - ref.z));","bot._client.write(\"block_place\", { location: new Vec3(ref.x, ref.y, ref.z), direction, hand: 0, cursorX: cursor.x, cursorY: cursor.y, cursorZ: cursor.z, insideBlock: false, sequence: 0, worldBorderHit: false }); bot.swingArm?.(\"right\");","else await bot.activateBlock(blockAt(bot, ref.x, ref.y, ref.z) || { position: new Vec3(ref.x, ref.y, ref.z) }, new Vec3(dx, dy, dz), cursor);","if (isLavaHazardNow(bot)) return lavaAbort(); await pause(ctx, 120); if (isLavaHazardNow(bot)) return lavaAbort(); return { ok: true };","const pre = litAt(); if (pre) return done(pre);","const cands = P.frame.filter(([u, v, w]) => v === 0 && w === 0)","face.rayRef = base; face.rayTarget = target; face.rayItem = lighter;","const start = (Number(sc.lightTries) || 0) % cands.length; let hadStands = false;","for (let i = 0; i < cands.length; i += 1) {","hadStands = true;","if (used.nostall) return used.reason === \"speedrun-lava\" ? lavaAbort() : budgetStop(used);","if (!used.ok) continue;","for (let t = 0; t < 16; t += 1) { const p = litAt(); if (p) return done(p); await pause(ctx, 50); }","const p = litAt(); if (p) return done(p);","sc.lightTries = (Number(sc.lightTries) || 0) + 1; return { ok: true, acted: false, done: false, fallback: false, reason: \"speedrun-light\", message: \"speedrun-cast: ignition did not verify yet\" };","sc.lightTries = (Number(sc.lightTries) || 0) + 1; return hadStands ? { ok: true, acted: false, done: false, fallback: false, reason: \"speedrun-light\", message: \"speedrun-cast: ignition did not verify yet\" } : { acted: false, message: \"speedrun-cast: no dry lighting stance\", reason: \"speedrun-light\" };"])ok(added.join("\n").includes(tok),`added missing ${tok.slice(0,90)}`);
    for(const tok of ["const interior = P.interior.map((uv) => siteCell(site, uv));","for (const p of interior) if (bname(blockAt(bot, p.x, p.y, p.z)) === \"nether_portal\") return { ok: true, done: true, lit: true","const base = siteCell(site, [1, 0, 0]), face = new Vec3(base.x + 0.5, base.y + 1, base.z + 0.5), stands = standCells","const used = await useAt(bot, sc, stands, lighter, face, ctx, runAction, bfs);","if (used.nostall) return { acted: false, nostall: true, reason: used.reason, message: used.message };","if (!used.ok) return { acted: false, message: `speedrun-cast: ${used.message}`, reason: \"speedrun-light\" };","for (let i = 0; i < 8; i += 1) {","sc.lightTries = (Number(sc.lightTries) || 0) + 1; return { acted: false, message: \"speedrun-cast: ignition did not verify yet\", reason: \"speedrun-light\" };"])ok(removed.join("\n").includes(tok),`removed missing ${tok.slice(0,90)}`);
    for(const bad of ["4.2","sneak = true","waitForTicks","108,62,187","108,61,189","107,61,189","108,62,189","107,62,189","108,62,188","107,62,188","109,61,189","13,23","14,23"])ok(!added.join("\n").includes(bad),`forbidden ${bad}`);
    assert.doesNotMatch(added.join("\n"),/\b(?:[1-9]\d+|\d{2,})\s*,\s*\d+\s*,\s*\d+\b/);
    for(const f of ["agent/src/stages/overworld/portal.js","agent/src/clear-run.js","agent/src/stages/nether/equipment.js","agent/src/stages/nether/expedition.js","agent/src/stages/overworld/lava-mold.js","agent/src/stages/overworld/shoreline.js","agent/src/combat-reflex.js",econ,"agent/src/planner/goal-planner.js","agent/src/stepctl.js","agent/src/fire-utils.js","agent/test/"])eq(git("diff",base,author,"--",f),"",`untouched ${f}`);
    eq([lines(git("show",`${base}:${econ}`)),lines(git("show",`${author}:${econ}`))],[350,350],"economy 350/350");
    const frozen=["progression","selftest","actions","insurance","runharness"].map((nm)=>`agent/src/${nm}.js`);
    for(const from of ["875ed33",base])eq(git("diff",from,author,"--",...frozen),"",`frozen ${from}`);
  });
  await check("(b) ledger invariants (budget<=2, 0 wet, iron [0,0], 0 sneak, act balance, 0 listeners), 0 warnings, <=520 lines, clean EOF, pinned range only",async()=>{
    ok(ledger.length>=10,`ledger ${ledger.length}`);
    for(const e of ledger)eq([e.max<=2,e.count<=2,e.gotosMax<=2,e.wet,e.iron,e.sneak,e.bal,e.listen],[true,true,true,0,[0,0],0,true,0],`${e.label} max=${e.max} count=${e.count} gotos=${e.gotosMax} wet=${e.wet} iron=${e.iron} sneak=${e.sneak} bal=${e.bal} listen=${e.listen}`);
    await settle(); eq(warnings,[]);
    const self=readFileSync(new URL(import.meta.url),"utf8"), n=lines(self);
    assert.ok(n<=520,`wc ${n} <= 520`); assert.ok(self.endsWith("\n")&&!self.endsWith("\n\n"),"clean EOF");
    assert.doesNotMatch(self,/[ \t]+\n/); assert.doesNotMatch(self,/\bsetTimeout\s*\(/);
    assert.doesNotMatch(self,/git\([^)]*"HEAD"/); assert.doesNotMatch(self,/git\("diff",\s*"358d439"\s*[,)]/);
    for(const m of self.matchAll(/git\("diff"[^)]*\)/g))ok(m[0].includes("base")||m[0].includes("from")||m[0].includes("author"),`unpinned diff: ${m[0]}`);
  });
});
