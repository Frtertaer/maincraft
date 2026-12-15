/** Real Node child lifecycle; no Paper, network, or Minecraft processes. */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
import { options,settings,commands,checkNode,checkEula,checkJar,childEnv,evidence,snapshot,supervise } from "./run-hardcore.mjs";

const base=path.dirname(fileURLToPath(import.meta.url));
function temp(t,under=tmpdir()) {
  const d=fs.mkdtempSync(path.join(under,"Trial тест & space-"));
  t.after(()=>fs.rmSync(d,{recursive:true,force:true}));
  return d;
}
function args(dir) {
  return ["--java",path.join(dir,"jdk 21","java.exe"),"--paper",path.join(dir,"paper.jar"),
    "--mojang",path.join(dir,"server.jar"),"--eula",path.join(dir,"eula.txt")];
}
const blockProof={hard:true,hardcore:true,survival:true,deaths:0,commandsBlocked:0,invalid:null,
  wentToEnd:false,killAdvancement:false,credits:false};
const proof={...blockProof,wentToEnd:true,killAdvancement:true,credits:true};
const stamp="[2026-01-01T10:00:00.000Z] ";
const trialId="2026-01-01T10-00-00-000Z-900";
const report={runId:trialId,reason:"credits",clear:true,deaths:0,finalPhase:"clear",proof};
const valid=["HARDCORE_START "+trialId+" port=25579 maxMs=7000","LOGIN "+JSON.stringify(blockProof)+" version=1.21.1 dim=overworld",
  'SPAWN {"dim":"overworld","items":{},"hp":20,"food":20}',
  "EVIDENCE wentToEnd","EVIDENCE killAdvancement","EVIDENCE credits",
  "RESULT "+JSON.stringify(report)].map(l=>stamp+l+"\n").join("");

test("no seed, command, port injection, relative path or externally bound address option",t=>{
  const dir=temp(t),a=args(dir);
  const opt=options(a);
  assert.equal(opt.port,25579);assert.equal(opt.budgetMs,7200000);
  for(const other of [["--seed","123"],["--port","80"],["--port","25579\nonline-mode=true"],
    ["--host","0.0.0.0"],["--minutes","-1"],["--command","help"],["--java","java.exe"]])
    assert.throws(()=>options([...a,...other]));
  const cfg=settings(opt.port);
  for(const line of ["server-ip=127.0.0.1","server-port=25579","hardcore=true","difficulty=hard",
    "gamemode=survival","force-gamemode=true","level-seed=","enable-rcon=false","enable-query=false",
    "enable-command-block=false","max-players=1"]) assert.ok(cfg.split("\n").includes(line));
  const cmd=commands(dir,opt);
  assert.equal(cmd.paper.file,opt.java);
  assert.deepEqual(cmd.paper.args.slice(-3),["-jar",path.join(dir,"paper.jar"),"--nogui"]);
  assert.equal(cmd.bot.file,process.execPath);
  assert.equal(cmd.bot.env.MC_PORT,"25579");assert.equal(cmd.bot.env.CLEAR_MAX_MS,"7200000");
  assert.deepEqual(childEnv({TEMP:"a",SystemRoot:"b",NODE_OPTIONS:"x",JAVA_TOOL_OPTIONS:"x",
    API_TOKEN:"fake",MC_HOST:"invalid",HARDCORE_MEMORY_DIR:"other"}),{TEMP:"a",SystemRoot:"b"});
});

test("no acceptance by default: reject wrong JARs, empty, negative and ambiguous EULA markers",t=>{
  const dir=temp(t),file=path.join(dir,"marker.txt");
  for(const value of ["","eula=false","eula=false\neula=true","eula=true\nother=secret"]) {
    fs.writeFileSync(file,value);assert.throws(()=>checkEula(file));
  }
  fs.writeFileSync(file,"\uFEFF# already accepted by owner\r\neula=true\r\n");checkEula(file);
  for(const name of ["paper","mojang"]) assert.throws(()=>checkJar(file,name),/SHA-256/);
});

test("actual JS snapshot has all local imports, resolved runtime modules and matching hashes",async t=>{
  checkNode();
  const dir=temp(t,base);snapshot(dir);
  const rows=fs.readFileSync(path.join(dir,"bot-source.sha256"),"utf8").trim().split("\n");
  assert.ok(rows.length>=19);
  for (const extra of ["hardcore-pathfinder.cjs","hardcore-pathfinder.LICENSE",
    "hardcore-digging.cjs","hardcore-digging.LICENSE"]) {
    assert.ok(rows.some(row=>row.endsWith("  client/src/"+extra)),extra);
    assert.deepEqual(fs.readFileSync(path.join(dir,"client","src",extra)),fs.readFileSync(path.join(base,"src",extra)));
  }
  const exact=await import(pathToFileURL(path.join(dir,"client","src","hardcore-pathfinder.cjs")));
  assert.equal(typeof exact.default.pathfinder,"function");
  const dig=await import(pathToFileURL(path.join(dir,"client","src","hardcore-digging.cjs")));
  assert.equal(typeof dig.default,"function");
  assert.equal(typeof dig.default.createDigLease,"function");
  assert.equal(typeof dig.default.retireDigLease,"function");
  for(const row of rows) {
    const [sha,name]=row.split("  "), file=path.join(dir,name);
    assert.equal(createHash("sha256").update(fs.readFileSync(file)).digest("hex"),sha);
    if(!name.endsWith(".js")) continue;
    const source=fs.readFileSync(file,"utf8");
    for(const result of source.matchAll(/["'](\.\/[a-zA-Z0-9._-]+\.(?:cjs|js))["']/g))
      assert.ok(fs.existsSync(path.resolve(path.dirname(file),result[1])),result[1]);
    if(name.endsWith("/clear-run.js")) {
      assert.match(source,/host:\s*"127\.0\.0\.1"/);
      assert.match(source,/respawn:\s*false/);
      assert.match(source,/import nativeDig from "\.\/hardcore-digging\.cjs"/);
      assert.match(source,/plugins:\s*\{digging:nativeDig\}/);
    } else await import(pathToFileURL(file));
  }
  assert.ok(!fs.existsSync(path.join(dir,"client","src","index.js")));
  assert.ok(!fs.existsSync(path.join(dir,"client","src","hardcore-dig-fixture.mjs")));
  assert.ok(!fs.existsSync(path.join(dir,"client","config.json")));
  assert.throws(()=>snapshot(dir)); // never overwrite
});

test("ordered evidence for one matching run; malformed/partial reports cannot award credits",()=>{
  assert.equal(evidence(valid),true);
  for(const v of ["",valid+valid,valid.replace("EVIDENCE credits","other"),
    valid.replace("HARDCORE_START "+trialId,"HARDCORE_START old"),
    valid.trimEnd(),valid.replace("SPAWN ","NO_SPAWN "),valid.replace('"items":{}','"items":{"diamond":1}'),
    valid.replace("EVIDENCE wentToEnd","INVALID death"),valid.replaceAll('"commandsBlocked":0','"commandsBlocked":1'),
    valid.replaceAll('"hard":true','"hard":false'),valid.replace('"finalPhase":"clear"','"finalPhase":"diamond"')])
    assert.equal(evidence(v),false);
});

function trial(t,mode) {
  const dir=temp(t);
  const script=path.join(dir,"fake workload.mjs");
  const source=[
    "import * as fs from 'node:fs';",
    "const [role,mode]=process.argv.slice(2);",
    "if(role==='paper'){",
    "  if(mode==='bootfail') process.exit(17);",
    "  if(mode!=='bootwait') process.stdout.write('Done (1.0s)! For help, type help\\n');",
    "  if(mode==='paperlost') setTimeout(()=>process.exit(41),350);",
    "} else {",
    "  console.log('[2026-01-01T10:00:00.000Z] step=12 phase=iron ok=true XYZ_PRIVATE');",
    "  if(mode==='error') process.exit(9);",
    "  if(mode==='clean'){",
    "    fs.mkdirSync('logs');",
    "    fs.writeFileSync('logs/hardcore-"+trialId+".json',"+JSON.stringify(JSON.stringify(report))+");",
    "    console.log("+JSON.stringify(valid)+");",
    "  }",
    "  if(mode==='clean'||mode==='falseWin') setTimeout(()=>process.exit(0),100);",
    "}",
    "setInterval(()=>{},1000);"
  ].join("\n");
  fs.writeFileSync(script,source);
  const plan=Object.fromEntries(["paper","bot"].map(key=>[key,{file:process.execPath,args:[script,key,mode],cwd:dir,env:childEnv()}]));
  const read=n=>fs.readFileSync(path.join(dir,n),"utf8");
  const pulseMs=20;
  const start=()=>supervise(dir,plan,mode==="deadline"?125:5000,{
    pulseMs,bootMs:mode==="bootwait"?175:3500,graceMs:250,
    print:msg=>{
      if(mode==="stop" && msg.includes("heartbeat stage=trial")) fs.writeFileSync(path.join(dir,"STOP_TRIAL"),"");
    }});
  return {dir,read,start};
}

for (const [mode,code] of [["clean",0],["falseWin",3],["error",9],["bootfail",1],["bootwait",1],
  ["stop",2],["deadline",2],["paperlost",1]]) test("synthetic child lifecycle: "+mode,async t=>{
  const {dir,read,start}=trial(t,mode);
  const listeners=process.listenerCount("SIGINT");
  assert.equal(await start(),code);
  assert.equal(process.listenerCount("SIGINT"),listeners);
  const log=read("harness.log");
  assert.match(log,/heartbeat stage=boot/);
  assert.ok(!log.includes("XYZ_PRIVATE"));
  assert.ok(log.includes("verified_clear="+(code===0)));
  assert.equal(+read("harness.exit"),code);
  assert.ok(Number.isInteger(+read("paper.exit")));
  if(mode.startsWith("boot")) {
    assert.ok(!fs.existsSync(path.join(dir,"bot.log")));return;
  }
  assert.match(log,/heartbeat stage=trial/);
  assert.equal(log.split("bot.start").length,2);
  assert.ok(Number.isInteger(+read("bot.exit")));
  if(mode==="paperlost") assert.equal(+read("paper.exit"),41);
  if(mode==="stop") assert.match(log,/reason=stop.request/);
});


test("preexisting user stop marker: start neither process",async t=>{
  const {dir,read,start}=trial(t,"stop");
  fs.writeFileSync(path.join(dir,"STOP_TRIAL"),"");
  assert.equal(await start(),2);
  assert.doesNotMatch(read("harness.log"),/(paper|bot)\.start/);
  assert.equal(fs.existsSync(path.join(dir,"bot.exit")),false);
  assert.equal(fs.existsSync(path.join(dir,"paper.exit")),false);
});

test("no wait fabricated for a nonexistent executable",async t=>{
  const dir=temp(t);
  const plan={paper:{file:path.join(dir,"missing executable"),args:[],cwd:dir,env:childEnv()}};
  assert.equal(await supervise(dir,plan,500,{print:()=>{},bootMs:1000,graceMs:100}),1);
  assert.equal(fs.existsSync(path.join(dir,"paper.exit")),false);
  assert.equal(fs.existsSync(path.join(dir,"bot.log")),false);
});
