#!/usr/bin/env node
/** One foreground attempt. No installer, server-console input, detach, or automatic rejoin. */
import * as fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { constants as osConstants } from "node:os";
import { parseArgs } from "node:util";
import { checkArchive, openJournal, matchResult } from "./hardcore-journal.mjs";
import { verifiedClear } from "./src/hardcore-evidence.js";

const script=fileURLToPath(import.meta.url);
const root=path.dirname(script);
const journalScript=path.join(root,"hardcore-journal.mjs");
export const pins={
  paper:"39bd8c00b9e18de91dcabd3cc3dcfa5328685a53b7187a2f63280c22e2d287b9",
  mojang:"e3bc55693e93cda0188f2e60aea28113fc647c5e85a15fa3d1b347349231b4bb"
};
const deps=["minecraft-data","mineflayer","mineflayer-collectblock","mineflayer-pathfinder","mineflayer-tool","vec3"];
const modules=["actions","boss-combat","clear-run","combat-reflex","progression","world",
  ...["end","evidence","memory","mining","nether","overworld","portal","primitives","resupply","stall","stronghold","survival"].map(n=>"hardcore-"+n)];
const extraSources=["src/hardcore-pathfinder.cjs","src/hardcore-pathfinder.LICENSE","src/hardcore-digging.cjs","src/hardcore-digging.LICENSE"];
const write=(file,contents)=>fs.writeFileSync(file,contents,{mode:0o600,flag:"wx",flush:true});
const copy=(from,to)=>fs.copyFileSync(from,to,fs.constants.COPYFILE_EXCL);
const sha=file=>createHash("sha256").update(fs.readFileSync(file)).digest("hex");
const usage="node run-hardcore.mjs --java <java.exe> --paper <Paper-1.21.1-133.jar> --mojang <vanilla-1.21.1.jar> --eula <accepted-eula.txt> [--port 25579] [--minutes 120] [--archive-dir <existing absolute directory>] [--diagnose-projectile] [--diagnose-portal-metal] [--check]";
function check(ok,message) { if (!ok) throw Error(message); }

export function options(args) {
  const params=Object.fromEntries(["java","paper","mojang","eula","port","minutes","archive-dir"].map(k=>[k,{type:"string"}]));
  const {values:v}=parseArgs({args,options:{...params,check:{type:"boolean"},help:{type:"boolean"},"diagnose-portal-metal":{type:"boolean"},"diagnose-projectile":{type:"boolean"}}});
  if (v.help) return {help:true};
  for (const k of ["java","paper","mojang","eula"]) {
    check(v[k] && path.isAbsolute(v[k]),"Provide absolute --"+k+" path. "+usage);
    v[k]=path.normalize(v[k]);
  }
  for(const [k,min,max,defaultValue] of [["port",1024,65535,25579],["minutes",1,720,120]]) {
    const raw=v[k]??String(defaultValue);
    check(/^[0-9]+$/.test(raw) && +raw>=min && +raw<=max,"Invalid --"+k);
    v[k]=Number(raw);
  }
  if(v["archive-dir"]!=null) {
    checkArchive(v["archive-dir"]);
    v.archiveDir=path.normalize(v["archive-dir"]);
  }
  v.budgetMs=v.minutes*60000;
  return v;
}

// No inherited Node/Java injection flags, credentials, special bot settings or remote addresses.
export function childEnv(source=process.env) {
  const allowed=/^(SystemRoot|WINDIR|TMP|TEMP|TMPDIR|LANG|LC_ALL)$/i;
  return Object.fromEntries(Object.entries(source).filter(([k])=>allowed.test(k)));
}
export function checkJava(file) {
  check(/^java(?:\.exe)?$/i.test(path.basename(file)),"Point --java at Java 21 java.exe / java");
  const p=spawnSync(file,["-version"],{shell:false,env:childEnv(),encoding:"utf8",timeout:15000});
  check(p.status===0 && /(?:openjdk|java) version "21(?:[.+"-])/.test(p.stderr+p.stdout),"Java 21 not found at --java");
}
export function checkEula(file) {
  check(fs.statSync(file).isFile() && fs.statSync(file).size<=8192,"Expected a short EULA marker file");
  const values=fs.readFileSync(file,"utf8").split(/\r?\n/).map(x=>x.trim()).filter(x=>x && !x.startsWith("#"));
  check(values.length===1 && values[0]==="eula=true","No user-accepted Minecraft EULA marker; stopping");
}
export function checkJar(file,kind) {
  check(fs.statSync(file).isFile() && fs.statSync(file).size<128*1024*1024 &&
    sha(file)===pins[kind],"Incorrect SHA-256 for "+kind+" 1.21.1");
}
export function checkNode(base=root) {
  check(Number(process.versions.node.split(".")[0])>=22,"Node 22 or newer required");
  const lock=JSON.parse(fs.readFileSync(path.join(base,"package-lock.json"),"utf8"));
  for (const name of deps) {
    const pkg=path.join(base,"node_modules",name,"package.json");
    check(fs.existsSync(pkg) && JSON.parse(fs.readFileSync(pkg,"utf8")).version===
      lock.packages["node_modules/"+name].version,"Missing or mismatched dependency: "+name);
  }
  for (const name of modules) check(fs.statSync(path.join(base,"src",name+".js")).isFile(),"Missing "+name);
  for (const name of extraSources) check(fs.statSync(path.join(base,name)).isFile(),"Missing "+name);
}
export function settings(port) {
  return ["server-ip=127.0.0.1","server-port="+port,"online-mode=false","enforce-secure-profile=false",
    "max-players=1","hardcore=true","difficulty=hard","gamemode=survival","force-gamemode=true",
    "level-name=world","level-seed=","level-type=minecraft:normal","generate-structures=true",
    "allow-nether=true","spawn-monsters=true","spawn-animals=true","spawn-npcs=true",
    "enable-command-block=false","enable-query=false","enable-rcon=false","enable-jmx-monitoring=false",
    "broadcast-console-to-ops=false","broadcast-rcon-to-ops=false","sync-chunk-writes=true",""].join("\n");
}
export function snapshot(dir,base=root) {
  const dest=path.join(dir,"client");
  fs.mkdirSync(dest);fs.mkdirSync(path.join(dest,"src"));
  const files=["package.json","package-lock.json",...extraSources,...modules.map(n=>"src/"+n+".js")].sort();
  const hashes=files.map(name=>{
    const f=path.join(dest,name);
    copy(path.join(base,name),f);
    return sha(f)+"  client/"+name;
  });
  write(path.join(dir,"bot-source.sha256"),hashes.join("\n")+"\n");
}
function prepare(dir,opt) {
  fs.mkdirSync(path.join(dir,"cache"));
  const jars={paper:path.join(dir,"paper.jar"),mojang:path.join(dir,"cache","mojang_1.21.1.jar")};
  for(const k of Object.keys(jars)) { copy(opt[k],jars[k]);checkJar(jars[k],k); }
  copy(opt.eula,path.join(dir,"eula.txt"));checkEula(path.join(dir,"eula.txt"));
  write(path.join(dir,"ops.json"),"[]\n");
  write(path.join(dir,"server.properties"),settings(opt.port));
  snapshot(dir);
  write(path.join(dir,"inputs.json"),JSON.stringify({javaMajor:21,node:process.version,
    runner:sha(script),journal:sha(journalScript),paper:pins.paper,mojang:pins.mojang,settings:sha(path.join(dir,"server.properties"))},null,2)+"\n");
}
export function commands(dir,opt) {
  return {
    paper:{file:opt.java,args:["-Xms512M","-Xmx2G","-jar",path.join(dir,"paper.jar"),"--nogui"],
      cwd:dir,env:childEnv()},
    bot:{file:process.execPath,args:["--max-old-space-size=1600",path.join(dir,"client","src","clear-run.js")],
      cwd:path.join(dir,"client"),env:{...childEnv(),MC_PORT:String(opt.port),CLEAR_MAX_MS:String(opt.budgetMs),
        ...(opt["diagnose-projectile"]===true?{MC_DIAGNOSTIC_PROJECTILE:"1"}:{}),
        ...(opt["diagnose-portal-metal"]===true?{MC_DIAGNOSTIC_PORTAL_METAL:"1"}:{})}}
  };
}

// Framing is in bytes, excluding LF. Decode only complete rows: read chunks
// can split any UTF-8 code point. Never reinterpret a discarded tail as a row.
export const maxLineBytes=1024*1024;
export function stdoutLines(emit) {
  const bytes=Buffer.allocUnsafe(maxLineBytes);
  const decoder=new TextDecoder("utf-8",{fatal:true,ignoreBOM:true});
  let used=0,loss=null;
  return {
    push(chunk) {
      for(let pos=0;!loss&&pos<chunk.length;) {
        const nl=chunk.indexOf(10,pos),end=nl<0?chunk.length:nl;
        if(end-pos>maxLineBytes-used) {loss="oversize";break;}
        used+=chunk.copy(bytes,used,pos,end);
        if(nl<0) break;
        let row;
        try {row=decoder.decode(bytes.subarray(0,used));}
        catch {loss="encoding";break;}
        used=0;
        emit(row);
        pos=nl+1;
      }
    },
    finish(){return loss||(used?"unterminated":null);}
  };
}

export function evidence(text) {
  if(typeof text!=="string"||!text.endsWith("\n")) return false;
  let id,login,spawned,report,invalid=false;
  const events=[];
  for(const line of text.split("\n")) {
    if(Buffer.byteLength(line)>maxLineBytes) return false;
    const msg=line.match(/^\[\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z\] (.+)$/)?.[1];
    if(!msg) continue;
    if(msg.startsWith("HARDCORE_START ")) { if(id) invalid=true; id=msg.split(" ")[1]; }
    if(msg.startsWith("LOGIN ")) {
      if(!id||login) invalid=true;
      const fields=msg.slice(6).split(" version=");
      const x=JSON.parse(fields[0]);
      login=fields[1]==="1.21.1 dim=overworld" && x.hard===true && x.hardcore===true &&
        x.survival===true && x.deaths===0 && x.commandsBlocked===0 && x.invalid===null &&
        x.wentToEnd===false && x.killAdvancement===false && x.credits===false;
      if(!login) invalid=true;
    }
    if(msg.startsWith("SPAWN ")) {
      if(!login||spawned||report) invalid=true;
      const x=JSON.parse(msg.slice(6));
      spawned=x.dim==="overworld"&&x.items&&typeof x.items==="object"&&!Array.isArray(x.items)&&!Object.keys(x.items).length;
      if(!spawned) invalid=true;
    }
    if(msg.startsWith("INVALID ")) invalid=true;
    if(msg.startsWith("EVIDENCE ")) { if(!spawned||report) invalid=true; events.push(msg.slice(9)); }
    if(msg.startsWith("RESULT ")) { if(report) invalid=true; report=JSON.parse(msg.slice(7)); }
  }
  return !!(!invalid && id && login && spawned && report?.runId===id && report?.reason==="credits" &&
    report?.clear===true && report?.deaths===0 && report?.finalPhase==="clear" &&
    events.length===3 && events[0]==="wentToEnd" && events[1]==="killAdvancement" && events[2]==="credits" && verifiedClear(report?.proof) &&
    report.proof.invalid===null && events.every(k=>report.proof[k]===true) &&
    ["hard","hardcore","survival"].every(k=>report.proof[k]===true));
}

function createAudit(dir,budgetMs,archiveDir,portalMetal,projectileMeta) {
  const sources=path.join(dir,"bot-source.sha256");
  return openJournal(dir,{budgetMs,archiveDir,portalMetal,projectileMeta,runner:sha(script),journal:sha(journalScript),
    source:fs.existsSync(sources)?sha(sources):null});
}

export async function supervise(dir,plan,budgetMs,{pulseMs=10000,bootMs=180000,graceMs=10000,
  print=console.log,archiveDir,portalMetal=false,projectileMeta=false,audit=createAudit(dir,budgetMs,archiveDir,portalMetal,projectileMeta)}={}) {
  const start=performance.now();
  const file=name=>path.join(dir,name);
  let boot,limit,pulse,paper,bot,closed=false,ready=false,tail="",lastStep="",reason,exitCode;
  let projectileAllowed=projectileMeta===true;
  const stdout=stdoutLines(row=>{
    if(!audit.line(row)) finish(1,"journal.error");
    const m=row.match(/^\[[0-9TZ:.-]+\] step=(\d+) phase=([a-z]+) ok=/);
    if(m) lastStep=" step="+m[1]+" phase="+m[2];
  });
  let wake;
  const done=new Promise(resolve=>{wake=resolve;});
  function event(msg) {
    const line=new Date().toISOString()+" elapsed="+Math.floor((performance.now()-start)/1000)+"s "+msg;
    fs.appendFileSync(file("harness.log"),line+"\n",{flush:true});
    print(line);
  }
  function finish(code,why) {
    if(closed) return;
    closed=true;reason=why;exitCode=code;wake();
  }
  function heartbeat() {
    if(fs.existsSync(file("STOP_TRIAL"))) return finish(2,"stop.request");
    if(!audit.record("pulse",{stage:bot?"trial":"boot",elapsedMs:Math.floor(performance.now()-start),
      botAlive:!!bot?.child?.pid&&!bot.ended,paperAlive:!!paper?.child?.pid&&!paper.ended})) return finish(1,"journal.error");
    if(!bot) return event("heartbeat stage=boot");
    const size=fs.statSync(file("bot.log")).size;
    event("heartbeat stage=trial bot="+(bot.ended?"exited":"alive")+" paper="+
      (paper.ended?"no":"yes")+" botLogBytes="+size+lastStep);
  }
  function launch(name) {
    const {file:bin,args,cwd,env}=plan[name];
    const log=file(name+".log");
    write(log,"");
    const child=spawn(bin,args,{cwd,env,shell:false,detached:false,stdio:["ignore","pipe","pipe"]});
    const rec={child,ended:false};
    try {
      if(child.pid&&!audit.record("process",{role:name})) finish(1,"journal.error");
      event(name+".start pid="+(child.pid??"not_started"));
    }
    catch { finish(1,"start.log.error"); }
    child.once("error",()=>finish(1,name+".error"));
    for(const stream of [child.stdout,child.stderr]) stream.on("data",chunk=>{
      try {
        // The journal consumes bot stdout only. Judge the very same stream;
        // diagnostic stderr must not supply a missing proof or RESULT.
        fs.appendFileSync(name==="bot"&&stream===child.stderr?file("bot-stderr.log"):log,chunk);
        if(name==="bot"&&stream===child.stdout) stdout.push(chunk);
        if(name==="paper" && !closed && !ready) {
          tail=(tail+chunk.toString("utf8")).slice(-8192);
          if(/Done \([\d.]+s\)! For help/.test(tail)) {
            ready=true;clearTimeout(boot);event("paper.ready");
            bot=launch("bot");
            limit=setTimeout(()=>finish(2,"bot.deadline"),budgetMs+graceMs);
            heartbeat();
          }
        }
      } catch { finish(1,"log.or.start.error"); }
    });
    rec.wait=new Promise(resolve=>child.once("close",(code,signal)=>{
      rec.ended=true;
      const status=signal ? 128+(osConstants.signals[signal]||0) : code;
      try {
        if(child.pid && Number.isInteger(status)) {
          if(!audit.record("exit",{role:name,code:status})) finish(1,"journal.error");
          write(file(name+".exit"),String(status)+"\n");
        }
        event(name+".exit code="+status+(signal?" signal="+signal:""));
        if(!closed) finish(name==="bot" && child.pid ? status??1 : 1,name+".closed");
      } catch { finish(1,"exit.log.error"); }
      resolve();
    }));
    return rec;
  }
  async function stop(rec) {
    if(!rec || rec.ended) return;
    rec.child.kill("SIGTERM");
    const force=setTimeout(()=>{if(!rec.ended) rec.child.kill("SIGKILL");},graceMs);
    try { await rec.wait; } finally { clearTimeout(force); }
  }
  const signals=["SIGINT","SIGTERM","SIGHUP"];
  if(process.platform==="win32") signals.push("SIGBREAK");
  const listeners=signals.map(sig=>[sig,()=>{
    // A bot exit can already be accepted while Paper is still being reaped.
    // Preserve that legacy close verdict, but do not enrich an interrupted audit.
    projectileAllowed=false;
    finish(2,"signal="+sig);
  }]);
  for(const [sig,listener] of listeners) process.on(sig,listener);
  try {
    event("harness.start pid="+process.pid+" budgetMs="+budgetMs);
    boot=setTimeout(()=>finish(1,"paper.ready.timeout"),bootMs);
    pulse=setInterval(()=>{try{heartbeat();}catch{finish(1,"heartbeat.error");}},pulseMs);
    heartbeat();
    if(!closed) paper=launch("paper");
    await done;
  } catch { finish(1,"harness.error"); }
  finally {
    clearInterval(pulse);clearTimeout(boot);clearTimeout(limit);
    try { await stop(bot); } finally { await stop(paper); }
    for(const [sig,listener] of listeners) process.off(sig,listener);
  }
  let verdict={result:"unknown",matched:false};
  try {
    const defect=stdout.finish();
    if(defect) {
      // Preserve the original diagnostic bytes, but never score a damaged stream.
      if(!audit.record("capture_error",{reason:defect})) finish(1,"journal.error");
      event("bot.stdout loss="+defect+" result=unknown");
    } else if(bot) {
      const text=fs.readFileSync(file("bot.log"),"utf8");
      verdict=matchResult(dir,text,exitCode===0&&evidence(text),portalMetal,projectileAllowed);
    }
  } catch { /* Missing or malformed output is never a win. */ }
  if(audit.failed) {exitCode=1;reason="journal.error";}
  if(exitCode===0&&(verdict.result!=="credits"||!fs.existsSync(file("paper.exit"))||
     !fs.existsSync(file("bot.exit")))) exitCode=3;
  try {
    event("harness.exit code="+exitCode+" reason="+reason+" verified_clear="+(exitCode===0));
    write(file("harness.exit"),String(exitCode)+"\n");
    const closedRecord={code:exitCode,reason,...verdict};
    if(!((portalMetal===true || projectileMeta===true)?audit.close(closedRecord,verdict):audit.close(closedRecord))) {
      print("Audit storage error: inspect both local and selected archive before scoring.");
      return 1;
    }
    return exitCode;
  } finally {audit.release();}
}

export async function run(args) {
  const opt=options(args);
  if(opt.help) { console.log(usage);return 0; }
  checkNode();checkEula(opt.eula);checkJar(opt.paper,"paper");checkJar(opt.mojang,"mojang");checkJava(opt.java);
  if(opt.check) {console.log("Prerequisites verified; no game started.");return 0;}
  const lock=path.join(root,".hardcore-running.lock");
  const name="world-run-"+Date.now(), dir=path.join(root,name);
  check(!fs.existsSync(lock),"Attempt lock exists. Check the original session first.");
  write(lock,name+"\n");
  let launched=false;
  try {
    fs.mkdirSync(dir,{mode:0o700});prepare(dir,opt);
    console.log("Trial: "+name+" (Ctrl+C to end; no resume)");
    const portalMetal=opt["diagnose-portal-metal"]===true;
    const projectileMeta=opt["diagnose-projectile"]===true;
    const audit=createAudit(dir,opt.budgetMs,opt.archiveDir,portalMetal,projectileMeta);
    launched=true;
    return await supervise(dir,commands(dir,opt),opt.budgetMs,{audit,portalMetal,projectileMeta});
  } finally {
    if(!launched || fs.existsSync(path.join(dir,"harness.exit"))) fs.unlinkSync(lock);
  }
}
if(process.argv[1] && fs.existsSync(process.argv[1]) && fs.realpathSync(process.argv[1])===script) {
  run(process.argv.slice(2)).then(code=>{process.exitCode=code;}).catch(err=>{
    console.error("Stopped:",err.message);process.exitCode=1;
  });
}
