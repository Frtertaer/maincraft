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

for(const mode of ["credits","death","timeout","interrupted","error","bot_lost","missing_report","paper_lost","storage_lost"]) {
  test("foreground runner + local replay + mirror: "+mode,async t=>{
    const s=setup(t),x=report(mode==="missing_report"?"credits":mode);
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
      "  process.stdout.write("+JSON.stringify(x.text)+");",
      "  setTimeout(()=>process.exit(['credits','missing_report'].includes(mode)?0:2),80);",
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
    } else if(mode==="missing_report") {
      assert.equal(a.outcome,"unknown");assert.equal(code,3);
    } else if(mode==="paper_lost") {
      assert.equal(a.outcome,"infrastructure_error");assert.equal(a.state.paperExit,41);
    } else if(mode==="storage_lost") {
      assert.ok(broken);assert.equal(a.outcome,"infrastructure_error");assert.equal(code,1);
      assert.equal(b.outcome,"unknown");
    } else assert.equal(a.outcome,mode==="credits"?"verified_credits":mode);
  });
}
