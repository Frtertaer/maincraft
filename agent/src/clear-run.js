/**
 * Fair survival clear attempt: spawn → ender dragon without /give boss kits.
 * Hybrid: deterministic progression + combat-reflex + Opus fallback when stuck.
 *
 *   npm run clear-run
 *   CLEAR_MAX_MS=7200000 npm run clear-run   # 2h default
 */
import fs from "fs";
import path from "path";
import mineflayer from "mineflayer";
import pkgPathfinder from "mineflayer-pathfinder";
import pkgCollect from "mineflayer-collectblock";
import pkgTool from "mineflayer-tool";
import minecraftData from "minecraft-data";
import { fileURLToPath } from "url";
import { loadConfig } from "./config.js";
import { setupMovements, executeAction } from "./actions.js";
import { CombatReflex } from "./combat-reflex.js";
import { LlmClient } from "./llm.js";
import { Brain } from "./brain.js";
import { installStepGuards, runStep, cancelSteps } from "./stepctl.js";
import { progressionStep, detectPhase, countItem, PHASES, burrowForNight, deathZonesSaveFile, equipAllArmor } from "./progression.js";
import {
  assessRisk,
  deathHeat,
  strategyLoad,
  strategyRecord,
  strategySave,
  siteKey,
  siteSpent,
  armorPoints,
  phaseRank,
} from "./insurance.js";

const pathfinder = pkgPathfinder.pathfinder || pkgPathfinder.default?.pathfinder || pkgPathfinder;
const collectPlugin = pkgCollect.plugin || pkgCollect.default?.plugin || pkgCollect.default || pkgCollect;
const toolPlugin = pkgTool.plugin || pkgTool.default?.plugin || pkgTool.default || pkgTool;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const LOG_PATH = path.resolve(__dirname, "../../logs/clear-run.log");
const RESULT_PATH = path.resolve(__dirname, "../../logs/CLEAR_RUN_RESULT.md");
const MAX_MS = Number(process.env.CLEAR_MAX_MS || 120 * 60 * 1000); // 120 min default

function log(...a) {
  const line = `[${new Date().toISOString()}] ${a.join(" ")}`;
  console.log(line);
  try {
    fs.appendFileSync(LOG_PATH, line + "\n");
  } catch {
    /* ignore */
  }
}

function inventorySnapshot(bot) {
  const keys = [
    "log",
    "cobblestone",
    "iron_ingot",
    "diamond",
    "obsidian",
    "blaze_rod",
    "ender_pearl",
    "ender_eye",
    "flint_and_steel",
    "crafting_table",
  ];
  const out = {};
  for (const k of keys) out[k] = countItem(bot, k);
  // tools
  out.bestPick = bot.inventory.items().find((i) => i.name.includes("pickaxe"))?.name || null;
  out.bestSword = bot.inventory.items().find((i) => i.name.includes("sword"))?.name || null;
  out.dim = bot.game?.dimension || "?";
  out.hp = bot.health;
  out.food = bot.food;
  out.pos = bot.entity
    ? `${Math.floor(bot.entity.position.x)},${Math.floor(bot.entity.position.y)},${Math.floor(bot.entity.position.z)}`
    : null;
  return out;
}

// The clear runner kept a strategy ledger. clear-run did not, so 19 deaths
// in one basin never marked the site spent and the bot dug the same graves.
function seedStrategyFromLog(logPath) {
  const strat = strategyLoad(null);
  if ((strat.deaths || []).length >= 3) return strat;
  let text = "";
  try {
    text = fs.readFileSync(logPath, "utf8");
  } catch {
    return strat;
  }
  const deaths = [];
  for (const line of text.split("\n")) {
    const m = line.match(/DEATH #\d+ phase=(\S+) at=(-?\d+),(-?\d+),(-?\d+)/);
    if (!m) continue;
    deaths.push({ phase: m[1], x: Number(m[2]), y: Number(m[3]), z: Number(m[4]), t: Date.now() });
  }
  if (!deaths.length) return strat;
  strat.deaths = deaths.slice(-80);
  for (const d of strat.deaths) strategyRecord(strat, d.phase, "default", siteKey(d), "death");
  strategySave(strat);
  return strat;
}

function readRisk(bot, state) {
  const me = bot.entity?.position;
  if (!me) return null;
  const phase = detectPhase(bot);
  const worn = [5, 6, 7, 8].map((i) => bot.inventory.slots[i]).filter(Boolean);
  const items = bot.inventory.items();
  const hostiles = [];
  for (const e of Object.values(bot.entities || {})) {
    if (!e?.position || e === bot.entity) continue;
    const n = String(e.name || "").toLowerCase();
    if (n === "enderman" || n === "zombified_piglin") continue;
    if (
      !(
        e.kind === "Hostile mobs" ||
        /zombie|skeleton|creeper|spider|witch|drowned|pillager|phantom|blaze|ghast|hoglin|slime|stray|husk|bogged|piglin_brute/.test(n)
      )
    )
      continue;
    const d = e.position.distanceTo(me);
    if (d < 32) hostiles.push({ name: n, d });
  }
  const sky = bot.blockAt(me.floored().offset(0, 1, 0))?.skyLight;
  const strat = state._strat || strategyLoad(bot);
  state._strat = strat;
  const risk = assessRisk({
    tod: bot.time?.timeOfDay,
    surface: sky == null ? me.y >= 63 : sky >= 8 || me.y >= 63,
    hostiles,
    hp: bot.health,
    food: bot.food,
    armor: armorPoints(worn),
    weapon: items.some((i) => /_(sword|axe)$/.test(i.name)),
    shield: bot.inventory.slots[45]?.name === "shield",
    heat: deathHeat(strat.deaths, me),
  });
  state.risk = risk;
  return { risk, phase, site: siteKey(me), armor: armorPoints(worn), strat, me };
}

async function main() {
  const seeded = seedStrategyFromLog(LOG_PATH);
  try {
    fs.mkdirSync(path.dirname(LOG_PATH), { recursive: true });
    fs.writeFileSync(LOG_PATH, "");
  } catch {
    /* ignore */
  }

  const cfg = loadConfig(undefined, { requireApiKey: false });
  cfg.agent.mode = "auto";
  cfg.agent.tickMs = Math.max(cfg.agent.tickMs || 3000, 5000); // slower Opus — skills do heavy work
  cfg.combat = {
    ...cfg.combat,
    enabled: true,
    mode: "auto",
    autoEngageHostiles: true,
    allowPlayers: false,
    engageDistance: 20,
    maxDistance: 48,
  };

  log(`CLEAR_RUN start maxMs=${MAX_MS}`);
  const bot = mineflayer.createBot({
    host: cfg.minecraft.host,
    port: cfg.minecraft.port,
    username: cfg.minecraft.username || "OpusBot",
    auth: cfg.minecraft.auth || "offline",
    version: cfg.minecraft.version === "auto" ? false : cfg.minecraft.version,
  });
  bot.loadPlugin(pathfinder);
  bot.loadPlugin(collectPlugin);
  bot.loadPlugin(toolPlugin);

  await new Promise((resolve, reject) => {
    bot.once("spawn", resolve);
    bot.once("error", reject);
    setTimeout(() => reject(new Error("spawn timeout")), 60000);
  });

  const mcData = minecraftData(bot.version);
  setupMovements(bot, mcData);
  log(`spawn ${bot.entity.position} ver=${bot.version} dim=${bot.game?.dimension}`);
  // A starved A* on a dead connection ran for hours and the 22s goto
  // timeout never fired, because the search blocked the event loop.
  if (bot.pathfinder) bot.pathfinder.thinkTimeout = 2500;
  let connectionDead = false;
  bot.on("end", (reason) => {
    connectionDead = true;
    log(`connection ended: ${reason || "end"}`);
  });
  bot.on("kicked", (reason) => {
    connectionDead = true;
    log(`kicked: ${String(reason).slice(0, 160)}`);
  });

  const combat = new CombatReflex({ bot, cfg, log });
  combat.setMode("auto");
  combat.start();
  installStepGuards(bot);
  // Same drowning reflex as the other runner. A food hunt stays inside one
  // step, so the governor never sees the lake until the bot is already dead.
  // Vanilla air lasts 15s; 7s under water cancels the step and swims up.
  if (!bot._airReflex) {
    bot._airReflex = setInterval(() => {
      try {
        if (!bot.entity || bot.health <= 0) return;
        const head = bot.blockAt(bot.entity.position.offset(0, 1.62, 0).floored());
        const wet = /water|bubble_column|kelp|seagrass/.test(String(head?.name || ""));
        const now = Date.now();
        if (!wet) {
          bot._wetSince = 0;
          if (bot._airSwim) {
            bot._airSwim = false;
            bot.setControlState("jump", false);
            bot.setControlState("forward", false);
          }
          return;
        }
        bot._wetSince = bot._wetSince || now;
        if (now - bot._wetSince < 7000) return;
        if (!bot._airSwim) {
          bot._airSwim = true;
          log(`[reflex] submerged ${Math.round((now - bot._wetSince) / 1000)}s — swim up`);
          if (now - (bot._airCancelAt || 0) > 20000) {
            bot._airCancelAt = now;
            cancelSteps(bot);
          }
        }
        bot.setControlState("forward", false);
        bot.setControlState("jump", true);
        bot.look(bot.entity.yaw, Math.PI / 2, true).catch(() => {});
      } catch {
        /* ignore */
      }
    }, 300);
    bot.once("end", () => clearInterval(bot._airReflex));
  }

  // Opus as advisor / unstucker — optional if API works
  let brain = null;
  let llmOk = false;
  try {
    if (cfg.api.keySource === "unavailable") throw new Error("no key configured");
    const llm = new LlmClient(cfg);
    await llm.whoami();
    llmOk = true;
    brain = new Brain({ bot, llm, cfg, mcData, log });
    brain.setMode("auto");
    brain.setGoal(
      "Пройди Minecraft: железо, портал, ад, крепость, стержни, жемчуг, глаза, крепость, Энд, убей дракона. Выживай."
    );
    brain.combat = combat;
    // Don't start brain auto-loop full speed — we call step when stuck
    log("API ready — Opus assist on stuck");
  } catch (err) {
    log(`API unavailable, pure progression skills: ${err?.message || err}`);
  }

  const state = { phase: "wood", milestones: [], boss: { allowStickTp: false }, combat, _strat: seeded };
  const t0 = Date.now();
  let lastMilestone = null;
  let stuck = 0;
  let lastPhase = null;
  let samePhaseSteps = 0;
  let deaths = 0;

  bot.on("death", () => {
    deaths += 1;
    const p = bot.entity?.position;
    log(`DEATH #${deaths} phase=${state.phase}${p ? ` at=${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}` : ""}`);
    state.justDied = true;
    if (p) {
      const pts = (state._deathPts = (state._deathPts || []).filter((d) => Date.now() - d.t < 600000));
      pts.push({ x: p.x, y: p.y, z: p.z, t: Date.now() });
      const cluster = pts.filter((d) => Math.hypot(d.x - p.x, d.z - p.z) < 150);
      if (cluster.length >= 2) {
        state.campZone = {
          x: Math.round(cluster.reduce((a, d) => a + d.x, 0) / cluster.length),
          z: Math.round(cluster.reduce((a, d) => a + d.z, 0) / cluster.length),
        };
        log(`[camp] zone ${state.campZone.x},${state.campZone.z}`);
      }
      try {
        deathZonesSaveFile(bot, state._deathPts, state.campZone);
      } catch {
        /* best-effort */
      }
      try {
        const strat = state._strat || strategyLoad(bot);
        state._strat = strat;
        strat.deaths = strat.deaths || [];
        strat.deaths.push({
          x: p.x,
          y: p.y,
          z: p.z,
          t: Date.now(),
          phase: state.phase || "wood",
        });
        strat.deaths = strat.deaths.slice(-80);
        strategyRecord(strat, state.phase || "wood", "default", siteKey(p), "death");
        strategySave(strat);
        log(`[gov] death recorded site=${siteKey(p)} phase=${state.phase || "wood"}`);
      } catch {
        /* ledger is best-effort */
      }
    }
    // The iron step was still pathing after respawn and walked the naked bot
    // back into the zombie. Drop that step before the next loop.
    cancelSteps(bot);
  });

  bot.on("respawn", () => {
    log(`RESPAWN phase=${detectPhase(bot)}`);
  });

  try {
    const dzPath = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../logs/death-zones.json");
    const dz = JSON.parse(fs.readFileSync(dzPath, "utf8"));
    const recent = (dz.pts || []).filter((p) => p && Date.now() - p.t < 4 * 60 * 1000);
    if (recent.length) {
      state._deathPts = recent;
      state.justDied = true;
      log(`recent death drops to recover: ${recent.map((p) => `${p.x},${p.z}`).join(" ")}`);
    }
  } catch {
    /* no death file */
  }

  log(`[gov] ledger deaths=${(seeded.deaths || []).length}`);

  while (Date.now() - t0 < MAX_MS) {
    if (connectionDead) break;
    if (!bot.entity) {
      await sleep(1000);
      continue;
    }

    // fair: no stick tp
    state.boss = state.boss || {};
    state.boss.allowStickTp = false;

    const gov = readRisk(bot, state);
    if (gov && (gov.risk.level !== state._govLevel || Date.now() - (state._govLogT || 0) > 90000)) {
      state._govLevel = gov.risk.level;
      state._govLogT = Date.now();
      log(`[gov] risk=${gov.risk.level} ${gov.risk.danger} [${gov.risk.reasons.join(",")}] armor=${gov.armor} phase=${gov.phase} site=${gov.site}`);
    }
    if (gov && state._govPhase && phaseRank(gov.phase) > phaseRank(state._govPhase)) {
      strategyRecord(gov.strat, state._govPhase, "default", gov.site, "ok");
      strategySave(gov.strat);
      log(`[gov] phase up ${state._govPhase} -> ${gov.phase}`);
    }
    if (gov) state._govPhase = gov.phase;
    if (
      gov &&
      (gov.risk.level === "safe" || gov.risk.level === "low") &&
      Date.now() - (state._govArmorT || 0) > 30000
    ) {
      state._govArmorT = Date.now();
      await equipAllArmor(bot).catch(() => {});
    }
    if (gov && siteSpent(gov.strat, gov.phase, gov.site) && Date.now() - (state._govRelocT || 0) > 180000) {
      state._govRelocT = Date.now();
      strategyRecord(gov.strat, gov.phase, "default", gov.site, "fail");
      strategySave(gov.strat);
      const tx = Math.round(gov.me.x + 96);
      const tz = Math.round(gov.me.z);
      log(`[gov] RELOCATE site ${gov.site} spent for ${gov.phase} -> ${tx},${tz}`);
      combat.setMode("off");
      try {
        await runStep(bot, () =>
          executeAction(bot, { type: "goto", x: tx, y: gov.me.y, z: tz, range: 8, timeoutMs: 40000 }, mcData)
        );
      } catch (err) {
        log(`[gov] relocate fail ${err?.message || err}`);
      }
      combat.setMode("auto");
      continue;
    }

    const phaseBefore = detectPhase(bot);
    const tod = bot.time?.timeOfDay ?? 0;
    const night = tod >= 12541 && tod <= 23458;
    const armed = bot.inventory.items().some((i) => /_sword|_axe/.test(i.name));
    const high = gov?.risk?.level === "high";
    // A sword used to skip the night burrow, and the food hunt then walked
    // into a zombie (death at 153,68,-299). Night is the burrow until dawn.
    // Three open sprints at the same shooter never broke line of sight and
    // never reached food. One progression step is allowed to look for it.
    if ((state._shooterFlees || 0) >= 3 && !night) {
      log(`[gov] shooter loop x${state._shooterFlees} — one step to look for food`);
      state._shooterFlees = 0;
    } else if (state.justDied || night || high) {
      const lastDeath = state._deathPts?.[state._deathPts.length - 1];
      if (
        state.justDied &&
        lastDeath &&
        !night &&
        Date.now() - lastDeath.t < 4 * 60 * 1000 &&
        state._lootedAt !== lastDeath.t
      ) {
        state._lootedAt = lastDeath.t;
        const hostileName = (e) =>
          /zombie|skeleton|creeper|spider|witch|pillager|stray|husk|drowned/.test(String(e?.name || ""));
        const bomb = Object.values(bot.entities || {}).some(
          (e) => e?.position && /creeper/.test(String(e.name || "")) && e.position.distanceTo(bot.entity.position) < 8
        );
        // The dawn loot walked the naked respawn back onto the zombie, then
        // the skeleton. Drops under a live mob stay on the ground.
        const mobOnDrops = Object.values(bot.entities || {}).some((e) => {
          if (!e?.position || !hostileName(e)) return false;
          const onBot = e.position.distanceTo(bot.entity.position) < 20;
          const onCorpse = Math.hypot(e.position.x - lastDeath.x, e.position.z - lastDeath.z) < 16;
          return onBot || onCorpse;
        });
        // A death under y=50 is the flooded cave. Walking back puts the naked
        // bot on the same zombie. Leave those drops.
        if (!bomb && !mobOnDrops && !(Number.isFinite(lastDeath.y) && lastDeath.y < 64)) {
          combat.setMode("off");
          log(`loot death drops @${Math.floor(lastDeath.x)},${Math.floor(lastDeath.y ?? bot.entity.position.y)},${Math.floor(lastDeath.z)}`);
          try {
            await runStep(bot, () =>
              executeAction(
                bot,
                {
                  type: "goto",
                  x: lastDeath.x,
                  y: lastDeath.y ?? bot.entity.position.y,
                  z: lastDeath.z,
                  range: 2,
                  timeoutMs: 20000,
                },
                mcData
              )
            );
            await sleep(900);
          } catch (err) {
            log(`loot fail ${err?.message || err}`);
          }
          combat.setMode("auto");
        }
      }
      state.justDied = false;
      // Night never reaches ensureFed. A carried rotten_flesh or raw meat
      // has to be eaten here or the bot walks the whole night at food 0
      // and cannot sprint away from the creeper.
      if ((bot.food ?? 20) <= 6) {
        const bite = bot.inventory.items().find(
          (i) =>
            /cooked_|bread|beef|porkchop|mutton|rabbit|rotten_flesh|baked_potato|carrot|apple|beetroot|dried_kelp/.test(i.name) &&
            !/poisonous|spider_eye|puffer|seeds/.test(i.name)
        );
        if (bite) {
          const ate = await executeAction(bot, { type: "eat", item: bite.name, timeoutMs: 8000 }, mcData).catch(() => ({ ok: false }));
          if (ate?.ok) log(`[food] shelter bite ${bite.name} food=${bot.food}`);
        }
      }
      // Two instant burrow aborts already spent this cell. Keep walking
      // until the cooldown ends — calling burrow again puts the fuse back
      // on the same creeper.
      if (Date.now() < (state._burrowBanUntil || 0)) {
        log("[gov] burrow on cooldown — walking clear");
        combat.setMode("off");
        await sprintAway(bot, 12000, state._fleeYaw ?? null);
        combat.setMode("auto");
        const banNight = (bot.time?.timeOfDay ?? 0) >= 12541 && (bot.time?.timeOfDay ?? 0) <= 23458;
        const banHigh = readRisk(bot, state)?.risk?.level === "high";
        if (banNight || banHigh) continue;
      }
      // Combat auto-engages the zombie while the burrow tries to dig, so the
      // naked bot stands in melee. Sprint clear first, with combat off.
      // A burrow that returns in under 2s found no dirt and no path — do not
      // spin that failure under the same mob.
      combat.setMode("off");
      log(`shelter night=${night} armed=${armed} tod=${tod | 0}`);
      const packClose = Object.values(bot.entities || {}).some(
        (e) =>
          e?.position &&
          /zombie|skeleton|creeper|spider|witch|pillager|stray|husk|drowned/.test(String(e.name || "")) &&
          e.position.distanceTo(bot.entity.position) < 20
      );
      // Four seconds of sprint before the hole is how the dawn pack caught
      // the unarmed bot. Dig first when something is already in range.
      if (!packClose) await sprintAway(bot, 4000);
      const burrowT = Date.now();
      try {
        // Daytime burrowForNight returns instantly unless force is set, so
        // every dawn death "sheltered" by sprinting into the same zombie.
        await runStep(bot, () => burrowForNight(bot, mcData, log, !night, 0, state));
      } catch (err) {
        log(`shelter fail ${err?.message || err}`);
      }
      if (Date.now() - burrowT < 2000) {
        state._shelterFails = (state._shelterFails || 0) + 1;
        // pickMethod's rule: a method that fails on this site is spent.
        // Two instant burrow aborts (creeper already on the hole) means
        // leave the cell instead of sprinting six seconds and digging again.
        if (state._shelterFails >= 2 && bot.entity) {
          state._shelterFails = 0;
          const me = bot.entity.position;
          let dx = 1;
          let dz = 0;
          let best = 1e9;
          for (const e of Object.values(bot.entities || {})) {
            if (!e?.position || e === bot.entity) continue;
            if (!/zombie|skeleton|creeper|spider|witch|pillager|stray|husk|drowned/.test(String(e.name || ""))) continue;
            const d = e.position.distanceTo(me);
            if (d < best) {
              best = d;
              dx = me.x - e.position.x;
              dz = me.z - e.position.z;
            }
          }
          const n = Math.hypot(dx, dz) || 1;
          const tx = Math.round(me.x + (dx / n) * 48);
          const tz = Math.round(me.z + (dz / n) * 48);
          const strat = state._strat || strategyLoad(bot);
          state._strat = strat;
          strategyRecord(strat, detectPhase(bot), "burrow", siteKey(me), "fail");
          strategySave(strat);
          state._fleeYaw = Math.atan2(-(dx / n), -(dz / n));
          // The next shelter passes keep walking. 8s was not enough to open
          // a gap, and the following burrow aborted on the same creeper.
          state._burrowBanUntil = Date.now() + 25000;
          log(`[gov] method switch burrow -> walk away toward ${tx},${tz}`);
          // A digging goto into that heading fell into lava (y=60 → y=45).
          // Walk on the floor that is already there.
          await sprintAway(bot, 12000, state._fleeYaw);
        } else {
          log("shelter gave up immediately — sprinting clear");
          let fleeYaw = null;
          if (bot.entity) {
            const me = bot.entity.position;
            let best = 1e9;
            let dx = 0;
            let dz = 0;
            for (const e of Object.values(bot.entities || {})) {
              if (!e?.position || e === bot.entity) continue;
              if (!/zombie|skeleton|creeper|spider|witch|pillager|stray|husk|drowned/.test(String(e.name || ""))) continue;
              const d = e.position.distanceTo(me);
              if (d < best) {
                best = d;
                dx = me.x - e.position.x;
                dz = me.z - e.position.z;
              }
            }
            const n = Math.hypot(dx, dz) || 1;
            if (best < 40) fleeYaw = Math.atan2(-(dx / n), -(dz / n));
          }
          await sprintAway(bot, 6000, fleeYaw);
        }
      } else {
        state._shelterFails = 0;
      }
      combat.setMode("auto");
      const stillHigh = readRisk(bot, state)?.risk?.level === "high";
      const stillNight = (bot.time?.timeOfDay ?? 0) >= 12541 && (bot.time?.timeOfDay ?? 0) <= 23458;
      if (stillNight || stillHigh) continue;
    }
    let step = { ok: false, phase: phaseBefore, message: "no step" };
    let stepTimer;
    const work = runStep(bot, () => progressionStep(bot, mcData, state, log));
    try {
      // A strip or stair that never returns used to hold the whole run for
      // hours. 100s is under the burrow's dawn wait, which is not this call.
      // After the cancel, wait for that step to unwind. Starting the next
      // one immediately let the old hunt abort the new bite.
      step = await Promise.race([
        work,
        new Promise((_, reject) => {
          stepTimer = setTimeout(() => {
            cancelSteps(bot);
            reject(new Error("step budget 100s"));
          }, 100000);
        }),
      ]);
    } catch (err) {
      if (String(err?.message || err).includes("step budget")) {
        state._skyFails = 2;
        await Promise.race([work.catch(() => {}), sleep(3000)]);
      }
      step = { ok: false, phase: phaseBefore, message: `crash: ${err?.message || err}` };
      log(`STEP_CRASH ${step.message}`);
    } finally {
      clearTimeout(stepTimer);
    }
    const phaseAfter = detectPhase(bot);

    if (step.milestone && step.milestone !== lastMilestone) {
      lastMilestone = step.milestone;
      state.milestones.push({ t: Date.now() - t0, milestone: step.milestone, phase: phaseAfter });
      log(`MILESTONE ${step.milestone} phase=${phaseAfter} inv=${JSON.stringify(inventorySnapshot(bot))}`);
    }

    if (phaseAfter === lastPhase) samePhaseSteps += 1;
    else {
      samePhaseSteps = 0;
      lastPhase = phaseAfter;
    }

    log(
      `step=${state.steps} phase=${phaseAfter} ok=${step.ok} msg=${step.message} stuck=${samePhaseSteps} deaths=${deaths}`
    );

    if (phaseAfter === "clear" || step.milestone === "CLEAR") {
      log("CLEAR ACHIEVED");
      break;
    }

    // dragon dead check
    const dim = String(bot.game?.dimension || "");
    if (/end/i.test(dim)) {
      const dragon = Object.values(bot.entities).find((e) => /dragon/i.test(String(e?.name || "")));
      const exitPortal = bot.findBlock?.({ matching: (b) => b?.name === "end_portal", maxDistance: 128 });
      // An unloaded dragon is not a kill. The fountain's portal blocks are.
      if (!dragon && exitPortal) {
        log("CLEAR — exit portal is open");
        state.milestones.push({ t: Date.now() - t0, milestone: "CLEAR", phase: "clear" });
        break;
      }
    }

    // stuck → Opus one step (rate-limit; diamond strip can legitimately take many steps)
    const stuckThresh = phaseAfter === "diamond" || phaseAfter === "portal" || phaseAfter === "nether" ? 20 : 12;
    if (samePhaseSteps >= stuckThresh && brain && llmOk) {
      log("STUCK — Opus brain.step()");
      try {
        brain.resume();
        await brain.step();
      } catch (err) {
        log(`Opus step fail: ${err?.message || err}`);
      }
      samePhaseSteps = 0;
      await sleep(1500);
    }

    // pace: give GC / pathfinder breathing room (was OOM ~4GB on thrash)
    const pace = phaseAfter === "wood" || phaseAfter === "stone" ? 1200 : 800;
    await sleep(pace);
  }

  combat.stop();
  const elapsed = Date.now() - t0;
  const finalPhase = bot.entity ? detectPhase(bot) : "dead";
  const inv = bot.entity ? inventorySnapshot(bot) : {};
  const clear = state.milestones.some((m) => m.milestone === "CLEAR") || finalPhase === "clear";

  const summary = {
    clear,
    elapsedMs: elapsed,
    elapsedMin: Number((elapsed / 60000).toFixed(1)),
    finalPhase,
    deaths,
    milestones: state.milestones,
    inventory: inv,
    combat: combat.getStats(),
    boss: state.boss,
    llmOk,
    phaseOrder: PHASES,
  };

  const md = `# Clear run result

- **clear**: ${clear}
- **elapsed**: ${summary.elapsedMin} min
- **finalPhase**: ${finalPhase}
- **deaths**: ${deaths}
- **llmOk**: ${llmOk}

## Milestones
${state.milestones.map((m) => `- +${(m.t / 60000).toFixed(1)}m **${m.milestone}** (${m.phase})`).join("\n") || "_none_"}

## Inventory snapshot
\`\`\`json
${JSON.stringify(inv, null, 2)}
\`\`\`

## Note
Fair run: no /give gear, no stickTp. Hybrid progression skills + combat + optional Opus unstuck.
`;

  fs.writeFileSync(RESULT_PATH, md);
  console.log("=== CLEAR_RUN_JSON ===");
  console.log(JSON.stringify(summary, null, 2));
  log(`written ${RESULT_PATH} clear=${clear}`);

  try {
    bot.quit("clear-run end");
  } catch {
    /* ignore */
  }
  process.exit(clear ? 0 : 2);
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

// Pathfinder has no route out of the dug spawn crater. Walk by controls,
// away from the nearest hostiles, so a naked night respawn is not a stand-still.
async function sprintAway(bot, ms, yawOverride = null) {
  const me0 = bot.entity?.position;
  if (!me0) return;
  const foes = Object.values(bot.entities || {}).filter((e) => {
    if (!e?.position || e === bot.entity) return false;
    return /zombie|skeleton|creeper|spider|witch|husk|drowned|stray|slime|phantom|pillager/.test(
      String(e.name || "").toLowerCase()
    );
  });
  let dx = 1;
  let dz = 0;
  if (foes.length) {
    const cx = foes.reduce((s, e) => s + e.position.x, 0) / foes.length;
    const cz = foes.reduce((s, e) => s + e.position.z, 0) / foes.length;
    dx = me0.x - cx;
    dz = me0.z - cz;
  }
  let yaw = yawOverride == null ? Math.atan2(-dx, -dz) : yawOverride;
  try {
    bot.pathfinder?.setGoal(null);
  } catch {
    /* ignore */
  }
  bot.setControlState("sprint", true);
  bot.setControlState("forward", true);
  const t0 = Date.now();
  while (Date.now() - t0 < ms && bot.entity) {
    const pos = bot.entity.position;
    const fx = -Math.sin(yaw);
    const fz = -Math.cos(yaw);
    const at = (dy) => bot.blockAt(pos.offset(fx, dy, fz).floored());
    const name = (b) => String(b?.name || "air");
    const hole = (b) => !b || b.name === "air" || b.name === "cave_air" || b.name === "void_air";
    const lava = (b) => /lava|magma|fire/.test(name(b));
    const f1 = at(-1);
    const f2 = at(-2);
    const f3 = at(-3);
    // The last leave dug a path and dropped into lava. Don't step onto it.
    if (lava(f1) || lava(f2) || lava(f3) || (hole(f1) && hole(f2) && hole(f3))) {
      yaw += Math.PI / 2;
      bot.setControlState("forward", false);
      await sleep(80);
      bot.setControlState("forward", true);
    }
    bot.look(yaw, 0, true).catch(() => {});
    await sleep(120);
  }
  bot.clearControlStates?.();
}

main().catch((e) => {
  console.error("CLEAR_RUN_FAIL", e);
  process.exit(1);
});
