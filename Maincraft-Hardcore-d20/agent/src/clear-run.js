/**
 * Local, one-life survival trial on clean Paper 1.21.1.
 * MC_PORT=25579 CLEAR_MAX_MS=7200000 node src/clear-run.js
 * No remote services, no vision/LLM credentials, no seed or server file reads.
 */
import fs from "node:fs";
import { markTurn, observeTurns, observeFatal } from "./hardcore-stall.js";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import mineflayer from "mineflayer";
import nativeDig from "./hardcore-digging.cjs";
import pkgPathfinder from "./hardcore-pathfinder.cjs";
import pkgCollect from "mineflayer-collectblock";
import pkgTool from "mineflayer-tool";
import minecraftData from "minecraft-data";
import { setupMovements } from "./actions.js";
import { CombatReflex, observeMobDamage } from "./combat-reflex.js";
import { progressionStep, detectPhase, countItem, PHASES } from "./progression.js";
import { observeMiningTags } from "./hardcore-mining.js";
import { HardcoreSurvival } from "./hardcore-survival.js";
import { observeLanding, observeClientStart, observeRun, verifiedClear, observeEncounters } from "./hardcore-evidence.js";

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../logs");
fs.mkdirSync(dir, {recursive:true});
const runId = new Date().toISOString().replace(/[:.]/g, "-") + "-" + process.pid;
const logPath = path.join(dir, "hardcore-" + runId + ".log");
const resultPath = path.join(dir, "hardcore-" + runId + ".json");
const log = (...args) => {
  const line = "[" + new Date().toISOString() + "] " + args.join(" ");
  console.log(line);
  fs.appendFileSync(logPath, line + "\n");
};
function inventorySnapshot(bot) {
  return {
    items: Object.fromEntries([...new Set(bot.inventory.items().map(i => i.name))]
      .sort().map(name => [name, countItem(bot, i => i.name === name)])),
    dim: bot.game?.dimension, hp: bot.health, food: bot.food,
    pos: bot.entity?.position?.floored().toString()
  };
}
async function main() {
  const portalMetal = process.env.MC_DIAGNOSTIC_PORTAL_METAL==="1";
  const maxMs = Number(process.env.CLEAR_MAX_MS || 7200000);
  const port = Number(process.env.MC_PORT || 25579);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535 ||
      !Number.isSafeInteger(maxMs) || maxMs < 1000 || maxMs > 2147483647)
    throw Error("Invalid MC_PORT / CLEAR_MAX_MS");
  const cfg = {combat: {enabled:true, hardcoreGuard:true, mode:"auto", intervalMs:100,
    autoEngageHostiles:false, attackAllLiving:false, allowPlayers:false,
    engageDistance:6, maxDistance:12, fleeAtHealth:0, strafe:false, jumpCrit:false,
    equipEveryMs: 2147483647, eatBelowFood:0, eatBelowHealth:0}};
  const t0 = Date.now();
  log("HARDCORE_START", runId, "port=" + port, "maxMs="+maxMs);
  const bot = mineflayer.createBot({
    host:"127.0.0.1", port, username:"OpusBot", auth:"offline",
    version:"1.21.1", respawn:false, hideErrors:true, plugins:{digging:nativeDig}
  });
  const stopDamage = observeMobDamage(bot);
  const observeStart = observeClientStart(bot);
  const landing = observeLanding(bot);
  const proof = observeRun(bot, log);
  const stopMiningTags = observeMiningTags(bot);
  bot.on("hardcoreCraft",event=>log("CRAFT",JSON.stringify(event)));
  bot.loadPlugin(pkgPathfinder.pathfinder || pkgPathfinder);
  bot.loadPlugin(pkgCollect.plugin || pkgCollect);
  bot.loadPlugin(pkgTool.plugin || pkgTool);
  const state = {phase:"wood", milestones:[], boss:{allowStickTp:false}, proof};
  let turns, guard, combat, encounters, closed = false, finish, clientStart, stage="joining";
  const projectileMeta=process.env.MC_DIAGNOSTIC_PROJECTILE==="1";
  const fatal=observeFatal(bot,()=>turns?.recent(projectileMeta),projectileMeta);
  const done = new Promise(resolve => {finish = (reason,error) => {
    if (closed) return;
    closed = true;
    landing.stop();
    // Socket error can be immediately followed by end. Never reclassify it.
    clientStart = observeStart(reason,error,stage);
    resolve(reason);
  }});
  bot.on("error", err => finish("error",err));
  bot.on("kicked", () => finish("kicked"));
  bot.on("end", () => finish("disconnected"));
  bot.on("death", () => finish("death"));
  process.once("SIGINT", () => finish("interrupted"));
  process.once("SIGTERM", () => finish("interrupted"));
  const verifier = setInterval(() => {
    if (proof.invalid) finish(proof.invalid);
    if (verifiedClear(proof)) finish("credits");
  }, 100);
  const timeout = setTimeout(() => finish("timeout"), maxMs);
  const spawnTimeout = setTimeout(() => finish("spawn timeout"), 60000);
  const run = async () => {
    await new Promise(resolve => bot.once("spawn", resolve));
    clearTimeout(spawnTimeout);
    for (let i=0; i<100 && !closed && !proof.hard && !proof.invalid; i++) await sleep(50);
    if (closed) return;
    log("LOGIN", JSON.stringify(proof), "version="+bot.version, "dim="+bot.game.dimension);
    if (!proof.hard || !proof.hardcore || !proof.survival || proof.invalid ||
        bot.game.dimension !== "overworld" || bot.version !== "1.21.1") {
      return finish("invalid start");
    }
    stage="chunks";
    await landing.wait();
    if (closed) return;
    if (proof.invalid) return finish(proof.invalid);
    stage="setup";
    const mcData = minecraftData(bot.version);
    setupMovements(bot, mcData);
    encounters=observeEncounters(bot,mcData,log);
    combat = state.combat = new CombatReflex({bot,cfg,log});
    combat.start();
    guard = state.guard = new HardcoreSurvival({bot,combat,log,mcData,state});
    guard.start();
    if (closed) return;
    if (proof.invalid) return finish(proof.invalid);
    if (!landing.ready()) throw Error("landing lost");
    landing.stop();
    log("SPAWN", JSON.stringify(inventorySnapshot(bot)));
    stage="running";
    turns=observeTurns(bot,guard,portalMetal?proof:undefined);
    let lastMilestone = null;
    while (!closed) {
      if (!bot.entity || !bot.isAlive) { await sleep(150); continue; }
      const before = detectPhase(bot, state);
      turns.begin();
      if (await guard.beforeStep(before)) {
        if (!closed) turns.complete(true);
        await sleep(350); continue;
      }
      if (closed) return;
      let step;
      try { step = await progressionStep(bot, mcData, state, log); }
      catch (err) {
        markTurn(bot,"turnCaught");
        step = {ok:false, phase:before, message:err.message};
      }
      if (closed) return;
      const after = detectPhase(bot, state);
      guard.afterStep(after,step);
      turns.complete(false,step);
      if (step.milestone && step.milestone !== lastMilestone && step.milestone !== "CLEAR") {
        lastMilestone = step.milestone;
        state.milestones.push({t:Date.now()-t0, milestone:lastMilestone, phase:after});
        log("MILESTONE", lastMilestone, JSON.stringify(inventorySnapshot(bot)));
      }
      log("step="+state.steps, "phase="+after, "ok="+step.ok, step.message,
          "hp="+bot.health,"food="+bot.food, "pos="+bot.entity?.position?.floored());
      await sleep(after === "dragon" ? 150 : 350);
    }
  };
  run().catch(err => finish("run error",err));
  const reason = await done;
  // This is a private client observation, not an authoritative craft receipt.
  const metal=portalMetal && reason==="timeout" && state.phase==="portal" &&
    proof.invalid===null && proof.deaths===0 && proof.commandsBlocked===0 && !proof.wentToEnd &&
    !proof.killAdvancement && !proof.credits ? turns?.portalMetal(reason) : undefined;
  clearInterval(verifier); clearTimeout(timeout); clearTimeout(spawnTimeout);
  stopDamage();
  stopMiningTags(); encounters?.stop(); guard?.stop(); combat?.stop();
  const clear = verifiedClear(proof) && reason === "credits";
  if (clear) state.milestones.push({t:Date.now()-t0, milestone:"CLEAR", phase:"clear"});
  const result = {runId, reason, clientStart, clear, elapsedMs:Date.now()-t0, proof,
    deaths:proof.deaths, milestones:state.milestones,
    finalPhase:clear?"clear":state.phase, phaseOrder:PHASES,
    inventory:bot.inventory ? inventorySnapshot(bot) : {},
    sightings:encounters?.counts, survival:guard?.stats(), combat:combat?.getStats()};
  if (reason==="death" && proof.deaths===1 && proof.invalid==="death") result.fatal=fatal();
  if (reason==="timeout") result.stall=turns?.summary();
  if (metal!==undefined && metal!=="unknown" && result.elapsedMs>=maxMs) result.portal_metal=metal;
  fs.writeFileSync(resultPath, JSON.stringify(result,null,2)+"\n");
  log("RESULT", JSON.stringify(result));
  log("REPORT",resultPath);
  // process.exit() does not drain an asynchronous stdout pipe. Wait for
  // RESULT and REPORT ahead of this barrier before the normal client exit.
  await new Promise((ok,fail)=>process.stdout.write("",err=>err?fail(err):ok()));
  bot.quit("run ended");
  process.exit(clear ? 0 : 2);
}
main().catch(e=>{ console.error("HARDCORE_FAIL",e);process.exit(1); });
