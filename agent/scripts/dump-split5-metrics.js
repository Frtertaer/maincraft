#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";

const STEP_RE = /^\[(.*?)\] step=(\d+) phase=(\S+) ok=(\S+) msg=(.*?) hp=(\S+) food=(\S+) @([^ ]+) stuck=(\d+) deaths=(\d+)/;

function readText(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

function dedupLines(lines) {
  const out = [];
  for (const line of lines) {
    if (!out.length || out[out.length - 1] !== line) out.push(line);
  }
  return out;
}

function clip(value, width = 150) {
  const s = String(value ?? "?");
  return s.length <= width ? s : `${s.slice(0, width - 1)}…`;
}

function parseIsoMs(value) {
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function lineTsMs(line) {
  const m = String(line).match(/^\[([^\]]+)\]/);
  return m ? parseIsoMs(m[1]) : null;
}

function hmsFromMs(ms) {
  if (!Number.isFinite(ms)) return "?:??:?";
  try {
    return new Date(ms).toISOString().slice(11, 19);
  } catch {
    return "?:??:?";
  }
}

function hmsFromIso(iso) {
  const ms = parseIsoMs(iso);
  return Number.isFinite(ms) ? hmsFromMs(ms) : "?:??:?";
}

function fmtNum(value) {
  if (!Number.isFinite(value)) return "?";
  return Number.isInteger(value) ? String(value) : String(Math.round(value * 10) / 10);
}

function normalizeMsg(value) {
  let s = String(value ?? "");
  s = s.replace(/\s+rods=\d+.*$/s, "");
  s = s.replace(/\s+b=\d+@[\d.]+m.*$/s, "");
  s = s.replace(/\s+@[-0-9,]+.*$/s, "");
  s = s.replace(/\s+hp=\d+.*$/s, "");
  s = s.replace(/\s+food=\d+.*$/s, "");
  for (;;) {
    const before = s;
    s = s.replace(/\s+x\d+\s*$/s, "");
    s = s.replace(/\s+\(\d+\)\s*$/s, "");
    if (s === before) break;
  }
  s = s.replace(/\s+/g, " ").trim();
  return s || "?";
}

function parseStep(line) {
  const m = String(line).match(STEP_RE);
  if (!m) return null;
  const hp = Number(m[6]);
  const food = Number(m[7]);
  const rodsMatch = m[5].match(/(?:^|\s)rods=(\d+)(?=\s|$)/);
  const bMatch = m[5].match(/(?:^|\s)b=(\d+(?:@[\d.]+m)?)(?=\s|$)/);
  const bToken = bMatch ? bMatch[1] : null;
  const bCount = bToken ? Number((bToken.match(/^(\d+)/) || [])[1]) : null;
  const bDistRaw = bToken ? (bToken.match(/@([\d.]+)m$/) || [])[1] : null;
  const posParts = m[8].split(",").map((x) => Number(x));
  return {
    ts: parseIsoMs(m[1]),
    iso: m[1],
    step: Number(m[2]),
    phase: m[3],
    ok: m[4],
    msgRaw: m[5],
    msgNorm: normalizeMsg(m[5]),
    hp: Number.isFinite(hp) ? hp : null,
    food: Number.isFinite(food) ? food : null,
    pos: m[8],
    posParts,
    stuck: Number(m[9]),
    deaths: Number(m[10]),
    rods: rodsMatch ? Number(rodsMatch[1]) : null,
    bToken,
    bCount: Number.isFinite(bCount) ? bCount : null,
    bDist: bDistRaw != null && Number.isFinite(Number(bDistRaw)) ? Number(bDistRaw) : null,
    line,
    sec: 0,
  };
}

function parseSteps(lines) {
  const steps = [];
  for (const line of lines) {
    const step = parseStep(line);
    if (step) steps.push(step);
  }
  for (let i = 0; i < steps.length; i += 1) {
    const cur = steps[i];
    const nxt = steps[i + 1];
    cur.sec = cur.ts != null && nxt?.ts != null ? Math.max(0, (nxt.ts - cur.ts) / 1000) : 0;
  }
  return steps;
}

function mcClockSeconds(line) {
  const m = String(line).match(/^\[(\d{2}):(\d{2}):(\d{2})\]/);
  if (!m) return null;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
}

function alignMcClockToMs(clockSeconds, referenceMs) {
  if (!Number.isFinite(clockSeconds) || !Number.isFinite(referenceMs)) return null;
  const d = new Date(referenceMs);
  let ms = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() + clockSeconds * 1000;
  while (ms < referenceMs - 43200000) ms += 86400000;
  while (ms > referenceMs + 43200000) ms -= 86400000;
  return ms;
}

function relSec(ms, firstMs) {
  if (!Number.isFinite(ms) || !Number.isFinite(firstMs)) return "-";
  return String(Math.max(0, Math.round((ms - firstMs) / 1000)));
}

function firstLatestEventMs(latestLines, regex, referenceMs) {
  for (const line of latestLines) {
    if (!regex.test(line)) continue;
    const clock = mcClockSeconds(line);
    const ms = alignMcClockToMs(clock, referenceMs);
    if (ms != null) return ms;
  }
  return null;
}

function firstClearEventMs(lines, regex) {
  for (const line of lines) {
    if (!regex.test(line)) continue;
    const ts = lineTsMs(line);
    if (ts != null) return ts;
  }
  return null;
}

function budgetCategory(msg) {
  const s = String(msg).toLowerCase();
  if (/fight blaze|melee|poke|contact step|defensive-swing|rod pickup/.test(s)) return "combat_melee";
  if (/camp|crowd-approach-hold|crossfire shield hold|fire hold|held — lava|course hold|pack-close/.test(s)) return "camp_hold";
  if (/approach|flank|reposition|stall-break|dead-end|demote retreat|unreachable/.test(s)) return "spawner_approach_flank";
  if (/explore|goto fortress|nether pick/.test(s)) return "nav_explore";
  if (/bailout|recovery|healing|yield|breakaway|handoff|douse/.test(s)) return "bailout_recovery";
  return "other";
}

function countSteps(steps, regex) {
  let n = 0;
  for (const step of steps) if (regex.test(step.msgRaw.toLowerCase())) n += 1;
  return n;
}

function countLines(lines, regex) {
  let n = 0;
  for (const line of lines) if (regex.test(line.toLowerCase())) n += 1;
  return n;
}

function jsonInvFromMilestone(line) {
  if (!/^\[[^\]]+\] MILESTONE\s+\S+/.test(line)) return null;
  const idx = line.indexOf(" inv=");
  if (idx < 0) return null;
  try {
    const obj = JSON.parse(line.slice(idx + 5).trim());
    return obj && typeof obj === "object" ? obj : null;
  } catch {
    return null;
  }
}

function findLatestDeath(latestLines, referenceMs) {
  const deathRe = /\bOpusBot\b.*\b(?:was|fell|tried|died|burned|burnt|slain|suffocated|drowned|shot|hit|went|starved|froze|killed)\b/i;
  for (let i = latestLines.length - 1; i >= 0; i -= 1) {
    const line = latestLines[i];
    if (!deathRe.test(line)) continue;
    const at = line.indexOf("OpusBot");
    return {
      msg: at >= 0 ? line.slice(at).trim() : line.trim(),
      ms: alignMcClockToMs(mcClockSeconds(line), referenceMs),
    };
  }
  return { msg: null, ms: null };
}

function nearestStepBefore(steps, ts) {
  let out = null;
  if (ts == null) return out;
  for (const step of steps) {
    if (step.ts == null) continue;
    if (step.ts > ts) break;
    out = step;
  }
  return out;
}

function scanRodGrowth(lines, firstMs) {
  const out = [];
  let prev = null;
  for (const line of lines) {
    const ts = lineTsMs(line);
    if (ts == null) continue;
    const values = [];
    for (const m of line.matchAll(/(?:^|\s)rods=(\d+)(?=\s|$)|"blaze_rod"\s*:\s*(\d+)/g)) values.push(Number(m[1] ?? m[2]));
    for (const value of values) {
      if (!Number.isFinite(value)) continue;
      if (prev != null && value > prev && Number.isFinite(firstMs)) out.push(`${value}@${relSec(ts, firstMs)}s`);
      if (prev == null && value > 0 && Number.isFinite(firstMs)) out.push(`${value}@${relSec(ts, firstMs)}s`);
      prev = value;
    }
  }
  return out.length ? out.join(",") : "-";
}

function firstPositiveRodMs(lines) {
  for (const line of lines) {
    const positive = /(?:^|\s)rods=([1-9]\d*)(?=\s|$)/.test(line) || /"blaze_rod"\s*:\s*([1-9]\d*)/.test(line);
    if (!positive) continue;
    const ts = lineTsMs(line);
    if (ts != null) return ts;
  }
  return null;
}

function parseDemote(line) {
  const m = String(line).match(/^\[(.*?)\] \[spawner-demote\] target=(-?\d+),(-?\d+),(-?\d+) reason=(.*?)\s+ttl=([^\s]+)(.*)$/);
  if (!m) return null;
  const extra = {};
  for (const kv of String(m[7] || "").matchAll(/([a-zA-Z0-9_]+)=([^\s]+)/g)) extra[kv[1]] = kv[2];
  return {
    ts: parseIsoMs(m[1]),
    iso: m[1],
    x: Number(m[2]),
    y: Number(m[3]),
    z: Number(m[4]),
    reason: m[5] || "?",
    ttl: m[6] || "?",
    scope: extra.scope || "spawner",
    bestD3: Number.isFinite(Number(extra.bestD3)) ? Number(extra.bestD3) : null,
    curD3: Number.isFinite(Number(extra.curD3)) ? Number(extra.curD3) : null,
    regressAgeMs: Number.isFinite(Number(extra.regressAgeMs)) ? Number(extra.regressAgeMs) : null,
    altSpawner: extra.altSpawner === "1" ? 1 : 0,
  };
}

function stripLogPrefix(line) {
  return String(line).replace(/^\[[^\]]+\]\s*/, "").trim();
}

function buildPostMortem(lines, steps, latestLines, deathsArg) {
  if (!(deathsArg > 0)) return [];
  const out = ["### post-mortem"];
  let endTs = null;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const ts = lineTsMs(lines[i]);
    if (ts != null) {
      endTs = ts;
      break;
    }
  }

  let govDeathTs = null;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (!lines[i].includes("[gov] death recorded")) continue;
    const ts = lineTsMs(lines[i]);
    if (ts != null) {
      govDeathTs = ts;
      break;
    }
  }
  const latestDeathProbe = findLatestDeath(latestLines, govDeathTs ?? endTs ?? steps[0]?.ts ?? 0);
  const deathTs = govDeathTs ?? latestDeathProbe.ms ?? endTs;
  const deathMsg = latestDeathProbe.msg || "?";

  let milestone = null;
  let gov = null;
  for (const line of lines) {
    const ts = lineTsMs(line);
    if (ts == null || (deathTs != null && ts > deathTs)) continue;
    const inv = jsonInvFromMilestone(line);
    if (inv) milestone = { ts, inv };
    if (line.includes("[gov]") && /\barmor=/.test(line)) {
      const armor = (line.match(/\barmor=([^\s]+)/) || [])[1];
      const pos = (line.match(/@(-?\d+,-?\d+,-?\d+)/) || [])[1];
      const hpRaw = (line.match(/\bhp=([\d.]+)/) || [])[1];
      const foodRaw = (line.match(/\bfood=([\d.]+)/) || [])[1];
      gov = {
        ts,
        armor,
        pos,
        hp: hpRaw != null && Number.isFinite(Number(hpRaw)) ? Number(hpRaw) : null,
        food: foodRaw != null && Number.isFinite(Number(foodRaw)) ? Number(foodRaw) : null,
      };
    }
  }

  let hp = null;
  let food = null;
  let pos = null;
  const stateSources = [];
  if (milestone?.inv) {
    stateSources.push({
      ts: milestone.ts,
      hp: Number.isFinite(Number(milestone.inv.hp)) ? Number(milestone.inv.hp) : null,
      food: Number.isFinite(Number(milestone.inv.food)) ? Number(milestone.inv.food) : null,
      pos: milestone.inv.pos || null,
    });
  }
  if (gov) stateSources.push(gov);
  stateSources.sort((a, b) => a.ts - b.ts);
  for (const source of stateSources) {
    if (source.hp != null) hp = source.hp;
    if (source.food != null) food = source.food;
    if (source.pos) pos = source.pos;
  }

  let rods = null;
  for (const line of lines) {
    const ts = lineTsMs(line);
    if (ts == null || (deathTs != null && ts > deathTs)) continue;
    for (const m of line.matchAll(/(?:^|\s)rods=(\d+)(?=\s|$)|"blaze_rod"\s*:\s*(\d+)/g)) rods = Number(m[1] ?? m[2]);
  }
  if (rods == null) rods = 0;
  const foodItems = milestone?.inv && Object.prototype.hasOwnProperty.call(milestone.inv, "food_items")
    ? String(milestone.inv.food_items ?? "?")
    : "?";
  out.push(
    `last_state: armor=${gov?.armor ?? "?"} hp=${fmtNum(hp)} food=${fmtNum(food)} food_items=${foodItems} rods=${fmtNum(rods)} pos=@${pos ?? "?"} death_msg="${clip(deathMsg, 110)}"`,
  );

  const rows = [];
  let seq = 0;
  if (endTs != null) {
    const windowStart = endTs - 30000;
    const inWindow = (ts) => ts != null && ts >= windowStart && ts <= endTs;
    let prevHp = null;
    for (const line of lines) {
      const ts = lineTsMs(line);
      if (ts == null) continue;
      const step = parseStep(line);
      let obsHp = null;
      let obsPos = null;
      let obsFood = null;
      let obsB = null;
      let obsMsg = null;
      if (step) {
        obsHp = step.hp;
        obsPos = step.pos;
        obsFood = step.food;
        obsB = step.bToken;
        obsMsg = step.msgNorm;
      } else {
        const text = stripLogPrefix(line);
        const inv = jsonInvFromMilestone(line);
        if (inv) {
          obsHp = Number.isFinite(Number(inv.hp)) ? Number(inv.hp) : null;
          obsFood = Number.isFinite(Number(inv.food)) ? Number(inv.food) : null;
          obsPos = typeof inv.pos === "string" ? inv.pos : null;
          obsMsg = `MILESTONE ${(line.match(/^\[[^\]]+\] MILESTONE\s+(\S+)/) || [])[1] || "?"}`;
        } else {
          const hpRaw = (text.match(/\bhp=([\d.]+)/) || [])[1];
          if (hpRaw != null && Number.isFinite(Number(hpRaw))) {
            obsHp = Number(hpRaw);
            obsPos = (text.match(/@(-?\d+,-?\d+,-?\d+)/) || [])[1] ?? null;
            const foodRaw = (text.match(/\bfood=([\d.]+)/) || [])[1];
            obsFood = foodRaw != null && Number.isFinite(Number(foodRaw)) ? Number(foodRaw) : null;
            obsMsg = normalizeMsg(text);
          }
        }
      }
      if (!Number.isFinite(obsHp)) continue;
      if (prevHp != null && obsHp < prevHp && inWindow(ts)) {
        const ctx = nearestStepBefore(steps, ts);
        rows.push({
          ts,
          seq: seq += 1,
          pos: `@${obsPos ?? ctx?.pos ?? "?"}`,
          hpText: `${fmtNum(prevHp)}->${fmtNum(obsHp)}`,
          food: fmtNum(obsFood ?? ctx?.food),
          b: obsB ?? ctx?.bToken ?? "?",
          msg: clip(obsMsg ?? "?", 90),
        });
      }
      prevHp = obsHp;
    }
    for (const step of steps) {
      if (!inWindow(step.ts)) continue;
      const suffix = `->${fmtNum(step.hp)}`;
      const row = rows.find((candidate) => candidate.ts === step.ts && candidate.hpText.endsWith(suffix) && candidate.msg.startsWith("MILESTONE "));
      if (!row) continue;
      row.pos = `@${step.pos}`;
      row.food = fmtNum(step.food);
      row.b = step.bToken ?? "?";
      row.msg = clip(step.msgNorm, 90);
    }
    for (const line of lines) {
      const ts = lineTsMs(line);
      if (!inWindow(ts)) continue;
      const lower = line.toLowerCase();
      const isFall = lower.includes("[nether] fall-arrest");
      const isFire = /(?:^|\s)fire=1(?:\s|$)/.test(lower);
      if (!isFall && !isFire) continue;
      const ctx = nearestStepBefore(steps, ts);
      const text = stripLogPrefix(line);
      const atMatch = text.match(/\bat\s+(-?\d+,-?\d+,-?\d+)/);
      const hpNowRaw = (text.match(/\bhp=([\d.]+)/) || [])[1];
      const hpNow = hpNowRaw != null && Number.isFinite(Number(hpNowRaw)) ? Number(hpNowRaw) : null;
      let eventMsg = text.replace(/^\[nether\]\s*/, "");
      if (isFall) eventMsg = eventMsg.replace(/\s+at\s+-?\d+,-?\d+,-?\d+/, "");
      rows.push({
        ts,
        seq: seq += 1,
        pos: `@${atMatch?.[1] ?? ctx?.pos ?? "?"}`,
        hpText: hpNow != null && ctx?.hp != null ? `${fmtNum(ctx.hp)}->${fmtNum(hpNow)}` : "?->?",
        food: fmtNum(ctx?.food),
        b: ctx?.bToken ?? "?",
        msg: clip(eventMsg, 90),
      });
    }
  }
  rows.sort((a, b) => a.ts - b.ts || a.seq - b.seq);
  const limited = rows.slice(-15);
  if (!limited.length) {
    out.push("hp_drops_30s: none");
  } else {
    out.push("hp_drops_30s:");
    for (const row of limited) {
      out.push(`${hmsFromMs(row.ts)} | ${row.pos} | ${row.hpText} | food=${row.food} | b=${row.b} | msg=${row.msg}`);
    }
  }
  return out;
}

function main() {
  const slotDir = path.resolve(process.argv[2] || ".");
  const deathsArg = Number.parseInt(process.argv[3] || "0", 10) || 0;
  const clearPath = path.join(slotDir, "clear-run.log");
  let latestPath = path.join(slotDir, "latest.log");
  if (!fs.existsSync(latestPath)) latestPath = path.join(slotDir, "server", "logs", "latest.log");

  const clearLines = dedupLines(readText(clearPath).split(/\r?\n/));
  const latestLines = dedupLines(readText(latestPath).split(/\r?\n/));
  const steps = parseSteps(clearLines);
  const firstStepMs = steps[0]?.ts ?? null;
  const totalStepSec = steps.reduce((sum, step) => sum + step.sec, 0);

  const out = [];
  out.push("### normalized top-12 & time budget");
  const agg = new Map();
  for (const step of steps) {
    const key = step.msgNorm;
    const row = agg.get(key) || { count: 0, sec: 0, msg: key };
    row.count += 1;
    row.sec += step.sec;
    agg.set(key, row);
  }
  const top = [...agg.values()].sort((a, b) => b.sec - a.sec || b.count - a.count || (a.msg < b.msg ? -1 : a.msg > b.msg ? 1 : 0)).slice(0, 12);
  if (!top.length) out.push("no step lines found");
  for (const row of top) out.push(`${String(row.count).padStart(5)} ${row.sec.toFixed(1).padStart(9)}s  ${clip(row.msg)}`);

  const budgetNames = ["nav_explore", "spawner_approach_flank", "camp_hold", "combat_melee", "bailout_recovery", "other"];
  const budgets = Object.fromEntries(budgetNames.map((name) => [name, 0]));
  for (const step of steps) budgets[budgetCategory(step.msgNorm)] += step.sec;
  out.push(
    `budget: ${budgetNames.map((name) => {
      const sec = budgets[name] || 0;
      const pct = totalStepSec > 0 ? (sec * 100) / totalStepSec : 0;
      return `${name}=${Math.round(sec)}s(${pct.toFixed(1)}%)`;
    }).join(" ")}`,
  );

  out.push("### combat funnel & milestones");
  const fortressAdvMs = firstLatestEventMs(latestLines, /\[A Terrible Fortress\]/, firstStepMs);
  const fortressMilestoneMs = firstClearEventMs(clearLines, /^\[[^\]]+\] MILESTONE FORTRESS\b/);
  const fortressMs = fortressAdvMs ?? fortressMilestoneMs;

  let spawnerSeenMs = null;
  for (const line of clearLines) {
    const ts = lineTsMs(line);
    if (ts == null) continue;
    if (line.includes("[spawner-demote]")) {
      spawnerSeenMs = ts;
      break;
    }
    const step = parseStep(line);
    if (step && /\b(?:approach|camp) blaze spawner\b/.test(step.msgRaw.toLowerCase())) {
      spawnerSeenMs = ts;
      break;
    }
  }

  let firstBlazeHitMs = null;
  for (const step of steps) {
    if (step.ts != null && /melee|poke|defensive-swing|fight blaze/.test(step.msgRaw.toLowerCase())) {
      firstBlazeHitMs = step.ts;
      break;
    }
  }

  let firstBlazeKillMs = null;
  const kills = new Map();
  for (const line of clearLines) {
    const m = line.match(/\[combat\] kill\? target gone\b.*?\bname=([^\s]+)/i);
    if (!m) continue;
    const mob = (m[1] || "?").toLowerCase();
    kills.set(mob, (kills.get(mob) || 0) + 1);
    if (firstBlazeKillMs == null && mob.toLowerCase() === "blaze") firstBlazeKillMs = lineTsMs(line);
  }

  const intoFireMs = firstLatestEventMs(latestLines, /\[Into Fire\]/, firstStepMs);
  const rodsPositiveMs = firstPositiveRodMs(clearLines);
  const rodCandidates = [intoFireMs, rodsPositiveMs].filter((ms) => Number.isFinite(ms));
  const firstRodMs = rodCandidates.length ? Math.min(...rodCandidates) : null;
  const rodsTimeline = scanRodGrowth(clearLines, firstStepMs);
  out.push(
    `milestones: t_fortress=${relSec(fortressMs, firstStepMs)} t_spawner_seen=${relSec(spawnerSeenMs, firstStepMs)} t_first_blaze_hit=${relSec(firstBlazeHitMs, firstStepMs)} t_first_blaze_kill=${relSec(firstBlazeKillMs, firstStepMs)} t_first_rod=${relSec(firstRodMs, firstStepMs)} rods_timeline=${rodsTimeline}`,
  );

  const killParts = [`blaze=${kills.get("blaze") || 0}`];
  for (const mob of [...kills.keys()].filter((mob) => mob !== "blaze" && kills.get(mob) > 0).sort()) {
    killParts.push(`${mob}=${kills.get(mob)}`);
  }
  out.push(`kills_by_mob: ${killParts.join(" ")}`);

  let pack16 = 0;
  let pack6 = 0;
  let swings = 0;
  let rodOk = 0;
  let rodEmpty = 0;
  let lastRods = null;
  for (const step of steps) {
    if ((step.bCount ?? 0) >= 1 && Number.isFinite(step.bDist)) {
      if (step.bDist <= 16) pack16 += step.sec;
      if (step.bDist <= 6) pack6 += step.sec;
    }
    const raw = step.msgRaw.toLowerCase();
    if (!raw.includes("abort") && /shielded melee|blaze melee|poke|defensive-swing|fight blaze/.test(raw)) swings += 1;
    if (raw.includes("blaze rod pickup")) {
      const plus = /blaze rod pickup \+\d+/.test(raw);
      const grew = step.rods != null && lastRods != null && step.rods > lastRods;
      if (plus || grew) rodOk += 1;
      else rodEmpty += 1;
    }
    if (step.rods != null) lastRods = step.rods;
  }
  out.push(`spawner_engagement: pack<=16m=${Math.round(pack16)}s pack<=6m=${Math.round(pack6)}s swings_split5=${swings} rod_pickups=ok:${rodOk}/empty:${rodEmpty}`);

  out.push("### branch counters");
  const contact = {
    shielded_melee: countSteps(steps, /blaze shielded melee/),
    contact_step: countSteps(steps, /contact step/),
    partial_poke: countSteps(steps, /crossfire shielded poke/),
    defensive_swing: countSteps(steps, /defensive-swing/),
    fight_blaze: countSteps(steps, /(?:^|\s)fight blaze\b|blaze fight\b/),
    blaze_melee: countSteps(steps, /\bblaze melee\b(?!-|\s*abort)/),
  };
  const brakes = {
    crowd_hold: countSteps(steps, /crowd-approach-hold|crowd-contact-hold/),
    pack_close: countLines(clearLines, /pack-close/),
    crossfire_hold: countSteps(steps, /crossfire shield hold/),
    abort_crossfire: countSteps(steps, /abort crossfire/),
    stall_break: countSteps(steps, /stall-break/),
    reposition: countSteps(steps, /reposition/),
    exit_walloff: countSteps(steps, /exit walloff/),
    course_hold: countLines(clearLines, /fortress course hold/),
    unreachable: countSteps(steps, /unreachable/),
    farm_noop: countLines(clearLines, /\[blaze\] farm no-op/),
  };
  out.push(`contact: ${Object.keys(contact).map((key) => `${key}=${contact[key]}`).join(" ")}`);
  out.push(`brakes: ${Object.keys(brakes).map((key) => `${key}=${brakes[key]}`).join(" ")}`);

  const demotes = [];
  for (const line of clearLines) {
    const demote = parseDemote(line);
    if (demote) demotes.push(demote);
  }
  if (demotes.length) {
    out.push("### spawner demote context");
    for (const demote of demotes) {
      const before = steps.filter((step) => step.ts != null && demote.ts != null && step.ts <= demote.ts);
      const in20 = before.filter((step) => demote.ts - step.ts <= 20000);
      const ctx = in20[in20.length - 1] || before[before.length - 1] || null;
      const y = ctx?.posParts?.[1];
      const dy = Number.isFinite(demote.y) && Number.isFinite(y) ? demote.y - y : "?";
      const prev3 = in20.slice(-3).map((step) => clip(step.msgNorm, 80));
      out.push(
        `${hmsFromIso(demote.iso)} reason=${clip(demote.reason, 70)} ttl=${demote.ttl} | pos=@${ctx?.pos ?? "?"} dy=${dy} b=${ctx?.bToken ?? "?"} hp=${fmtNum(ctx?.hp)} food=${fmtNum(ctx?.food)} | prev3: ${prev3.length ? prev3.join(" -> ") : "?"}`,
      );
    }
  }

  out.push(...buildPostMortem(clearLines, steps, latestLines, deathsArg));
  process.stdout.write(`${out.join("\n")}\n`);
}

try {
  main();
} catch (err) {
  process.stdout.write(`### normalized top-12 & time budget\nmetrics unavailable: ${String(err?.message || err)}\n`);
}
