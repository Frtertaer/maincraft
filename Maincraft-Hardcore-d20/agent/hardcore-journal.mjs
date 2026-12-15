#!/usr/bin/env node
/**
 * Local, append-only observation log. A second filesystem is optional, never
 * discovered automatically. The CLI only reads the two small audit files.
 * A SHA chain checks consistency; it is not a signature or proof against edits.
 */
import fs from "node:fs";
import {stallFields,fatalFields} from "./src/hardcore-stall.js";
import path from "node:path";
import {createHash, randomBytes} from "node:crypto";
import {fileURLToPath} from "node:url";
import {isDeepStrictEqual} from "node:util";

const hex=s=>createHash("sha256").update(s).digest("hex");
const zero="0".repeat(64);
const phases="wood stone iron diamond portal blaze nether pearls eyes stronghold dragon clear".split(" ");
const milestones=("WOOD_GATHER WOOD_TOOLS STONE_GATHER STONE_TOOLS IRON_ORE IRON_SMELT IRON_GEAR "+
  "DIAMOND_ORE DIAMOND_GEAR WATER_BUCKET OBSIDIAN PORTAL NETHER FORTRESS BLAZE_ROD PEARL EYES_CRAFT RETURN_OVERWORLD END_ENTER").split(" ");
const startPattern=/^HARDCORE_START (\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z-\d+) port=\d+ maxMs=(\d+)$/;
const evidenceKeys=["wentToEnd","killAdvancement","credits"];
const reasons=("bot.closed paper.closed bot.error paper.error paper.ready.timeout bot.deadline stop.request "+
  "signal=SIGINT signal=SIGTERM signal=SIGHUP signal=SIGBREAK journal.error harness.error heartbeat.error "+
  "start.log.error log.or.start.error exit.log.error").split(" ");
const reports=["unknown","credits","death","timeout","interrupted","error","invalid"];
const portalMetalKinds=["ignite_metal","vessel_metal","mixed"];
const projectileSeals=new WeakMap();
const projectileFields=v=>["arrow","trident","fireball"].includes(v?.projectile) &&
  ["recovery","emergency","unknown"].includes(v?.prior_guard) ? {projectile:v.projectile,prior_guard:v.prior_guard}:undefined;
const portalSeals=new WeakMap(); // Created only after stdout and on-disk RESULT agree.
function portalResult(r) {
  const tag=r?.portal_metal, p=r?.proof;
  if (r?.finalPhase!=="portal" || !evidenceKeys.every(k=>p?.[k]===false) ||
      !portalMetalKinds.includes(tag)) return;
  if (Array.isArray(r.milestones) && r.milestones.some(m=>m?.milestone==="DIAMOND_GEAR"))
    return tag;
}
const safe=(v,allowed,fallback=null)=>allowed.includes(v)?v:fallback;
const num=(v,max=Number.MAX_SAFE_INTEGER)=>Number.isSafeInteger(v)&&v>=0&&v<=max?v:null;
const hp=v=>Number.isFinite(v)&&v>=0&&v<=20?v:null;
const sha=v=>typeof v==="string"&&/^[a-f0-9]{64}$/.test(v)?v:null;
const fit=v=>({hp:hp(v?.hp),food:num(v?.food,20)});
function parse(s) { try{return JSON.parse(s);}catch{return null;} }

// A diagnostic refines a matched client failure only; it is never evidence
// of a win, death, budget timeout or a successful spawn. No message matching.
const faults=["refused","reset","transport_timeout","kicked","ended","spawn_timeout",
  "client_exception","run_exception","chunk_wait","setup_exception","unknown"];
const ages=["under_10s","10_29s","30_59s","60s_plus"];
function failureFields(d) {
  if (!d||!faults.includes(d.cause)||!ages.includes(d.age)||
      typeof d.login!=="boolean"||typeof d.spawn!=="boolean") return;
  if (d.cause==="spawn_timeout" && (d.spawn||d.age!=="60s_plus")) return;
  return {cause:d.cause,login:d.login,spawn:d.spawn,age:d.age};
}

function projectFailure(r,state) {
  const d=r?.clientStart, ms=r?.elapsedMs;
  if (!d||num(ms)===null||typeof d.login!=="boolean"||typeof d.spawn!=="boolean") return;
  const {login,spawn,code}=d;
  const age=ms<10000?"under_10s":ms<30000?"10_29s":ms<60000?"30_59s":"60s_plus";
  let cause="unknown";
  switch (r.reason) {
    case "error": case "run error":
      if (code==="ECONNREFUSED") cause="refused";
      else if (code==="ECONNRESET") cause="reset";
      else if (code==="ETIMEDOUT") cause="transport_timeout";
      else if (r.reason==="run error"&&login&&spawn&&state.cleanLogin===true&&state.emptySpawn==null&&d.stage==="chunks")
        cause="chunk_wait"; // Rejected waiter, not necessarily a timeout.
      else if (r.reason==="run error"&&login&&spawn&&state.cleanLogin===true&&state.emptySpawn==null&&d.stage==="setup")
        cause="setup_exception";
      else cause=r.reason==="error"?"client_exception":"run_exception";
      break;
    case "kicked": cause="kicked"; break;
    case "disconnected": cause="ended"; break;
    case "spawn timeout":
      if (ms>=60000&&!spawn&&state.cleanLogin==null&&state.emptySpawn==null)
        cause="spawn_timeout";
      break;
    default: return;
  }
  if ((state.cleanLogin!=null||state.emptySpawn!=null)&&(!login||!spawn)) return;
  return {cause,login,spawn,age};
}

// Allowlist both on write and replay. No coordinates, raw lines, paths, names,
// inventory, world data, network addresses, seed, arbitrary messages or stacks.
function fields(type,v={}) {
  switch(type) {
    case "open": return {format:1,attempt:typeof v.attempt==="string"&&/^[a-f0-9]{32}$/.test(v.attempt)?v.attempt:null,
      budgetMs:num(v.budgetMs),source:sha(v.source),runner:sha(v.runner),journal:sha(v.journal),mirror:v.mirror===true,
      ...(v.portalMetalOptIn===true?{portalMetalOptIn:true}:{}),
      ...(v.projectileOptIn===true?{projectileOptIn:true}:{})};
    case "process": return {role:safe(v.role,["bot","paper"])};
    case "pulse": return {stage:safe(v.stage,["boot","trial"]),elapsedMs:num(v.elapsedMs),botAlive:v.botAlive===true,paperAlive:v.paperAlive===true};
    case "login": return {clean:v.clean===true};
    case "spawn": return {...fit(v),empty:v.empty===true};
    case "step": return {step:num(v.step),phase:safe(v.phase,phases),ok:v.ok===true,...fit(v)};
    case "milestone": return {name:safe(v.name,milestones),...fit(v)};
    case "client_result": {
      const row={reason:safe(v.reason,reports,"unknown"),clear:v.clear===true,
        deaths:num(v.deaths),commandsBlocked:num(v.commandsBlocked)};
      const failure=v.reason==="error"&&failureFields(v.failure);
      if(failure) row.failure=failure; // No new key on existing journals.
      const fatal=row.reason==="death" && v.clear===false && row.deaths===1 &&
        row.commandsBlocked===0 && fatalFields(v.fatal);
      if(fatal) row.fatal=fatal;
      const stall=v.reason==="timeout" && row.clear===false && row.deaths===0 &&
        row.commandsBlocked===0 && stallFields(v.stall);
      if(stall) row.stall=stall;
      return row;
    }
    case "proof": return {event:safe(v.event,evidenceKeys)};
    case "invalid": return {death:v.death===true};
    case "exit": return {role:safe(v.role,["bot","paper"]),code:num(v.code,255)};
    case "capture_error": return {reason:safe(v.reason,["oversize","encoding","unterminated"])};
    case "storage_error": return {target:safe(v.target,["local","mirror"])};
    case "close": {
      const row={code:num(v.code,255),reason:safe(v.reason,reasons,"harness.error"),
        result:safe(v.result,reports,"unknown"),matched:v.matched===true};
      const fatal=row.code===2 && row.reason==="bot.closed" && row.result==="death" &&
        row.matched && fatalFields(v.fatal);
      if(fatal) row.fatal=fatal;
      if(fatal && fatal.cause==="projectile" && fatal.last==="guard" && fatal.pending==="move") {
        const meta=projectileFields(v.projectile_meta);
        if(meta) row.projectile_meta=meta;
      }
      const timeout=row.code===2 && row.reason==="bot.closed" && row.result==="timeout" && row.matched;
      const stall=timeout && stallFields(v.stall);
      if(stall) row.stall=stall;
      if(timeout && portalMetalKinds.includes(v.portal_metal)) row.portal_metal=v.portal_metal;
      return row;
    }
    default: throw Error("Unknown observation type");
  }
}

function reduce(s,r) {
  const {type,data:v,at}=r;
  s.seq=r.seq;s.head=r.hash;s.updatedAt=at;
  if(type==="open") {Object.assign(s,v);s.openedAt=at;}
  if(type==="process") s[v.role+"Started"]=true;
  if(type==="pulse") s.lastHeartbeat={at,...v};
  if(type==="login") s.cleanLogin=v.clean;
  if(type==="spawn") s.emptySpawn=v.empty;
  if(type==="step") s.lastStep={at,step:v.step,phase:v.phase,ok:v.ok};
  if(type==="milestone"&&v.name) s.lastMilestone={at,name:v.name};
  if(v.hp!=null&&v.food!=null) s.lastVitals={at,hp:v.hp,food:v.food};
  if(type==="client_result") s.observedResult={at,...v};
  if(type==="proof") {
    s.proof??=[];
    if(s.proof.length<4) s.proof.push(v.event);
  }
  if(type==="invalid") {s.invalid=true;if(v.death) s.observedDeath=true;}
  if(type==="exit") s[v.role+"Exit"]=v.code;
  if(type==="capture_error") s.captureError=v.reason||"unknown";
  if(type==="storage_error") s.storageError=v.target;
  if(type==="close") s.close=v;
}

export function checkArchive(dir) {
  if(typeof dir!=="string"||!path.isAbsolute(dir)||/^[\\/]{2}/.test(dir)||
     !fs.lstatSync(dir).isDirectory()) throw Error("Use an existing, absolute local --archive-dir or mounted disk");
  fs.accessSync(dir,fs.constants.W_OK|fs.constants.X_OK);
}

function dirSync(dir) {
  // Node does not expose fsync for Windows directories. The two files still use
  // FlushFileBuffers there; host/filesystem durability remains an external fact.
  if(process.platform==="win32") return;
  const fd=fs.openSync(dir,"r");
  try {fs.fsyncSync(fd);} finally {fs.closeSync(fd);}
}

function createSink(dir,tag) {
  fs.mkdirSync(dir,{mode:0o700});
  dirSync(path.dirname(dir));
  const file=path.join(dir,"events.jsonl");
  const fd=fs.openSync(file,"ax",0o600);
  try {dirSync(dir);} catch(err){fs.closeSync(fd);throw err;}
  return {
    tag,fd,active:true,
    write(line,state) {
      fs.writeFileSync(fd,line);fs.fsyncSync(fd);
      // A torn checkpoint never replaces the append log as the authority.
      const tmp=path.join(dir,".latest.tmp");
      fs.writeFileSync(tmp,JSON.stringify(state)+"\n",{flag:"wx",mode:0o600,flush:true});
      fs.renameSync(tmp,path.join(dir,"latest.json"));dirSync(dir);
    }
  };
}

function fatalForRun(value) {
  const d=fatalFields(value);
  if (!d || !Object.hasOwn(d,"projectile")) return d;
  const {projectile,prior_guard,...legacy}=d;
  return legacy;
}

export function openJournal(dir,{budgetMs,source=null,runner=null,journal=null,archiveDir,portalMetal=false,projectileMeta=false}={}) {
  const attempt=randomBytes(16).toString("hex");
  const state={seq:0,head:zero};
  const sinks=[];
  let failed=false,ended=false;
  // Retain the identity only in memory. Persist no raw run ID in the journal.
  let start=null, observedPortalMetal, observedPortalDigest, observedProjectile, portalCursor=0, projectileFatalOrder=0;
  const portalWriter={}; // A general record("close", ...) cannot add the new label.
  const portalOrder=["process:paper","process:bot","login","spawn","client_result","exit:bot","exit:paper"];
  function release() {
    for(const s of sinks) if(s.active){s.active=false;try{fs.closeSync(s.fd);}catch{failed=true;}}
  }
  function record(type,value,permit) {
    if(ended) throw Error("Journal already closed");
    const data=fields(type,value);
    if (Object.hasOwn(data,"fatal")) data.fatal=fatalForRun(data.fatal,projectileMeta);
    if(type==="close" && permit!==portalWriter) {delete data.portal_metal;delete data.projectile_meta;}
    if(projectileMeta===true && type==="invalid")
      projectileFatalOrder=projectileFatalOrder===0 && portalCursor===4 && data.death===true ? 1 : -1;
    if((portalMetal===true || projectileMeta===true) && ["process","login","spawn","client_result","exit"].includes(type)) {
      const key=type==="process"||type==="exit"?type+":"+data.role:type;
      portalCursor=portalOrder[portalCursor]===key?portalCursor+1:-1;
    }
    const row={seq:state.seq+1,at:Date.now(),prev:state.head,type,data};
    row.hash=hex(JSON.stringify(row));
    reduce(state,row);
    const line=JSON.stringify(row)+"\n";
    for (const sink of sinks) if(sink.active) {
      try {sink.write(line,state);}
      catch {
        sink.active=false;failed=true;try{fs.closeSync(sink.fd);}catch{}
      }
    }
    if(failed&&!state.storageError&&sinks.some(s=>s.active))
      record("storage_error",{target:sinks.find(s=>!s.active).tag});
    return !failed;
  }
  try {
    if(archiveDir!=null) checkArchive(archiveDir);
    sinks.push(createSink(path.join(dir,"audit"),"local"));
    if(archiveDir!=null) {
      const trial=path.basename(dir);
      const name=/^world-run-\d+$/.test(trial)?trial:"trial-"+attempt;
      sinks.push(createSink(path.join(archiveDir,name),"mirror"));
    }
    if(!record("open",{attempt,budgetMs,source,runner,journal,mirror:sinks.length===2,portalMetalOptIn:portalMetal===true,projectileOptIn:projectileMeta===true}))
      throw Error("Could not sync initial audit record");
  } catch(err) {release();throw err;}
  return {
    record,
    get failed(){return failed;},
    line(row) {
      const msg=row.match(/^\[\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z\] (.+)$/)?.[1];
      if(!msg) return !failed;
      if(msg.startsWith("HARDCORE_START ")) {
        if(start||state.cleanLogin!=null||!(start=msg.match(startPattern)))
          return record("invalid",{death:false});
        return !failed;
      }
      if(msg.startsWith("LOGIN ")) {
        const [raw,version]=msg.slice(6).split(" version=");
        const p=parse(raw);
        return record("login",{clean:version==="1.21.1 dim=overworld"&&p?.hard===true&&
          p.hardcore===true&&p.survival===true&&p.invalid===null&&p.deaths===0&&p.commandsBlocked===0&&
          evidenceKeys.every(k=>p[k]===false)});
      }
      if(msg.startsWith("SPAWN ")) {
        const p=parse(msg.slice(6));
        return record("spawn",{...fit(p),empty:p?.dim==="overworld"&&isDeepStrictEqual(p?.items,{})});
      }
      const m=msg.match(/^step=(\d+) phase=([a-z]+) ok=(true|false)\b.* hp=(\d+(?:\.\d+)?) food=(\d+)(?: |$)/);
      if(m) return record("step",{step:+m[1],phase:m[2],ok:m[3]==="true",hp:+m[4],food:+m[5]});
      const a=msg.match(/^MILESTONE ([A-Z_]+) (.+)$/);
      if(a) return record("milestone",{name:a[1],...fit(parse(a[2]))});
      if(msg.startsWith("RESULT ")) {
        const r=parse(msg.slice(7));
        // Preserve only a consistent outcome, not the raw report or its ID.
        // A contradictory summary must not be rescued by a later matched seal.
        const p=r?.proof;
        const clean=start&&r?.runId===start[1]&&p?.hard===true&&p.hardcore===true&&
          p.survival===true&&p.commandsBlocked===0&&p.deaths===r.deaths;
        let reason=r?.reason;
        if(reason==="credits"&&!(clean&&r.clear===true&&r.finalPhase==="clear"&&p.invalid===null&&
           p.deaths===0&&evidenceKeys.every(k=>p[k]===true))) reason="unknown";
        if(reason==="death"&&!(clean&&r.clear===false&&p.invalid==="death"&&p.deaths===1&&p.credits===false)) reason="unknown";
        if(reason==="timeout"&&!(clean&&r.clear===false&&p.invalid===null&&p.deaths===0&&
           p.credits===false&&Number.isSafeInteger(r.elapsedMs)&&r.elapsedMs>=+start[2])) reason="unknown";
        if (portalMetal===true)
          observedPortalMetal=!state.observedResult && reason==="timeout" && state.cleanLogin===true &&
            state.emptySpawn===true && !state.invalid && !state.proof?.length ? portalResult(r) : undefined;
        if (observedPortalMetal!==undefined) observedPortalDigest=hex(msg);
        if(projectileMeta===true) {
          const detail=projectileFields(fatalFields(r?.fatal));
          observedProjectile=!state.observedResult && projectileFatalOrder===1 && reason==="death" && detail ? hex(msg):undefined;
        }
        const failure=start&&r?.runId===start[1]&&r.clear===false&&p?.commandsBlocked===0&&
          p.deaths===0&&r.deaths===0&&p.invalid===null&&p.credits===false&&projectFailure(r,state);
        return record("client_result",{reason:failure?"error":reason,failure,stall:r?.stall,
          fatal:state.observedDeath && p?.credits===false && r?.fatal,
          clear:r?.clear,deaths:r?.deaths,commandsBlocked:p?.commandsBlocked});
      }
      if(msg.startsWith("EVIDENCE ")) return record("proof",{event:msg.slice(9)});
      if(msg.startsWith("INVALID ")) return record("invalid",{death:msg==="INVALID death"});
      return !failed;
    },
    close(recorded,verifiedResult) {
      const seal=portalSeals.get(verifiedResult);
      const keep=portalMetal===true && observedPortalMetal!==undefined && seal?.tag===observedPortalMetal &&
        seal.dir===dir && seal.id===start?.[1] && seal.budget===state.budgetMs &&
        seal.budget===Number(start?.[2]) && seal.digest===observedPortalDigest && !failed &&
        isDeepStrictEqual(recorded?.stall,state.observedResult?.stall) &&
        portalCursor===portalOrder.length && state.cleanLogin===true && state.emptySpawn===true &&
        state.source && state.runner && state.journal && !state.invalid && !state.captureError &&
        !state.proof?.length && state.botExit===2 && state.paperExit!=null &&
        recorded?.code===2 && recorded.reason==="bot.closed" && recorded.result==="timeout" &&
        recorded.matched===true && state.observedResult?.reason==="timeout";
      const p=projectileSeals.get(verifiedResult);
      const meta=projectileMeta===true && observedProjectile && p?.digest===observedProjectile &&
        p.dir===dir && p.id===start?.[1] && p.budget===state.budgetMs && p.budget===Number(start?.[2]) &&
        !failed && portalCursor===portalOrder.length && state.cleanLogin===true && state.emptySpawn===true &&
        state.source && state.runner && state.journal && state.observedDeath===true && projectileFatalOrder===1 && !state.captureError &&
        !state.proof?.length && state.botExit===2 && [0,143].includes(state.paperExit) &&
        recorded?.code===2 && recorded.reason==="bot.closed" && recorded.result==="death" && recorded.matched===true &&
        state.observedResult?.reason==="death" && isDeepStrictEqual(recorded.fatal,state.observedResult.fatal) && p.detail;
      try {
        record("close",keep?{...recorded,portal_metal:observedPortalMetal}:meta?{...recorded,projectile_meta:meta}:recorded,keep||meta?portalWriter:undefined);
      } finally {ended=true;release();}
      return !failed;
    },
    release
  };
}

// Read the single report produced by this invocation, not the path printed in a
// console line. Incomplete writes and inconsistencies can never become a clear.
export function matchResult(dir,text,creditsVerified,portalMetal=false,projectileMeta=false) {
  const unknown={result:"unknown",matched:false};
  const lines=text.split("\n");
  if(lines.pop()!=="") return unknown;
  const messages=lines.map(l=>l.match(/^\[\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z\] (.+)$/)?.[1]).filter(Boolean);
  const starts=messages.filter(m=>m.startsWith("HARDCORE_START "));
  const reports=messages.filter(m=>m.startsWith("RESULT "));
  if(starts.length!==1||reports.length!==1||messages.indexOf(starts[0])>=messages.indexOf(reports[0])) return unknown;
  const m=starts[0].match(startPattern);
  const r=parse(reports[0].slice(7));
  if(!m||r?.runId!==m[1]) return unknown;
  const folder=path.join(dir,"logs"),file=path.join(folder,"hardcore-"+m[1]+".json");
  try {
    if(!fs.lstatSync(folder).isDirectory()||!fs.lstatSync(file).isFile()||
      !isDeepStrictEqual(parse(fs.readFileSync(file,"utf8")),r)) return unknown;
  } catch {return unknown;}
  const p=r.proof, matched=result=>({result,matched:true});
  if(creditsVerified&&r.reason==="credits"&&r.clear===true) return matched("credits");
  if(r.clear!==false||!p||r.deaths!==p.deaths||p.commandsBlocked!==0) return matched("invalid");
  const bad=messages.filter(s=>s.startsWith("INVALID "));
  const mode=p.hard===true&&p.hardcore===true&&p.survival===true;
  if(mode&&r.reason==="death"&&p.invalid==="death"&&Number.isInteger(p.deaths)&&p.deaths>0&&
     isDeepStrictEqual(bad,["INVALID death"])) {
    const row=matched("death"), fatal=fatalForRun(r.fatal,projectileMeta);
    if(fatal && p.deaths===1 && p.credits===false) {
      row.fatal=fatal;
      const detail=projectileMeta===true && evidenceKeys.every(k=>p[k]===false) && projectileFields(fatalFields(r.fatal));
      if(detail) projectileSeals.set(row,{dir,id:m[1],budget:+m[2],digest:hex(reports[0]),detail});
    }
    return row;
  }
  if(p.invalid!==null||bad.length||p.deaths!==0||p.credits!==false) return matched("invalid");
  if(mode&&r.reason==="timeout"&&Number.isSafeInteger(r.elapsedMs)&&r.elapsedMs>=+m[2]) {
    const row=matched("timeout"), stall=stallFields(r.stall);
    if(stall) row.stall=stall; // independently sealed after full stdout/JSON equality
    const tag=portalMetal===true ? portalResult(r) : undefined;
    if (tag!==undefined) portalSeals.set(row,{dir,id:m[1],budget:+m[2],tag,digest:hex(reports[0])});
    return row;
  }
  if(r.reason==="interrupted") return matched("interrupted");
  if(["error","run error","disconnected","kicked","spawn timeout"].includes(r.reason)) return matched("error");
  return matched("unknown");
}

function classify(s,intact,ordered) {
  const end=s.close;
  if(!intact||!end) return "unknown";
  if(s.storageError||end.reason==="journal.error") return "infrastructure_error";
  if(end.reason==="stop.request"||end.reason.startsWith("signal=")) return "interrupted";
  if(end.reason!=="bot.closed") return "infrastructure_error";
  if(s.captureError) return "unknown";
  if(!end.matched||s.botExit==null||s.paperExit==null||s.botExit!==end.code) return "unknown";
  if(end.code===2&&["interrupted","error","invalid"].includes(end.result)) return end.result;
  if(!s.cleanLogin||!s.emptySpawn||!ordered) return "unknown";
  const r=s.observedResult;
  if(!r||r.reason!==end.result||r.commandsBlocked!==0) return "unknown";
  if(end.code===2&&end.result==="death")
    return s.observedDeath&&!r.clear&&r.deaths===1?"death":"unknown";
  if(s.invalid) return "invalid";
  if(end.code===2&&end.result==="timeout")
    return !r.clear&&r.deaths===0&&!s.proof?.includes("credits")?"timeout":"unknown";
  if(end.code===0&&end.result==="credits"&&ordered&&isDeepStrictEqual(s.proof,evidenceKeys)&&
     r?.reason==="credits"&&r.clear&&r.deaths===0&&r.commandsBlocked===0) return "verified_credits";
  return "unknown";
}

export function recover(dir,now=Date.now()) {
  const file=path.join(dir,"events.jsonl"),snap=path.join(dir,"latest.json");
  if(!fs.lstatSync(dir).isDirectory()||!fs.lstatSync(file).isFile()) throw Error("Expected an audit directory");
  const text=fs.readFileSync(file,"utf8"),s={seq:0,head:zero};
  // Independently check the supervisor's projection; do not extend the saved
  // checkpoint format or rely only on the matched bit in the closing record.
  const order=["process:paper","process:bot","login","spawn",...evidenceKeys,
    "client_result","exit:bot","exit:paper","close"];
  let cursor=0, fatalOrder=0;
  let pos=0,integrity="ok";
  while(pos<text.length) {
    const n=text.indexOf("\n",pos);
    if(n===-1) {integrity="torn_tail";break;}
    const r=parse(text.slice(pos,n));
    try {
      const {seq,at,prev,type,data,hash}=r;
      if((s.close&&(type!=="storage_error"||s.storageError))||seq!==s.seq+1||prev!==s.head||num(at)===null||
        (seq===1)!==(type==="open")||!isDeepStrictEqual(data,fields(type,data))||
        hex(JSON.stringify({seq,at,prev,type,data}))!==hash) throw Error();
      if (["process","login","spawn","proof","client_result","exit","close"].includes(type)) {
        const key=type==="proof"?data.event:["process","exit"].includes(type)?type+":"+data.role:type;
        // Death and timeout can interrupt any legitimate prefix of the
        // End sequence. Credits still require all three proofs in classify.
        if(key==="client_result"&&cursor>=4&&cursor<=4+evidenceKeys.length)
          cursor=4+evidenceKeys.length;
        cursor=order[cursor]===key?cursor+1:-1;
      }
      if(type==="proof" && fatalOrder) fatalOrder=-1;
      if(type==="invalid")
        fatalOrder=!fatalOrder && data.death && cursor>=4 && cursor<4+evidenceKeys.length ? 1 : -1;
      reduce(s,r);
    } catch {integrity="corrupt";break;}
    pos=n+1;
  }
  if(!s.seq&&integrity==="ok") integrity="empty";
  let checkpoint="missing";
  try {
    if(fs.lstatSync(snap).isFile()) {
      const latest=parse(fs.readFileSync(snap,"utf8"));
      checkpoint=isDeepStrictEqual(latest,s)?"current":"mismatch";
    }
  } catch {}
  const age=s.lastHeartbeat?Math.floor((now-s.lastHeartbeat.at)/1000):null;
  const outcome=classify(s,integrity==="ok"&&(!s.close||checkpoint==="current"),
    cursor===order.length && (s.close?.result!=="death" || fatalOrder===1));
  const status=integrity!=="ok"||s.close&&checkpoint!=="current"?"incomplete_record":s.close?"supervisor_closed":
    s.botExit!=null||s.paperExit!=null?"child_exit_without_close":
    age===null?"no_heartbeat":age<0?"clock_skew":age>35?"stale_without_close":"recent_without_close";
  const result={integrity,checkpoint,status,heartbeatAgeS:age,outcome,verifiedClear:outcome==="verified_credits",state:s};
  // This comparison does not participate in scoring. Legacy, missing,
  // incomplete or contradictory projections do not yield a diagnosis.
  if(outcome==="timeout" && s.close.stall && isDeepStrictEqual(s.observedResult.stall,s.close.stall))
    result.diagnostic=s.close.stall;
  if(outcome==="death" && fatalOrder===1 && s.observedResult.deaths===1 &&
     !s.proof?.includes("credits") && s.close.fatal && isDeepStrictEqual(s.observedResult.fatal,s.close.fatal))
    result.fatal=s.close.fatal;
  if(s.close && Object.hasOwn(s.close,"projectile_meta")) {
    const {projectile_meta,...close}=s.close;
    if(outcome==="death" && result.fatal?.cause==="projectile" && s.projectileOptIn===true &&
       s.source && s.runner && s.journal && s.observedDeath===true && !s.proof?.length && [0,143].includes(s.paperExit))
      result.projectile_meta=projectile_meta;
    else result.state={...s,close};
  }
  if (s.close && Object.hasOwn(s.close,"portal_metal")) {
    if(outcome==="timeout" && s.portalMetalOptIn===true && s.source && s.runner && s.journal &&
        !s.proof?.length) result.portal_metal=s.close.portal_metal;
    else {
      const {portal_metal,...close}=s.close;
      result.state={...s,close};
    }
  }
  return result;
}

const script=fileURLToPath(import.meta.url);
if(process.argv[1]&&fs.existsSync(process.argv[1])&&fs.realpathSync(process.argv[1])===script) {
  try {
    if(process.argv.length!==3) throw Error();
    const r=recover(path.resolve(process.argv[2]));
    console.log(JSON.stringify(r,null,2));
    if(r.integrity!=="ok"||r.outcome==="unknown") process.exitCode=2;
  } catch {
    console.error("Usage: node hardcore-journal.mjs <trial/audit or archive/world-run-NN>");
    process.exitCode=1;
  }
}
