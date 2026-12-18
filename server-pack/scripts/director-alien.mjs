#!/usr/bin/env node
/**
 * Живая проверка охотников M16 на настоящем Paper 1.21.1-133: Директор show-сервиса в режиме «Чужой»
 * (SHOW_DIRECTOR_STYLE=alien), плагин MaincraftBridge исполняет его кадры, стример — бот Mineflayer.
 *
 *   node server-pack/scripts/director-alien.mjs --accept-eula [--seeds 20261212,8675309] [--walk 40] [--sneak 20]
 *        [--fight 120] [--json <файл>] [--keep]
 *
 * --accept-eula обязателен: запуская сервер Minecraft, вы соглашаетесь с Minecraft EULA (https://aka.ms/MinecraftEULA).
 * Изоляция как в paper-it.mjs: временный каталог, только 127.0.0.1, случайные порты (25565 запрещён), offline-mode,
 * случайный секрет моста только в окружении процесса сервера. Мир обычный (лес ночью), doMobSpawning false: все мобы
 * на сцене — охотники Директора. На каждый сид — свой сервер и свой show-сервис.
 *
 * Стример не бессмертен: Сопротивление II и лечение, когда здоровья меньше 12, — удары охотников настоящие, угроза
 * растёт от настоящего урона; точка возрождения — на сцене. Сценарий стримера:
 *   0. сразу после SHOW, пока охотников ещё нет, ставит блок: событие bot_placed должно дойти до Директора и без мобов;
 *   1. ходит по квадрату и через раз бежит (шаги — шумы для охотников);
 *   2. крадётся на месте (плагин сообщает Директору «крадётся»);
 *   3. ставит три блока и дерётся кулаками с теми, кто подошёл, подпрыгивая (приземление — шум).
 * В конце окна стример уходит в режим наблюдателя (удары больше невозможны), и через 1.5 с, когда дошли все ack,
 * снимается статистика плагина: число ударов в событиях сверяется с его счётчиком точно.
 * Проверки:
 *   - на сцене не больше 3 охотников (телеметрия плагина и сам Директор);
 *   - каждый удар охотника по стримеру — после предупреждения ≥ 10 тиков: плагин пишет длину предупреждения в событие
 *     bot_hurt; удар без неё или короче — провал. Независимо, по часам сервиса: от отправки приказа windup этому мобу
 *     до ack с ударом — не меньше 0.4 с;
 *   - удары вообще были (охотники не беззубые), Директор слал windup и lunge, плагин их принял;
 *   - плагин передал шумы стримера и его состояние (крадётся — и перестал), Директор их получил;
 *   - охотник уходил в тень (выдохся или пик угрозы); исчезновения и возвращения — в отчёте;
 *   - каждый блок стримера — событие bot_placed Директору (и тот, что поставлен без охотников на сцене), плагин их учёл;
 *   - в CLEAN RUN охотники убраны и временных блоков мобов не осталось;
 *   - TPS ≥ 19.5, P99 MSPT < 35 мс, ошибок цикла Директора и плагина нет.
 * Код выхода 0 — все проверки прошли.
 */
import { rmSync, writeFileSync } from "node:fs";
import { join, resolve, basename, dirname } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";
import { paperBuild, pluginJar, connectBot, until, sleep, VERSION, BUILD, BOT } from "./paper-it.mjs";
import { bootServer, pluginStats, placeStreamer, startDirectorService, settle, tickRate, diffMap, KINDS, DEFAULT_SEEDS } from "./director-stress.mjs";
import { BridgeClient } from "../../modules/bridge/src/client.js";
import { issueToken } from "../../modules/bridge/src/token.js";
import { percentile } from "../../modules/core/src/stats.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
export const ALIEN_THRESH = Object.freeze({ tps: 19.5, msptP99: 35, huntersMax: 3, minWindupTicks: 10, minWindupMs: 400 });

const r2 = (v) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 100) / 100);
const span = (xs) => (xs.length ? { min: Math.min(...xs), median: percentile(xs, 50), max: Math.max(...xs) } : null);

/**
 * Перехват команд Директора к плагину (только для проверки): режимы приказов, способности, события из ack и удары по
 * стримеру — с длиной предупреждения от плагина и временем от приказа windup этому мобу по часам сервиса.
 */
export function tapDirector(upstream, now = () => performance.now()) {
  const orig = upstream.control;
  const tap = { frames: 0, orders: 0, modes: {}, abilities: {}, looks: 0, events: {}, hits: [], hurt: [], lastMode: new Map(), episodes: [], recent: new Map() };
  // Заход моба: от первого windup до следующего windup. Был ли рывок (и когда приказан), сколько ударов, бил ли моба
  // стример в стойке и в рывке.
  const latest = (id) => tap.recent.get(id) ?? null;
  upstream.control = function (type, data, opts) {
    const p = orig.call(this, type, data, opts);
    if (type !== "control.director" || data?.op !== "frame") return p;
    const at = now();
    tap.frames++;
    // События в ack кадра случились в плагине до его приказов (DirectorHost.frame применяет приказы и отдаёт
    // накопленное раньше). Удар из рывка мог прийти в ack кадра, где этому мобу уже новый windup, — он относится к
    // заходу, открытому до кадра.
    const before = new Map(tap.recent);
    for (const o of data.orders ?? []) {
      tap.orders++;
      tap.modes[o.mode] = (tap.modes[o.mode] ?? 0) + 1;
      if (o.look) tap.looks++;
      if (o.ability?.type) tap.abilities[o.ability.type] = (tap.abilities[o.ability.type] ?? 0) + 1;
      // плагин начинает предупреждение с первого windup после любого другого режима (StrikeGuard.windup)
      if (o.mode === "windup" && tap.lastMode.get(o.id) !== "windup") {
        const ep = { id: o.id, windupAt: at, lungeAt: null, hits: 0, hurtWindup: 0, hurtLunge: 0 };
        tap.episodes.push(ep);
        tap.recent.set(o.id, ep);
      } else if (o.mode === "lunge") {
        const ep = latest(o.id);
        if (ep && ep.lungeAt == null) ep.lungeAt = at;
      }
      tap.lastMode.set(o.id, o.mode);
    }
    return p.then((ack) => {
      const t = now();
      for (const e of ack?.ok && Array.isArray(ack.data?.events) ? ack.data.events : []) {
        tap.events[e.type] = (tap.events[e.type] ?? 0) + 1;
        if (e.type === "mob_hurt" && e.byBot === true) {
          const ep = before.get(e.id);
          if (ep) ep[ep.lungeAt != null ? "hurtLunge" : "hurtWindup"]++;
        }
        if (e.type !== "bot_hurt") continue;
        const rec = { via: e.via, by: e.by ?? null, amount: e.amount, windup: Number.isInteger(e.windup) ? e.windup : null };
        if (e.via === "melee" && e.by != null) {
          const ep = before.get(e.by);
          rec.sinceWindupMs = ep ? Math.round(t - ep.windupAt) : null;
          tap.hits.push(rec);
          if (ep) ep.hits++;
        } else tap.hurt.push(rec);
      }
      return ack;
    });
  };
  return {
    tap,
    restore() {
      upstream.control = orig;
    },
    /** Удары охотников: сколько, длина предупреждения, без отметки, короче порога. */
    summary(minTicks, minMs) {
      const ticks = tap.hits.map((h) => h.windup).filter((w) => w != null);
      const ms = tap.hits.map((h) => h.sinceWindupMs).filter((w) => w != null);
      return {
        melee: tap.hits.length,
        unstamped: tap.hits.filter((h) => h.windup == null).length,
        short: tap.hits.filter((h) => h.windup != null && h.windup < minTicks).length,
        windupTicks: span(ticks),
        noOrder: tap.hits.filter((h) => h.sinceWindupMs == null).length,
        shortMs: tap.hits.filter((h) => h.sinceWindupMs != null && h.sinceWindupMs < minMs).length,
        sinceWindupMs: span(ms),
        damage: r2(tap.hits.reduce((s, h) => s + (+h.amount || 0), 0)),
        other: tap.hurt.reduce((m, h) => ((m[h.via] = (m[h.via] ?? 0) + 1), m), {}),
        // каждый удар: моб, урон, стойка по плагину (тики) и от приказа windup до ack (мс)
        list: tap.hits.map((h) => ({ by: h.by, amount: r2(h.amount), windup: h.windup, sinceWindupMs: h.sinceWindupMs ?? null })),
      };
    },
    /**
     * Заходы, начатые до until (конец окна): сколько дошли до рывка, рывков с ударом; заходы без рывка и рывки без
     * удара — бил ли стример моба. Рывок, приказанный после until, не считается: стример уже наблюдатель.
     */
    episodes(until = Infinity) {
      const all = tap.episodes.filter((ep) => ep.windupAt <= until);
      const lunged = all.filter((ep) => ep.lungeAt != null && ep.lungeAt <= until);
      const missed = lunged.filter((ep) => ep.hits === 0);
      const noLunge = all.filter((ep) => !lunged.includes(ep));
      const touched = (ep) => ep.hurtWindup + ep.hurtLunge > 0;
      // рывок в последнюю секунду окна мог не успеть: стример стал наблюдателем раньше удара
      const late = (ep) => ep.lungeAt > until - 1000;
      return {
        windups: all.length,
        lunged: lunged.length,
        hit: lunged.length - missed.length,
        doubleHits: lunged.filter((ep) => ep.hits > 1).length,
        noLunge: { total: noLunge.length, botHitMob: noLunge.filter(touched).length },
        missed: {
          total: missed.length,
          late: missed.filter(late).length,
          botHitMob: missed.filter((ep) => !late(ep) && touched(ep)).length,
          untouched: missed.filter((ep) => !late(ep) && !touched(ep)).length,
        },
      };
    },
  };
}

/** Ближайший охотник в досягаемости кулака. */
function nearestHunter(bot, reach = 3.1) {
  let best = null;
  let bd = reach;
  for (const e of Object.values(bot.entities)) {
    if (e === bot.entity || !KINDS.has(e.name)) continue;
    const d = e.position.distanceTo(bot.entity.position);
    if (d < bd) {
      bd = d;
      best = e;
    }
  }
  return best;
}

/** Стример: Сопротивление II и сытость (снова после возрождения); лечение, когда здоровья меньше 12. */
async function streamer(ctx) {
  const bot = await connectBot(ctx.mcPort, ctx.obs);
  const arm = () => {
    ctx.server.command(`effect give ${BOT} minecraft:resistance infinite 1 true`);
    ctx.server.command(`effect give ${BOT} minecraft:saturation infinite 0 true`);
  };
  arm();
  bot.on("death", () => ctx.obs.deaths++);
  bot.on("spawn", () => setTimeout(arm, 500));
  ctx.heal = setInterval(() => {
    if (bot.health > 0 && bot.health < 12) {
      ctx.server.command(`effect give ${BOT} minecraft:instant_health 1 1 true`);
      ctx.obs.heals++;
    }
  }, 1000);
  return bot;
}

/** Поставить блок земли в двух клетках от стримера (на землю): true — поставлен. */
async function placeBeside(bot, vec3) {
  const dirt = bot.inventory.items().find((i) => i.name === "dirt");
  if (!dirt) return false;
  await bot.equip(dirt, "hand");
  const p = bot.entity.position.floored();
  for (const [dx, dz] of [
    [2, 0],
    [0, 2],
    [-2, 0],
    [0, -2],
    [2, 2],
    [-2, -2],
    [2, -2],
    [-2, 2],
  ]) {
    const below = bot.blockAt(vec3(p.x + dx, p.y - 1, p.z + dz));
    const at = bot.blockAt(vec3(p.x + dx, p.y, p.z + dz));
    if (!below || !at || below.boundingBox !== "block" || at.name !== "air") continue;
    try {
      await bot.placeBlock(below, vec3(0, 1, 0));
      return true;
    } catch {
      // не видно грань или мешает сущность — следующая клетка
    }
  }
  return false;
}

/** Один сид: свой Paper и show-сервис, сценарий стримера, проверки (check), отчёт сида. */
async function runSeed(seed, opts, check, { paper, plugin, vec3 }) {
  const report = { seed };
  const ctx = { seed, telemetry: [], obs: { spawns: [], gone: [], chat: [], deaths: 0, heals: 0 } };
  const kill = () => {
    if (ctx.server?.proc && !ctx.server.exit) ctx.server.proc.kill("SIGKILL");
  };
  process.on("exit", kill);
  let tool = null;
  let svc = null;
  let tapped = null;
  try {
    Object.assign(ctx, await bootServer({ seed, paper, plugin, motd: "maincraft director-alien", log: console.log }));
    check(`сервер с обычным миром запущен (${ctx.bootS} с)`, true);
    const exp = Math.floor(Date.now() / 1000) + 12 * 3600;
    tool = new BridgeClient({
      url: ctx.url,
      token: issueToken(ctx.secret, { role: "tool", exp, sub: "director-alien" }),
      role: "tool",
      onMessage: (m) => {
        if (m.t === "telemetry.server") ctx.telemetry.push({ at: Date.now(), tick: m.tick, ts: m.ts, d: m.d });
      },
    });
    tool.start();
    ctx.bot = await streamer(ctx);
    await until(() => ctx.telemetry.length >= 3, 15_000, 100);
    report.place = await placeStreamer(ctx, "forest", console.log);
    const { x, y, z } = report.place;
    ctx.server.command(`spawnpoint ${BOT} ${x} ${y} ${z}`);
    ctx.server.command("kill @e[type=!minecraft:player]");
    ctx.server.command(`give ${BOT} minecraft:dirt 8`);
    report.settle = await settle(ctx);
    console.log(`место (${x}, ${y}, ${z}) ${report.place.biome}; тик стабилен через ${report.settle.s} с`);

    svc = await startDirectorService(ctx, { seedLabel: `alien-${seed}`, mobs: 0, labels: true, extraEnv: { SHOW_DIRECTOR_STYLE: "alien" } });
    const host = svc.service.director;
    tapped = tapDirector(host.upstream);
    const p0 = await pluginStats(ctx.server);
    const sw = await svc.app.control("control.mode", { mode: "show" });
    check("SHOW MODE через show-сервис", sw.ok === true, sw);
    const bot = ctx.bot;
    const fight = { swings: 0, errors: 0, jumps: 0, placed: 0, placedNoHunters: 0 };
    // блок, пока на сцене нет ни одного охотника (до первого появления): событие bot_placed всё равно нужно Директору
    if (await until(() => host.counts.acked >= 1 && host.live.alive() === 0, 3000, 20)) {
      if (host.live.alive() === 0 && (await placeBeside(bot, vec3))) {
        fight.placed++;
        fight.placedNoHunters++;
      }
    }
    const w0 = Date.now();
    const smp = { alivePlugin: [], aliveHost: [], sneakSeen: 0, sneakSamples: 0, sneakAfter: null, menaceMax: 0, phases: {}, firstHunterS: null };
    let lastSwing = 0;
    let lastJump = 0;
    let turnAt = 0;
    let yaw = bot.entity.yaw;
    let placedTried = false;
    const total = opts.walk + opts.sneak + opts.fight;
    while (Date.now() - w0 < total * 1000) {
      const s = (Date.now() - w0) / 1000;
      const now = Date.now();
      if (!bot.entity || !(bot.health > 0)) {
        await sleep(250);
        continue;
      }
      if (s < opts.walk) {
        // по квадрату: поворот на 90° каждые 3 с, бег через раз (по 6 с)
        if (now - turnAt > 3000) {
          turnAt = now;
          yaw += Math.PI / 2;
          await bot.look(yaw, 0, true);
          bot.setControlState("sprint", Math.floor(s / 6) % 2 === 1);
        }
        bot.setControlState("forward", true);
        bot.setControlState("jump", !!bot.entity.isCollidedHorizontally);
      } else if (s < opts.walk + opts.sneak) {
        bot.setControlState("forward", false);
        bot.setControlState("sprint", false);
        bot.setControlState("jump", false);
        bot.setControlState("sneak", true);
        // первые 2 с — ack с новым состоянием ещё в пути
        if (s > opts.walk + 2) {
          smp.sneakSamples++;
          if (host.live.bot.sneaking) smp.sneakSeen++;
        }
      } else {
        bot.setControlState("sneak", false);
        if (smp.sneakAfter === null && s > opts.walk + opts.sneak + 2) smp.sneakAfter = host.live.bot.sneaking;
        if (!placedTried) {
          placedTried = true;
          for (let k = 0; k < 3; k++) if (await placeBeside(bot, vec3)) fight.placed++;
        }
        // все охотники в тени: стример строит стену, пока его не видят — Директор знает и это (привычка «стены»)
        if (fight.placedNoHunters < 2 && host.live.alive() === 0 && ctx.telemetry.at(-1)?.d.director === 0 && (await placeBeside(bot, vec3))) {
          fight.placed++;
          fight.placedNoHunters++;
        }
        const h = nearestHunter(bot);
        if (h && now - lastSwing > 650) {
          lastSwing = now;
          try {
            await bot.lookAt(h.position.offset(0, h.height * 0.8, 0), true);
            bot.attack(h);
            fight.swings++;
          } catch {
            fight.errors++;
          }
        }
        // подпрыгнуть раз в 2 с: приземление — шум для охотников
        if (now - lastJump > 2000) {
          lastJump = now;
          bot.setControlState("jump", true);
          setTimeout(() => bot.setControlState("jump", false), 250);
          fight.jumps++;
        }
      }
      const tel = ctx.telemetry.at(-1);
      if (tel) smp.alivePlugin.push(tel.d.director ?? 0);
      const alive = host.live.alive();
      smp.aliveHost.push(alive);
      if (alive > 0 && smp.firstHunterS === null) smp.firstHunterS = r2(s);
      const st = host.live.state();
      smp.menaceMax = Math.max(smp.menaceMax, st.menace);
      smp.phases[st.phase] = (smp.phases[st.phase] ?? 0) + 1;
      await sleep(250);
    }
    for (const c of ["forward", "sprint", "jump", "sneak"]) bot.setControlState(c, false);
    const w1 = Date.now();
    const wEnd = performance.now();
    const live = host.live.state();
    const st = host.status();
    // удары дальше невозможны; через 1.5 с все события ударов уже пришли в ack — счёт плагина сравним точно
    ctx.server.command(`gamemode spectator ${BOT}`);
    await sleep(1500);
    const p1 = await pluginStats(ctx.server);
    const d0 = p0?.director ?? {};
    const d1 = p1?.director ?? {};
    const tel = ctx.telemetry.filter((t) => t.at > w0 && t.at <= w1);
    const ms = tel.flatMap((t) => t.d.msptLast ?? []);
    const strikes = diffMap(d0.strikes, d1.strikes);
    const noises = diffMap(d0.noises, d1.noises);
    const hits = tapped.summary(ALIEN_THRESH.minWindupTicks, ALIEN_THRESH.minWindupMs);
    const tap = tapped.tap;
    Object.assign(report, {
      windowS: r2((w1 - w0) / 1000),
      tps: r2(tickRate(tel)),
      mspt: ms.length ? { p50: r2(percentile(ms, 50)), p99: r2(percentile(ms, 99)), max: r2(Math.max(...ms)) } : null,
      alive: { pluginMax: Math.max(0, ...smp.alivePlugin), hostMax: Math.max(0, ...smp.aliveHost), firstHunterS: smp.firstHunterS },
      sneak: { seen: smp.sneakSeen, samples: smp.sneakSamples, after: smp.sneakAfter },
      menaceMax: r2(smp.menaceMax),
      phases: smp.phases,
      strikes,
      noises,
      hits,
      // доля рывков, кончившихся ударом (рывок без удара: стример отбросил моба кулаком или отошёл)
      lungeHitRate: live.stats.lunges > 0 ? r2(hits.melee / live.stats.lunges) : null,
      episodes: tapped.episodes(wEnd),
      frames: { sent: tap.frames, orders: tap.orders, modes: tap.modes, looks: tap.looks, abilities: tap.abilities, events: tap.events },
      plugin: {
        spawned: (d1.spawned ?? 0) - (d0.spawned ?? 0),
        errors: (d1.errors ?? 0) - (d0.errors ?? 0),
        droppedEvents: (d1.droppedEvents ?? 0) - (d0.droppedEvents ?? 0),
        abilitiesDone: diffMap(d0.abilities?.done, d1.abilities?.done),
        abilitiesRefused: diffMap(d0.abilities?.refused, d1.abilities?.refused),
        streamerBlocks: d1.abilities?.streamerBlocks ?? 0,
        tickP99Ms: d1.tickP99Ms,
        frameP99Ms: d1.frameP99Ms,
      },
      director: {
        style: live.style,
        menace: live.menace,
        phase: live.phase,
        senses: live.senses,
        alien: live.alien ? { area: live.alien.area, branches: live.alien.branches, backstage: live.alien.backstage, stats: live.alien.stats, profile: live.alien.profile } : null,
        live: { windups: live.stats.windups, lunges: live.stats.lunges, engaged: live.stats.engaged, spawned: live.stats.spawned, despawned: live.stats.despawned, events: live.stats.events, terrain: live.stats.terrain, reanchors: live.stats.reanchors },
        loopMs: st.loopMs,
        lateMs: st.lateMs,
        rttMs: st.rttMs,
        counts: st.counts,
        lastError: st.lastError,
        tuner: st.tuner,
      },
      bot: { ...fight, deaths: ctx.obs.deaths, heals: ctx.obs.heals },
    });

    const a = live.alien?.stats ?? {};
    check("режим «Чужой»: Директор в стиле alien", live.style === "alien", live.style);
    check(
      `охотников на сцене от 1 до ${ALIEN_THRESH.huntersMax} (плагин и Директор)`,
      report.alive.pluginMax >= 1 && report.alive.pluginMax <= ALIEN_THRESH.huntersMax && report.alive.hostMax <= ALIEN_THRESH.huntersMax,
      report.alive,
    );
    check("Директор слал предупреждения и рывки, плагин их принял", live.stats.windups >= 3 && live.stats.lunges >= 1 && (strikes.windups ?? 0) >= 1, { windups: live.stats.windups, lunges: live.stats.lunges, plugin: strikes });
    check("удары охотников по стримеру были (охотники не беззубые)", hits.melee >= 1 && (strikes.allowed ?? 0) >= 1, { hits: hits.melee, allowed: strikes.allowed ?? 0 });
    check(`каждый удар — после предупреждения ≥ ${ALIEN_THRESH.minWindupTicks} тиков (отметка плагина)`, hits.melee >= 1 && hits.unstamped === 0 && hits.short === 0, hits);
    check(`и по часам сервиса: от приказа windup до удара ≥ ${ALIEN_THRESH.minWindupMs} мс`, hits.melee >= 1 && hits.noOrder === 0 && hits.shortMs === 0, { noOrder: hits.noOrder, shortMs: hits.shortMs, sinceWindupMs: hits.sinceWindupMs });
    check("ударов в событиях столько же, сколько разрешил плагин", hits.melee === (strikes.allowed ?? 0) && report.plugin.droppedEvents === 0, { hits: hits.melee, allowed: strikes.allowed ?? 0, dropped: report.plugin.droppedEvents });
    check("плагин сообщил состояние стримера: крадётся — и перестал", live.senses.plugin === true && smp.sneakSamples > 0 && smp.sneakSeen === smp.sneakSamples && smp.sneakAfter === false, report.sneak);
    check("шумы стримера: плагин пропустил, Директор получил", (noises.passed ?? 0) >= 1 && (tap.events.noise ?? 0) >= 1, { noises, events: tap.events.noise ?? 0 });
    check("охотник уходил в тень (выдохся или пик угрозы)", (a.backstage ?? 0) >= 1, a);
    check(
      "каждый блок стримера — событие bot_placed Директору (и когда охотники в тени), плагин их учёл",
      fight.placedNoHunters >= 1 && (tap.events.bot_placed ?? 0) === fight.placed && report.plugin.streamerBlocks >= fight.placed,
      { placed: fight.placed, placedNoHunters: fight.placedNoHunters, events: tap.events.bot_placed ?? 0, streamerBlocks: report.plugin.streamerBlocks },
    );
    check(`TPS окна ≥ ${ALIEN_THRESH.tps}`, report.tps >= ALIEN_THRESH.tps, report.tps);
    check(`P99 MSPT < ${ALIEN_THRESH.msptP99} мс`, report.mspt != null && report.mspt.p99 < ALIEN_THRESH.msptP99, report.mspt);
    check("ошибок цикла Директора и плагина нет", st.counts.errors === 0 && report.plugin.errors === 0, { errors: st.counts.errors, lastError: st.lastError, plugin: report.plugin.errors });

    const back = await svc.app.control("control.mode", { mode: "clean" });
    const gone = await until(() => ctx.telemetry.at(-1)?.d.mode === "clean" && ctx.telemetry.at(-1)?.d.director === 0, 10_000, 200);
    const p2 = await pluginStats(ctx.server);
    report.afterClean = { director: ctx.telemetry.at(-1)?.d.director ?? null, tempBlocks: p2?.director?.abilities?.tempBlocks ?? null, reverted: p2?.director?.abilities?.reverted ?? null };
    check("CLEAN RUN: охотники убраны, временных блоков мобов нет", back.ok === true && !!gone && report.afterClean.tempBlocks === 0, { back, ...report.afterClean });
    console.log(
      `  TPS ${report.tps}, MSPT p99 ${report.mspt?.p99} мс; охотников ≤ ${report.alive.pluginMax}, первый через ${report.alive.firstHunterS} с; ` +
        `рывков ${live.stats.lunges}, ударов ${hits.melee} (${report.lungeHitRate}; мимо ${report.episodes.missed.total}: в конце окна ${report.episodes.missed.late}, моба бил стример ${report.episodes.missed.botHitMob}, без причины ${report.episodes.missed.untouched}), ` +
        `блоков ${fight.placed} (без охотников ${fight.placedNoHunters}), предупреждение ${hits.windupTicks?.min}–${hits.windupTicks?.max} тиков (медиана ${hits.windupTicks?.median}), ` +
        `от приказа ${hits.sinceWindupMs?.min}–${hits.sinceWindupMs?.max} мс; отказано ${strikes.refused ?? 0}, сквозь стену ${strikes.throughWall ?? 0}; ` +
        `шумы ${noises.passed ?? 0} (далеко ${noises.far ?? 0}); в тень ${a.backstage ?? 0}, исчезли ${a.vanished ?? 0}, вернулись ${a.returned ?? 0}; ` +
        `смертей стримера ${ctx.obs.deaths}, лечений ${ctx.obs.heals}`,
    );
  } catch (e) {
    check("прогон без исключений", false, e?.stack ?? String(e));
  } finally {
    if (ctx.heal) clearInterval(ctx.heal);
    tapped?.restore();
    if (svc) await svc.close();
    tool?.stop();
    try {
      ctx.bot?.quit();
    } catch {
      // бот уже отключён
    }
    if (ctx.server) {
      const ex = await ctx.server.stop();
      check("сервер остановлен чисто", ex && !ex.killed, ex);
    }
    process.off("exit", kill);
    if (ctx.dir && !opts.keep) rmSync(ctx.dir, { recursive: true, force: true });
    else if (ctx.dir) console.log(`каталог сервера сохранён: ${ctx.dir}`);
  }
  return report;
}

async function main() {
  const args = process.argv.slice(2);
  const opt = (n, d = null) => {
    const i = args.indexOf(`--${n}`);
    return i >= 0 ? args[i + 1] : d;
  };
  if (!args.includes("--accept-eula")) {
    console.error("Проверка запускает сервер Minecraft: нужен флаг --accept-eula (согласие с https://aka.ms/MinecraftEULA).");
    process.exit(2);
  }
  const seeds = String(opt("seeds", opt("seed", DEFAULT_SEEDS.join(","))))
    .split(",")
    .map((x) => Number(x.trim()))
    .filter(Number.isFinite);
  const opts = { seeds, walk: Number(opt("walk", "40")), sneak: Number(opt("sneak", "20")), fight: Number(opt("fight", "120")), keep: args.includes("--keep") };
  const jsonOut = opt("json");
  const checks = [];
  const report = { paper: `${VERSION}-${BUILD}`, opts, thresholds: ALIEN_THRESH, seeds: [] };
  const paper = await paperBuild();
  const plugin = pluginJar();
  report.plugin = basename(plugin);
  const Vec3 = createRequire(join(ROOT, "agent/package.json"))("vec3").Vec3;
  const vec3 = (x, y, z) => new Vec3(x, y, z);
  const t0 = Date.now();
  for (const seed of seeds) {
    console.log(`\n=== сид ${seed} ===`);
    const check = (name, ok, detail) => {
      checks.push({ seed, name, ok: Boolean(ok), ...(detail !== undefined ? { detail } : {}) });
      console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok || detail === undefined ? "" : ` — ${typeof detail === "string" ? detail : JSON.stringify(detail)}`}`);
    };
    report.seeds.push(await runSeed(seed, opts, check, { paper, plugin, vec3 }));
  }
  report.totalS = r2((Date.now() - t0) / 1000);
  report.pass = checks.length > 0 && checks.every((c) => c.ok);
  report.checks = checks.length;
  report.failed = checks.filter((c) => !c.ok);
  if (jsonOut) writeFileSync(resolve(jsonOut), `${JSON.stringify({ ...report, all: checks }, null, 2)}\n`);
  console.log(`${report.pass ? "PASS" : "FAIL"} ${checks.filter((c) => c.ok).length}/${checks.length} за ${report.totalS} с`);
  return report;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const report = await main();
  process.exitCode = report?.pass ? 0 : 1;
}
