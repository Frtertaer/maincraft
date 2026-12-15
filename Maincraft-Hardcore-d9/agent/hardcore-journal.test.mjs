/** Offline: child Node processes only. No Paper, game client, or network. */
import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {tmpdir} from "node:os";
import {spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {openJournal,matchResult,recover} from "./hardcore-journal.mjs";
import {supervise,options,childEnv,evidence} from "./run-hardcore.mjs";

const moduleURL=new URL("./hardcore-journal.mjs",import.meta.url);
const cli=fileURLToPath(moduleURL);
const stamp="[2026-01-01T10:00:00.000Z] ";
const trialId="2026-01-01T10-00-00-000Z-900";
const loginProof={hard:true,hardcore:true,survival:true,invalid:null,deaths:0,commandsBlocked:0,
  wentToEnd:false,killAdvancement:false,credits:false};
const preface=["HARDCORE_START "+trialId+" port=25579 maxMs=7000",
  "LOGIN "+JSON.stringify(loginProof)+" version=1.21.1 dim=overworld",
  'SPAWN {"dim":"overworld","items":{},"hp":20,"food":20,"pos":"PRIVATE_COORDS"}'];
const step="step=168 phase=diamond ok=true tunnel PRIVATE_NAME hp=15.5 food=3 pos=PRIVATE_COORDS";
const pulse={stage:"trial",elapsedMs:540000,botAlive:true,paperAlive:true};
const read=(dir,name)=>fs.readFileSync(path.join(dir,name),"utf8");
const lines=items=>items.map(x=>stamp+x+"\n").join("");
function setup(t) {
  const parent=fs.mkdtempSync(path.join(tmpdir(),"QA тест & space-"));
  t.after(()=>fs.rmSync(parent,{recursive:true,force:true}));
  const dir=path.join(parent,"world-run-111"),archiveDir=path.join(parent,"SECOND DISK");
  fs.mkdirSync(dir);fs.mkdirSync(archiveDir);
  return {dir,archiveDir,local:path.join(dir,"audit"),mirror:path.join(archiveDir,path.basename(dir))};
}
function observe(s) {
  const j=openJournal(s.dir,{budgetMs:7200000,archiveDir:s.archiveDir});
  for(const x of preface) j.line(stamp+x);
  j.line(stamp+step);j.record("pulse",pulse);
  return j;
}
function report(reason,opts={}) {
  const win=reason==="credits",death=reason==="death";
  const proof={...loginProof,deaths:death?1:0,invalid:death?"death":null,
    wentToEnd:win,killAdvancement:win,credits:win};
  const record={runId:trialId,proof,reason,clear:win,finalPhase:win?"clear":"diamond",
    elapsedMs:7100,deaths:proof.deaths,...opts};
  const events=death?["INVALID death"]:win?["EVIDENCE wentToEnd","EVIDENCE killAdvancement","EVIDENCE credits"]:[];
  return {record,text:lines([...preface,step,...events,"RESULT "+JSON.stringify(record)])};
}
function save(dir,record) {
  const target=path.join(dir,"logs");
  fs.mkdirSync(target,{recursive:true});
  fs.writeFileSync(path.join(target,"hardcore-"+trialId+".json"),JSON.stringify(record));
}

test("replay needs the complete ordered client projection, even under a matched close",t=>{
  const events=["EVIDENCE wentToEnd","EVIDENCE killAdvancement","EVIDENCE credits"];
  const result="RESULT "+JSON.stringify(report("credits").record);
  for(const rows of [
    [...preface,...events], [...preface,result,...events],
    [preface[0],preface[1],...events,preface[2],result],
    [...preface,...events,"RESULT "+JSON.stringify(report("death").record)],
    [...preface,...events,result,result]
  ]) {
    const s=setup(t),j=openJournal(s.dir,{budgetMs:7000});
    for(const role of ["paper","bot"]) j.record("process",{role});
    for(const x of rows) j.line(stamp+x);
    j.record("exit",{role:"bot",code:0});j.record("exit",{role:"paper",code:143});
    j.close({code:0,reason:"bot.closed",result:"credits",matched:true});
    const r=recover(s.local);
    assert.equal(r.integrity,"ok");assert.equal(r.verifiedClear,false);assert.equal(r.outcome,"unknown");
  }
});

test("abrupt journal process loss: both copies replay last measured vitals and heartbeat, never a result",t=>{
  const s=setup(t);
  const code=[
    "import {openJournal} from "+JSON.stringify(moduleURL.href)+";",
    "const j=openJournal("+JSON.stringify(s.dir)+",{budgetMs:7200000,archiveDir:"+JSON.stringify(s.archiveDir)+"});",
    "for(const line of "+JSON.stringify([...preface,step].map(x=>stamp+x))+") j.line(line);",
    "j.record('pulse',"+JSON.stringify(pulse)+");",
    "process.kill(process.pid,'SIGKILL');"
  ].join("\n");
  const p=spawnSync(process.execPath,["--input-type=module","-e",code],
    {shell:false,env:childEnv(),encoding:"utf8",timeout:5000});
  assert.equal(p.error,undefined);
  if(process.platform!=="win32") assert.equal(p.signal,"SIGKILL",p.stderr);
  const local=recover(s.local,Date.now()+60000),mirror=recover(s.mirror,Date.now()+60000);
  assert.deepEqual(local.state,mirror.state);
  assert.equal(local.integrity,"ok");assert.equal(local.checkpoint,"current");
  assert.equal(local.outcome,"unknown");assert.equal(local.status,"stale_without_close");
  assert.equal(local.state.lastStep.phase,"diamond");assert.equal(local.state.lastStep.step,168);
  assert.equal(local.state.lastVitals.hp,15.5);assert.equal(local.state.lastVitals.food,3);
  assert.equal(local.state.lastHeartbeat.elapsedMs,540000);
  assert.equal(local.state.close,undefined);assert.equal(local.state.botExit,undefined);
  assert.equal(fs.existsSync(path.join(s.dir,"harness.exit")),false);
  assert.equal(fs.existsSync(path.join(s.dir,"bot.exit")),false);
  const cliRead=spawnSync(process.execPath,[cli,s.mirror],{env:childEnv(),encoding:"utf8"});
  assert.equal(cliRead.status,2);assert.equal(JSON.parse(cliRead.stdout).outcome,"unknown");
  assert.equal(read(s.local,"events.jsonl"),read(s.mirror,"events.jsonl"));
});

test("a client claim without observed child waits and supervisor seal remains unverified",t=>{
  const s=setup(t),j=observe(s);
  j.line(stamp+"RESULT "+JSON.stringify(report("credits").record));
  j.release();
  const r=recover(s.mirror);
  assert.equal(r.state.observedResult.reason,"credits");
  assert.equal(r.state.observedResult.clear,true);assert.equal(r.verifiedClear,false);
  assert.equal(r.outcome,"unknown");assert.equal(r.state.close,undefined);
});

test("checkpoint failure at final seal cannot leave a verified verdict in either copy",t=>{
  const s=setup(t),j=observe(s);
  for(const key of ["wentToEnd","killAdvancement","credits"]) j.line(stamp+"EVIDENCE "+key);
  j.record("exit",{role:"bot",code:0});j.record("exit",{role:"paper",code:143});
  fs.mkdirSync(path.join(s.mirror,".latest.tmp"));
  assert.equal(j.close({code:0,reason:"bot.closed",result:"credits",matched:true}),false);
  assert.equal(recover(s.local).outcome,"infrastructure_error");
  assert.equal(recover(s.mirror).outcome,"unknown");
  assert.equal(recover(s.local).verifiedClear,false);assert.equal(recover(s.mirror).verifiedClear,false);
});

test("incomplete last line, missing checkpoint, and a damaged mirror cannot invent terminal evidence",t=>{
  const s=setup(t),j=observe(s);j.release();
  fs.appendFileSync(path.join(s.local,"events.jsonl"),'{"seq":6,"type":"close","data":{"result":"credits"}');
  fs.renameSync(path.join(s.local,"latest.json"),path.join(s.local,"unavailable"));
  const r=recover(s.local);
  assert.equal(r.integrity,"torn_tail");assert.equal(r.checkpoint,"missing");
  assert.equal(r.state.lastStep.step,168);assert.equal(r.outcome,"unknown");
  const file=path.join(s.mirror,"events.jsonl");
  fs.writeFileSync(file,read(s.mirror,"events.jsonl").replace('"hp":15.5','"hp":19.5'));
  const altered=recover(s.mirror);
  assert.equal(altered.integrity,"corrupt");assert.equal(altered.checkpoint,"mismatch");
  assert.equal(altered.state.lastStep,undefined);assert.equal(altered.verifiedClear,false);
});

test("status separates a child exit, stale observation, clock skew and an active-looking pulse",t=>{
  const s=setup(t),j=observe(s);
  const now=recover(s.local).state.lastHeartbeat.at;
  assert.equal(recover(s.local,now).status,"recent_without_close");
  assert.equal(recover(s.local,now-5000).status,"clock_skew");
  assert.equal(recover(s.local,now+36000).status,"stale_without_close");
  j.record("exit",{role:"bot",code:137});j.release();
  const r=recover(s.local);
  assert.equal(r.status,"child_exit_without_close");assert.equal(r.state.botExit,137);
  assert.equal(r.outcome,"unknown");assert.equal(r.state.observedDeath,undefined);
});

test("archive is explicit, never merged into an existing run, and not passed to either child",t=>{
  const s=setup(t);
  const args=["--java",path.join(s.dir,"java"),"--eula",path.join(s.dir,"eula.txt"),
    "--paper",path.join(s.dir,"paper.jar"),"--mojang",path.join(s.dir,"mojang.jar")];
  assert.equal(options(args).archiveDir,undefined);
  for(const value of ["relative","https://example.invalid","//server/share",path.join(s.dir,"absent")])
    assert.throws(()=>options([...args,"--archive-dir",value]));
  assert.equal(options([...args,"--archive-dir",s.archiveDir]).archiveDir,s.archiveDir);
  assert.equal(fs.existsSync(s.local),false);
  fs.mkdirSync(s.mirror);
  fs.writeFileSync(path.join(s.mirror,"events.jsonl"),"previous\n");
  assert.throws(()=>openJournal(s.dir,{budgetMs:1,archiveDir:s.archiveDir}));
  assert.equal(read(s.mirror,"events.jsonl"),"previous\n");
  assert.deepEqual(childEnv({ARCHIVE_DIR:s.archiveDir,NODE_OPTIONS:"PRIVATE"}),{});
});

test("failure of one mirror never stops local collection silently",t=>{
  const s=setup(t),j=observe(s);
  fs.mkdirSync(path.join(s.mirror,".latest.tmp"));
  assert.equal(j.record("pulse",pulse),false);
  assert.equal(j.failed,true);
  j.record("exit",{role:"bot",code:2});
  assert.equal(j.close({code:1,reason:"journal.error",result:"unknown",matched:false}),false);
  const a=recover(s.local),b=recover(s.mirror);
  assert.equal(a.state.storageError,"mirror");assert.equal(a.outcome,"infrastructure_error");
  assert.equal(a.state.botExit,2);assert.equal(b.outcome,"unknown");
  assert.equal(b.checkpoint,"mismatch");
});

test("only fixed fields go to any durable copy; arbitrary log text and malformed records do not",t=>{
  const s=setup(t),j=observe(s);
  j.line(stamp+"INVALID another player joined PRIVATE_PLAYER");
  j.line(stamp+"MILESTONE PRIVATE_TOKEN "+JSON.stringify({hp:10,food:4,items:{PRIVATE_ITEM:5}}));
  j.line(stamp+"SIGHTING PRIVATE_ENTITY");
  j.record("proof",{event:"PRIVATE_CUSTOM_EVENT"});
  j.record("pulse",{...pulse,privateMessage:"PRIVATE_UNFILTERED"});
  j.record("step",{step:42,phase:"PRIVATE_OTHER",ok:true,hp:99,food:99});
  j.close({reason:"PRIVATE_BOT",result:"PRIVATE_DONE",code:2});
  for(const dir of [s.local,s.mirror]) {
    assert.deepEqual(fs.readdirSync(dir).sort(),["events.jsonl","latest.json"]);
    for(const f of fs.readdirSync(dir)) assert.doesNotMatch(read(dir,f),/PRIVATE|25579|2026-01-01T10-00-00-000Z-900|world-run-|REPORT/);
    const r=recover(dir);
    assert.equal(r.state.lastVitals.hp,10);
    assert.equal(r.verifiedClear,false);
  }
});

test("mismatched or missing saved JSON, partial line, nonempty spawn and fake success cannot verify",t=>{
  const {dir}=setup(t),x=report("credits");
  assert.equal(evidence(x.text),true);
  assert.equal(matchResult(dir,x.text,true).matched,false);
  save(dir,{...x.record,reason:"death"});
  assert.equal(matchResult(dir,x.text,true).matched,false);
  save(dir,x.record);
  assert.equal(matchResult(dir,x.text,true).result,"credits");
  assert.equal(matchResult(dir,x.text,false).result,"invalid");
  assert.equal(matchResult(dir,x.text.trimEnd(),true).matched,false);
  assert.equal(evidence(x.text.replace('"items":{}','"items":{"diamond":1}')),false);
  assert.equal(evidence(x.text.replace("EVIDENCE wentToEnd","EVIDENCE wentToEnd,killAdvancement,credits")),false);
  assert.equal(evidence(x.text+x.text),false);
  for(const [reason,opts] of [["death",{deaths:0}],["timeout",{elapsedMs:200}],["credits",{proof:{...loginProof,deaths:1}}]]) {
    const bad=report(reason,opts);save(dir,bad.record);
    assert.notEqual(matchResult(dir,bad.text,evidence(bad.text)).result,reason);
  }
});

for(const mode of ["credits","death","timeout","interrupted","error","bot_lost","missing_report","paper_lost","storage_lost","stderr_only"]) {
  test("foreground runner + local replay + mirror: "+mode,async t=>{
    const s=setup(t),x=report(["missing_report","stderr_only"].includes(mode)?"credits":mode);
    const helper=path.join(s.dir,"synthetic.mjs");
    fs.writeFileSync(helper,[
      "import fs from 'node:fs';",
      "const [role,mode]=process.argv.slice(2);",
      "if(role==='paper'){",
      "  console.log('Done (1.0s)! For help');",
      "  if(mode==='paper_lost') setTimeout(()=>process.exit(41),350);",
      "} else if(['bot_lost','paper_lost','storage_lost'].includes(mode)){",
      "  process.stdout.write("+JSON.stringify(lines([...preface,step]))+");",
      "  if(mode==='bot_lost') setTimeout(()=>process.kill(process.pid,'SIGKILL'),90);",
      "} else {",
      "  if(mode!=='missing_report'){",
      "    fs.mkdirSync('logs');",
      "    fs.writeFileSync('logs/hardcore-"+trialId+".json',"+JSON.stringify(JSON.stringify(x.record))+");",
      "  }",
      "  (mode==='stderr_only'?process.stderr:process.stdout).write("+JSON.stringify(x.text)+");",
      "  setTimeout(()=>process.exit(['credits','missing_report','stderr_only'].includes(mode)?0:2),80);",
      "}",
      "setInterval(()=>{},1000);"
    ].join("\n"));
    const plan=Object.fromEntries(["paper","bot"].map(key=>[key,{file:process.execPath,args:[helper,key,mode],cwd:s.dir,env:childEnv()}]));
    let broken=false;
    const code=await supervise(s.dir,plan,7000,{archiveDir:s.archiveDir,pulseMs:25,bootMs:3000,graceMs:300,
      print:line=>{
        if(mode==="storage_lost"&&!broken&&line.includes("step=168")) {
          fs.mkdirSync(path.join(s.mirror,".latest.tmp"));broken=true;
        }
      }});
    const a=recover(s.local),b=recover(s.mirror);
    assert.equal(a.integrity,"ok");assert.equal(a.checkpoint,"current");
    assert.equal(a.status,"supervisor_closed");
    if(mode!=="storage_lost") assert.deepEqual(a.state,b.state);
    assert.equal(a.verifiedClear,mode==="credits");
    assert.equal(a.state.close.code,code);
    assert.equal(+read(s.dir,"harness.exit"),code);
    if(mode==="bot_lost") {
      assert.equal(a.outcome,"unknown");assert.notEqual(a.state.botExit,0);
      assert.equal(a.state.lastStep.step,168);assert.equal(a.state.lastVitals.hp,15.5);
      assert.equal(a.state.close.matched,false);
    } else if(mode==="missing_report"||mode==="stderr_only") {
      if(mode==="stderr_only") assert.equal(read(s.dir,"bot-stderr.log"),x.text);
      assert.equal(a.outcome,"unknown");assert.equal(code,3);
    } else if(mode==="paper_lost") {
      assert.equal(a.outcome,"infrastructure_error");assert.equal(a.state.paperExit,41);
    } else if(mode==="storage_lost") {
      assert.ok(broken);assert.equal(a.outcome,"infrastructure_error");assert.equal(code,1);
      assert.equal(b.outcome,"unknown");
    } else assert.equal(a.outcome,mode==="credits"?"verified_credits":mode);
  });
}

// Regression for an otherwise valid RESULT split after the former 64 KiB
// tail cutoff. No Paper: two short Node fixtures and a synthetic JSON record.
for(const [mode,bytes,defect] of [
  ["long + split UTF-8",81050,null],
  ["exact byte limit",1024*1024,null],
  ["above byte limit",1024*1024+1,"oversize"],
  ["no LF",81050,"unterminated"],
  ["bad UTF-8",81050,"encoding"]
]) test("stdout framing: "+mode,async t=>{
  const s=setup(t),x=report("credits",{pad:"",sentinel:"🛰",rest:""});
  const row=()=>stamp+"RESULT "+JSON.stringify(x.record);
  const marker=()=>Buffer.from(row()).indexOf("🛰");
  x.record.pad="a".repeat(69999-marker());
  x.record.rest="b".repeat(bytes-Buffer.byteLength(row()));
  assert.equal(marker(),69999);assert.equal(Buffer.byteLength(row()),bytes);
  save(s.dir,x.record);
  const prefix=lines([...preface,"EVIDENCE wentToEnd","EVIDENCE killAdvancement","EVIDENCE credits"]);
  const bytesOut=Buffer.from(prefix+row()+(defect==="unterminated"?"":"\n"));
  const cut=Buffer.byteLength(prefix)+70000;
  if(defect==="encoding") bytesOut[cut]=255;
  fs.writeFileSync(path.join(s.dir,"stdout.bin"),bytesOut);
  const helper=path.join(s.dir,"source.mjs");
  fs.writeFileSync(helper,[
    "import fs from 'node:fs';",
    "if(process.argv[2]==='paper'){",
    " console.log('Done (1.0s)! For help');setInterval(()=>{},1000);",
    "} else {",
    " const src=fs.readFileSync('stdout.bin'), cut="+cut+";",
    " await new Promise(ok=>process.stdout.write(src.subarray(0,cut),ok));",
    " await new Promise(ok=>setTimeout(ok,35));",
    " process.stdout.write(src.subarray(cut));",
    " await new Promise(ok=>process.stdout.write('',ok));",
    " process.exit(0);",
    "}"
  ].join("\n"));
  const plan=Object.fromEntries(["paper","bot"].map(key=>[key,{file:process.execPath,args:[helper,key],cwd:s.dir,env:childEnv()}]));
  const code=await supervise(s.dir,plan,7000,{archiveDir:s.archiveDir,pulseMs:60,bootMs:3000,graceMs:300,print:()=>{}});
  assert.equal(code,defect?3:0);
  assert.ok(fs.readFileSync(path.join(s.dir,"bot.log")).equals(bytesOut));
  const local=recover(s.local),mirror=recover(s.mirror);
  assert.deepEqual(local.state,mirror.state);
  assert.equal(local.integrity,"ok");
  assert.equal(local.state.captureError??null,defect);
  assert.equal(local.state.close.matched,!defect);
  assert.equal(local.outcome,defect?"unknown":"verified_credits");
  assert.equal(local.verifiedClear,!defect);
  assert.ok(!read(s.mirror,"events.jsonl").includes("🛰"));
});

test("replay does not promote contradictory or incomplete report fields under an incorrect matched seal",t=>{
  for(const mutate of [
    x=>{delete x.proof.wentToEnd;}, x=>{x.proof.wentToEnd=false;},
    x=>{x.proof.hard=false;}, x=>{x.proof.invalid="other";},
    x=>{x.proof.killAdvancement=false;}, x=>{x.proof.credits=false;},
    x=>{x.proof.deaths=1;}, x=>{x.finalPhase="dragon";}, x=>{x.runId+="1";}
  ]) {
    const s=setup(t),j=openJournal(s.dir,{budgetMs:7000});
    const {record}=report("credits");
    mutate(record);
    for(const role of ["paper","bot"]) j.record("process",{role});
    for(const x of [...preface,"EVIDENCE wentToEnd","EVIDENCE killAdvancement","EVIDENCE credits",
      "RESULT "+JSON.stringify(record)]) j.line(stamp+x);
    j.record("exit",{role:"bot",code:0});j.record("exit",{role:"paper",code:143});
    j.close({code:0,reason:"bot.closed",result:"credits",matched:true});
    const r=recover(s.local);
    assert.equal(r.integrity,"ok");assert.equal(r.outcome,"unknown");assert.equal(r.verifiedClear,false);
    assert.ok(!read(s.local,"events.jsonl").includes(trialId));
  }
});

test("death and timeout require a consistent terminal summary, not all three proofs",t=>{
  for(const result of ["death","timeout"]) for(const other of [null,result,"incorrect"]) {
    for(const n of [0,1,2]) {
      const s=setup(t),j=openJournal(s.dir,{budgetMs:7000});
      for(const role of ["paper","bot"]) j.record("process",{role});
      for(const x of [...preface,...["EVIDENCE wentToEnd","EVIDENCE killAdvancement"].slice(0,n)]) j.line(stamp+x);
      if(result==="death") j.line(stamp+"INVALID death");
      if(other) {
        const {record}=report(other===result?result:result==="death"?"credits":"death");
        j.line(stamp+"RESULT "+JSON.stringify(record));
      }
      j.record("exit",{role:"bot",code:2});j.record("exit",{role:"paper",code:143});
      j.close({code:2,reason:"bot.closed",result,matched:true});
      const r=recover(s.local);
      assert.equal(r.integrity,"ok");assert.equal(r.verifiedClear,false);
      assert.equal(r.outcome,other===result?result:"unknown");
    }
  }
});


function clientFailure(t,reason,clientStart,elapsedMs=18000,login=false) {
  const s=setup(t),j=openJournal(s.dir,{budgetMs:1200000});
  for (const role of ["paper","bot"]) j.record("process",{role});
  const first=preface[0].replace("maxMs=7000","maxMs=1200000");
  const {record}=report(reason,{clientStart,elapsedMs});
  save(s.dir,record);
  const rows=[first,...(login?[preface[1]]:[]),"RESULT "+JSON.stringify(record)];
  for(const x of rows) j.line(stamp+x);
  for (const [role,code] of [["bot",2],["paper",143]])j.record("exit",{role,code});
  const pairing=matchResult(s.dir,lines(rows),false);
  assert.deepEqual(pairing,{result:"error",matched:true});
  j.close({code:2,reason:"bot.closed",...pairing});
  const r=recover(s.local);
  assert.equal(r.integrity,"ok");assert.equal(r.checkpoint,"current");
  assert.equal(r.outcome,"error");assert.equal(r.verifiedClear,false);
  for(const text of [read(s.local,"events.jsonl"),read(s.local,"latest.json"),JSON.stringify(r)])
    assert.ok(!text.includes("PRIVATE_MARKER"));
  return r.state.observedResult.failure;
}

test("client fault projection keeps error outcome for transport, kick, disconnect and unexpected failures",t=>{
  for(const [reason,code,cause] of [
    ["error","ECONNREFUSED","refused"],["error","ECONNRESET","reset"],["error","ETIMEDOUT","transport_timeout"],
    ["kicked",null,"kicked"],["disconnected",null,"ended"],["run error",null,"run_exception"],
    ["error","PRIVATE_MARKER","client_exception"]]) {
    const f=clientFailure(t,reason,{login:true,spawn:false,code,extra:"PRIVATE_MARKER"});
    assert.deepEqual(f,{cause,login:true,spawn:false,age:"10_29s"});
  }
  assert.equal(clientFailure(t,"error",undefined),undefined); // Legacy projection.
  assert.equal(clientFailure(t,"error",{login:"PRIVATE_MARKER",spawn:false}),undefined);
});

test("only explicit pre-spawn timeout after 60s is labelled spawn_timeout",t=>{
  const before={login:true,spawn:false,code:null};
  for(const ms of [0,9999,10000,29999,30000,59999])
    assert.equal(clientFailure(t,"spawn timeout",before,ms).cause,"unknown");
  assert.deepEqual(clientFailure(t,"spawn timeout",before,60000),
    {cause:"spawn_timeout",login:true,spawn:false,age:"60s_plus"});
  assert.equal(clientFailure(t,"spawn timeout",{...before,spawn:true},65000).cause,"unknown");
  assert.equal(clientFailure(t,"error",before,60000).cause,"client_exception");
  assert.equal(clientFailure(t,"disconnected",before,60000).cause,"ended");
  assert.equal(clientFailure(t,"spawn timeout",before,65000,true),undefined);
});

test("chunk wait rejection is not a spawn timeout or setup exception",t=>{
  for (const [stage,cause] of [["chunks","chunk_wait"],["setup","setup_exception"],["running","run_exception"]]) {
    const trace={stage,login:true,spawn:true,code:null};
    assert.equal(clientFailure(t,"run error",trace,11000,true).cause,cause);
    assert.equal(clientFailure(t,"run error",trace,11000,false).cause,"run_exception");
    assert.equal(clientFailure(t,"error",trace,11000,true).cause,"client_exception");
    assert.equal(clientFailure(t,"run error",{...trace,code:"ECONNRESET"},11000,true).cause,"reset");
  }
});

// The projection is optional; no string from a loose log line is evidence.
const stall={ore:"seen",smelt:"not_tried",nav:"blocked",guard:"recover",food:"none",
  action:"mine",repeat:"4_15"};
function diagnosis(t,{reason="timeout",value=stall,fatal,alterSeal,alterFile}={}) {
  const s=setup(t),j=openJournal(s.dir,{budgetMs:7000});
  const {record,text}=report(reason,{stall:value,fatal});
  const code=reason==="credits"?0:2;
  for(const role of ["paper","bot"]) j.record("process",{role});
  j.line(stamp+"DIAG=gained,gain,moved,none,none,mine,16_plus");
  for(const row of text.trimEnd().split("\n")) j.line(row);
  save(s.dir,alterFile?alterFile(record):record);
  const sealed=matchResult(s.dir,text,evidence(text));
  assert.equal(recover(s.local).fatal,undefined);
  assert.equal(recover(s.local).diagnostic,undefined);
  j.record("exit",{role:"bot",code});j.record("exit",{role:"paper",code:143});
  j.close({code,reason:"bot.closed",...(alterSeal?alterSeal(sealed):sealed)});
  return {s,r:recover(s.local)};
}

test("D3 timeout-only projection requires both matching copies and intact CLI recovery",t=>{
  const {s,r}=diagnosis(t);
  assert.equal(r.outcome,"timeout");assert.equal(r.verifiedClear,false);
  assert.deepEqual(r.diagnostic,stall);
  const cliRead=spawnSync(process.execPath,[cli,s.local],{env:childEnv(),encoding:"utf8"});
  assert.equal(cliRead.status,0);assert.deepEqual(JSON.parse(cliRead.stdout).diagnostic,stall);
  assert.doesNotMatch(cliRead.stdout,/PRIVATE|DIAG=/);
  fs.appendFileSync(path.join(s.local,"events.jsonl"),"{");
  const torn=recover(s.local);
  assert.equal(torn.integrity,"torn_tail");assert.equal(torn.diagnostic,undefined);
});

test("D3 untrusted or mismatched diagnostics cannot ride a clean timeout or change its result",t=>{
  for(const value of [null,false,"DIAG=PRIVATE",{...stall,ore:["gained"]},{...stall,nav:undefined},
      {...stall,repeat:"16_plus\nPRIVATE"},{...stall,extra:"PRIVATE"}]) {
    const {s,r}=diagnosis(t,{value});
    assert.equal(r.outcome,"timeout");assert.equal(r.diagnostic,undefined);
    assert.equal(r.state.observedResult.stall,undefined);
    assert.doesNotMatch(read(s.local,"events.jsonl"),/PRIVATE|DIAG=/);
  }
  for(const change of [undefined,{...stall,ore:"gained"},{...stall,food:"PRIVATE"}]) {
    const {r}=diagnosis(t,{alterSeal:row=>({...row,stall:change})});
    assert.equal(r.outcome,"timeout");assert.equal(r.diagnostic,undefined);
  }
});

test("D3 mismatched full result, errors, death and credits cannot emit timeout telemetry",t=>{
  const conflict=diagnosis(t,{alterFile:row=>({...row,stall:{...stall,ore:"gained"}})});
  assert.equal(conflict.r.outcome,"unknown");assert.equal(conflict.r.diagnostic,undefined);
  for(const reason of ["credits","death","error","interrupted"]) {
    const {r}=diagnosis(t,{reason});
    assert.equal(r.outcome,reason==="credits"?"verified_credits":reason);
    assert.equal(r.diagnostic,undefined);
    assert.equal(r.state.observedResult.stall,undefined);
    assert.equal(r.state.close.stall,undefined);
  }
});

import {EventEmitter} from "node:events";
import {observeFatal,observeTurns,markTurn} from "./src/hardcore-stall.js";
const loss={cause:"lava",last:"mine",pending:"move"};
const key=value=>({type:"compound",value:{translate:{type:"string",value},with:["PRIVATE"]}});
function sample() {
  const b=new EventEmitter(), c=b._client=new EventEmitter();
  b.entity={id:7,position:{floored:()=>({x:0,y:0,z:0,equals:()=>true})}};
  b.inventory={items:()=>[]};
  const t=observeTurns(b,{data:{recoveries:0,rescues:0,forages:0,meals:0,improvements:0},
    status:()=>({needsFood:true,foodPoints:0,stalledSteps:0})});
  const read=observeFatal(b,t.recent);
  c.emit("login",{entityId:7});
  t.begin();markTurn(b,"mine","PRIVATE");t.complete(false);t.begin();markTurn(b,"move","PRIVATE");
  return {b,c,t,read,packet:(message,playerId=7)=>c.emit("death_combat_event",{playerId,message})};
}
test("FATAL own translation only, no guesses from context or arguments",()=>{
  for(const payload of [undefined,key("death.attack.new"),key("death.attack.lava\nPRIVATE"),
    {type:"string",value:"death.attack.lava"},{type:"compound",value:{with:[key("death.attack.lava")]}}]) {
    const {b,packet,read}=sample();
    packet(key("death.attack.lava"),9);packet(payload);b.emit("death");
    assert.deepEqual(read(),{...loss,cause:"unknown"});
  }
  const {packet,read}=sample();packet(key("death.attack.lava"));assert.deepEqual(read(),loss);
  packet(key("death.attack.fall"));assert.equal(read().cause,"unknown");
});
test("FATAL death without combat packet freezes the last and unfinished actions",()=>{
  const {c,t,b,packet,read}=sample();packet(key("death.attack.lava"),8);
  c.emit("update_health",{health:0});t.complete(true);b.emit("death");
  assert.deepEqual(read(),{...loss,cause:"unknown"});
  packet(key("death.attack.lava"));assert.deepEqual(read(),loss);
});
test("FATAL projection needs a verified death and identical summaries",t=>{
  for(const reason of ["death","credits","error","timeout","interrupted"]) {
    const {s,r}=diagnosis(t,{reason,fatal:loss});
    assert.deepEqual(r.fatal,reason==="death"?loss:undefined);
    assert.doesNotMatch(read(s.local,"events.jsonl"),/PRIVATE/);
    fs.appendFileSync(path.join(s.local,"events.jsonl"),"{");
    assert.equal(recover(s.local).fatal,undefined);
    assert.equal(recover(s.local).outcome,"unknown");
  }
  for(const fatal of [undefined,{...loss,last:"PRIVATE"},{...loss,extra:1},{...loss,cause:["lava"]}]) {
    const {r}=diagnosis(t,{reason:"death",fatal});
    assert.equal(r.outcome,"death");assert.equal(r.fatal,undefined);
  }
  for(const k of ["alterFile","alterSeal"]) {
    const {r}=diagnosis(t,{reason:"death",fatal:loss,[k]:x=>({...x,fatal:{...loss,cause:"fall"}})});
    assert.equal(r.outcome,k==="alterFile"?"unknown":"death");assert.equal(r.fatal,undefined);
  }
});

test("FATAL no death from missing identity, malformed health, late or premature INVALID, or contradictory credits",async t=>{
  const {observeRun}=await import("./src/hardcore-evidence.js");
  const b=new EventEmitter(), c=b._client=new EventEmitter();c.write=()=>{};
  const p=observeRun(b);c.emit("death_combat_event",{});c.emit("update_health",{health:null});
  assert.equal(p.deaths,0);
  for(const kind of ["early","late","credits","twice"]) {
    const s=setup(t),j=openJournal(s.dir,{budgetMs:7000}),{record:r}=report("death",{fatal:loss});
    for(const role of ["paper","bot"]) j.record("process",{role});
    if(kind==="credits")r.proof.credits=true;
    const rows=[...preface,"RESULT "+JSON.stringify(r)];
    rows.splice(kind==="early"?1:kind==="late"?4:3,0,"INVALID death");
    if(kind==="twice")rows.splice(3,0,"INVALID death");
    for(const row of rows)j.line(stamp+row);
    save(s.dir,r);const end=matchResult(s.dir,lines(rows),false);
    j.record("exit",{role:"bot",code:2});j.record("exit",{role:"paper",code:143});
    j.close({code:2,reason:"bot.closed",...end});
    const result=recover(s.local);
    assert.ok(["unknown","invalid"].includes(result.outcome));
    assert.equal(result.fatal,undefined);
  }
});

const guardBase={cause:"attack",last:"guard",pending:"none"};
function guardSample() {
  const b=new EventEmitter(), c=b._client=new EventEmitter();
  b.entity={id:7,position:{floored:()=>({x:0,y:0,z:0,equals:()=>true})}};
  b.inventory={items:()=>[]};
  const data={recoveries:0,rescues:0,forages:0,meals:0,improvements:0};
  const status={emergency:null,needsFood:false,foodPoints:0,stalledSteps:0};
  const t=observeTurns(b,{data,status:()=>status}), read=observeFatal(b,t.recent);
  c.emit("login",{entityId:7});
  const packet=(value="death.attack.mob",playerId=7)=>c.emit("death_combat_event",{playerId,message:key(value)});
  return {c,t,data,status,read,packet};
}

test("FATAL guard context belongs only to the last completed intervention, before first death signal",()=>{
  for (const [guard,recoveries,rescues,before,after] of [
    ["recovery",1,0,null,null], ["emergency",0,1,null,"PRIVATE"], ["emergency",0,0,"PRIVATE","PRIVATE"],
    ["unknown",0,0,null,null], ["unknown",1,1,null,"PRIVATE"], ["unknown",1,0,null,undefined],
    ["unknown",0,0,null,"PRIVATE"], ["unknown",2,0,null,null], ["unknown",0,1,null,null]]) {
    const {c,t,data,status,packet,read}=guardSample();
    t.begin();data.recoveries++;t.complete(true); // previous turn must not leak
    status.emergency=before;t.begin();status.emergency=after;
    data.recoveries+=recoveries;data.rescues+=rescues;t.complete(true);
    c.emit("update_health",{health:0});t.begin();t.complete(false);packet();
    assert.deepEqual(read(),{...guardBase,guard});
  }
});

test("FATAL no guard tag for unfinished turn, other cause, missing, foreign or conflicting packets",()=>{
  for (const mode of ["active","foreign","unknown","other","missing","duplicate","food"]) {
    const {c,t,data,packet,read}=guardSample();
    t.begin();data.recoveries++;
    if (mode==="food") data.meals++;
    t.complete(true);
    if (mode==="active") t.begin();
    if (mode!=="missing") packet(mode==="other"?"death.attack.arrow":
      mode==="unknown"?"death.attack.PRIVATE":"death.attack.mob",mode==="foreign"?8:7);
    if (mode==="duplicate") packet("death.attack.fall");
    c.emit("update_health",{health:0});
    assert.equal(read().guard,undefined);
    assert.doesNotMatch(JSON.stringify(read()),/PRIVATE/);
  }
});

test("FATAL optional guard tag is closed, allowlisted and backwards compatible",t=>{
  for (const guard of ["emergency","recovery","unknown",undefined]) {
    const fatal=guard?{...guardBase,guard}:guardBase;
    const {r,s}=diagnosis(t,{reason:"death",fatal});
    assert.deepEqual(r.fatal,fatal);
    fs.appendFileSync(path.join(s.local,"events.jsonl"),"{");
    assert.equal(recover(s.local).fatal,undefined);
  }
  const fatal={...guardBase,guard:"recovery"};
  for(const reason of ["timeout","interrupted","credits","error"])
    assert.equal(diagnosis(t,{reason,fatal}).r.fatal,undefined);
  for(const change of [{cause:"unknown"},{cause:"projectile"},{pending:"mine"},{last:"move"},
    {guard:"recovery\nPRIVATE"},{guard:["recovery"]},{guard:null},{extra:"PRIVATE"}]) {
    const {r,s}=diagnosis(t,{reason:"death",fatal:{...fatal,...change}});
    assert.equal(r.outcome,"death");assert.equal(r.fatal,undefined);
    assert.doesNotMatch(read(s.local,"events.jsonl"),/PRIVATE/);
  }
  for(const k of ["alterFile","alterSeal"]) {
    const {r}=diagnosis(t,{reason:"death",fatal,[k]:x=>({...x,fatal:{...fatal,guard:"emergency"}})});
    assert.equal(r.outcome,k==="alterFile"?"unknown":"death");assert.equal(r.fatal,undefined);
  }
});

test("D8 closed timeout only: repeated craft branch and delta must match, or neither is published",t=>{
  const value={...stall,action:"craft",repeat:"16_plus",branch:"station",craft:"pre"};
  const {r,s}=diagnosis(t,{value});
  assert.deepEqual(r.diagnostic,value);
  fs.appendFileSync(path.join(s.local,"events.jsonl"),"{");
  assert.equal(recover(s.local).diagnostic,undefined);
  for (const reason of ["death","interrupted","credits","error"])
    assert.equal(diagnosis(t,{value,reason}).r.diagnostic,undefined);
  for (const k of ["alterFile","alterSeal"]) {
    const {r}=diagnosis(t,{value,[k]:x=>({...x,stall:{...value,craft:"delta"}})});
    assert.equal(r.outcome,k==="alterFile"?"unknown":"timeout");
    assert.equal(r.diagnostic,undefined);
  }
  for (const change of [{action:"mine"},{repeat:"4_15"},{branch:undefined},{craft:undefined},
    {branch:["metal"]},{craft:null},{extra:"PRIVATE"},{branch:"PRIVATE"},{craft:"pre\nPRIVATE"}]) {
    const {r,s}=diagnosis(t,{value:{...value,...change}});
    assert.equal(r.outcome,"timeout");assert.equal(r.diagnostic,undefined);
    assert.doesNotMatch(read(s.local,"events.jsonl"),/PRIVATE/);
  }
});

test("FATAL local response samples only the first signal, not the last guard turn or teardown",()=>{
  for (const [mode,local] of Object.entries({
    forward:"input",jump:"input",brace:"input",released:"released",
    lost:"unknown",swap:"unknown",noSlots:"unknown",sameType:"input",
    again:"unknown",stopped:"unknown",stale:"unknown",idle:"unknown",
    residual:"unknown",malformed:"unknown",missing:"unknown",throws:"unknown"
  })) for (const first of ["health","packet","death"]) {
    const b=new EventEmitter(), c=b._client=new EventEmitter();
    b.entity={id:7,position:{floored:()=>({x:0,y:0,z:0,equals:()=>true})}};
    b.inventory={items:()=>[]}; b.controlState={forward:true,jump:false};
    const g={running:true,dead:false,emergency:"PRIVATE",data:{recoveries:0,rescues:1,forages:0,meals:0,improvements:0},
      status:()=>({emergency:g.emergency,needsFood:false,foodPoints:0,stalledSteps:0})};
    const t=observeTurns(b,g), read=observeFatal(b,t.recent);
    const packet=()=>c.emit("death_combat_event",{playerId:7,message:key("death.attack.mob")});
    c.emit("login",{entityId:7}); t.begin(); t.complete(true);
    b.controlState={forward:["forward","again","stopped","residual"].includes(mode),jump:mode==="jump"};
    if (["brace","stale","lost","swap","noSlots","sameType"].includes(mode)) {
      g.shieldRaised=true; b.usingHeldItem=mode!=="stale";
      if (mode!=="noSlots") b.inventory.slots={45:{name:"shield"}};
      if (mode==="lost") b.inventory.slots[45]=null;
      if (mode==="swap") b.inventory.slots[45]={name:"PRIVATE"};
      if (mode==="sameType") b.inventory.slots[45]={name:"shield"};
    }
    if (["released","residual"].includes(mode)) g.emergency=null;
    if (mode==="again") g.data.rescues++;
    if (mode==="stopped") g.running=false;
    if (mode==="malformed") b.controlState.forward="PRIVATE";
    if (mode==="missing") b.controlState=undefined;
    if (mode==="throws") Object.defineProperty(b.controlState,"jump",{get(){throw Error("PRIVATE");}});
    if (first==="packet") packet();
    else if (first==="health") c.emit("update_health",{health:0});
    else b.emit("death");
    g.dead=true;g.running=false;g.emergency=null;b.controlState={forward:false,jump:false};
    if (first!=="packet") packet();
    assert.deepEqual(read(),{...guardBase,guard:"emergency",local});
  }
});

test("FATAL local tag requires exact, matched, sealed emergency evidence",t=>{
  for (const local of ["input","released","unknown"]) {
    const fatal={...guardBase,guard:"emergency",local};
    const {r,s}=diagnosis(t,{reason:"death",fatal});
    assert.deepEqual(r.fatal,fatal);
    fs.appendFileSync(path.join(s.local,"events.jsonl"),"{");
    assert.equal(recover(s.local).fatal,undefined);
  }
  const fatal={...guardBase,guard:"emergency",local:"input"};
  for(const reason of ["timeout","interrupted","credits","error"])
    assert.equal(diagnosis(t,{reason,fatal}).r.fatal,undefined);
  for(const change of [{cause:"unknown"},{cause:"projectile"},{pending:"mine"},{last:"move"},
    {guard:"recovery"},{guard:"unknown"},{guard:undefined},{local:["input"]},{local:"input\nPRIVATE"},
    {local:null},{extra:"PRIVATE"}]) {
    const {r,s}=diagnosis(t,{reason:"death",fatal:{...fatal,...change}});
    assert.equal(r.outcome,"death");assert.equal(r.fatal,undefined);
    assert.doesNotMatch(read(s.local,"events.jsonl"),/PRIVATE/);
  }
  for(const k of ["alterFile","alterSeal"]) {
    const {r}=diagnosis(t,{reason:"death",fatal,[k]:x=>({...x,fatal:{...fatal,local:"released"}})});
    assert.equal(r.outcome,k==="alterFile"?"unknown":"death");assert.equal(r.fatal,undefined);
  }
});
