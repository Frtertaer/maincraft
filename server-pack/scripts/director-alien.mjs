#!/usr/bin/env node
/**
 * Живая проверка охотников M16 на настоящем Paper 1.21.1-133: Директор show-сервиса в режиме «Чужой»
 * (SHOW_DIRECTOR_STYLE=alien), плагин MaincraftBridge исполняет его кадры, стример — бот Mineflayer.
 *
 *   node server-pack/scripts/director-alien.mjs --accept-eula [--seeds 20261212,8675309] [--walk 40] [--sneak 20]
 *        [--fight 120] [--habits 480] [--json <файл>] [--keep]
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
 *   3. у места боя загорается фонарь (командой сервера: ночью в лесу темно, и без света охотник видит стримера в 5 раз
 *      хуже — ударов за окно то 0, то 3); стример ставит три блока и дерётся кулаками с теми, кто подошёл,
 *      подпрыгивая (приземление — шум); отбивается он через раз по 10 с (FIGHT_GUARD), иначе отбрасывает почти каждого
 *      охотника до удара.
 * Если за окно боя у Директора меньше 3 предупреждений, нет рывка или нет ни одного удара, окно продлевается на 60 с,
 * не больше двух раз (FIGHT_EXTRA): число заходов за 120 с случайно, а судить надо поведение, а не везение.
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
 * Затем фаза привычек (--habits — её предел в секундах, 0 — пропустить): свой show-сервис (счётчики привычек с нуля)
 * и подставной LLM на 127.0.0.1 (протокол ollama), который на запрос профиля охотников отвечает FAKE_PROFILE.
 * Командами fill рядом строятся хижина (тёмный угол, дверь 2 × 2) и освещённый пруд. Стример прячется в угол
 * хижины, пока не будет трёх засчитанных эпизодов «прятался» (или ветка не откроется раньше от LLM), потом ждёт
 * охотника на берегу и переплывает пруд, пока не будет трёх эпизодов «убегал по воде». Проверки:
 *   - профиль от LLM принят с теми же числами; ветки в нём, пока привычка не доказана (< 2 эпизодов), отброшены;
 *     в запросах к LLM — только профиль, счётчики привычек и сводка сессии без смертей игрока;
 *   - ветки check_hideouts и wait_exit открылись от поведения стримера;
 *   - место укрытия запомнено в координатах мира (у угла хижины), и после ветки охотник кладёт его в план поиска
 *     и доходит до него (счётчики spotsPlanned, spotsVisited), пока стример прячется за хижиной невидимым; окно, в
 *     котором охотник нашёл стримера раньше места, не считается (до 5 окон, в окно — когда у укрытия нет мобов) —
 *     проверяется память мест, а не погоня;
 *   - после ветки wait_exit охотник ближнего боя ждал у выхода из воды (exitWaits), а не плыл следом;
 *   - те же правила честности (удар только после предупреждения), TPS/MSPT, ошибок нет, CLEAN RUN.
 * Код выхода 0 — все проверки прошли.
 */
import http from "node:http";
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
import { MOBS } from "../../modules/ai-director/src/mobs.js";
import { WATER } from "../../modules/ai-director/src/grid.js";
import { printCheck } from "./checks.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
export const ALIEN_THRESH = Object.freeze({ tps: 19.5, msptP99: 35, huntersMax: 3, minWindupTicks: 10, minWindupMs: 400 });

/**
 * Окно боя длится opts.fight с, но заходов охотников за 120 с бывает от 1 до 12: стример бьёт кулаком каждого, кто
 * подошёл ближе 3.1 блока, и отбрасывает его раньше, чем тот дотянется (досягаемость охотника ~1.4 блока). Изредка
 * за окно выходит один заход или все рывки сбиты — проверки «предупреждения и рывки были» и «удары были» падали
 * примерно в 1 прогоне из 10 при честном поведении. Тогда окно продлевается на FIGHT_EXTRA.seconds, не больше
 * FIGHT_EXTRA.max раз; число продлений и их причина — в отчёте. Проверки те же и по всему окну.
 */
export const FIGHT_EXTRA = Object.freeze({ seconds: 60, max: 2 });

/** Прятки после ветки check_hideouts: окон не больше HIDE_WINDOWS; входить, когда у behind нет мобов ближе HIDE_CLEAR. */
const HIDE_WINDOWS = 5;
const HIDE_CLEAR = 8;

/**
 * Стример в бою отбивается кулаком не всё время, а через раз по FIGHT_GUARD.seconds: в «защите» бьёт каждого ближе
 * 3.1 блока раз в 650 мс, в остальное время строит, прыгает и не бьёт. Отбиваясь без перерыва, он отбрасывал почти
 * каждого охотника до удара: в прогоне fb7d243 за 240 с 9 рывков и 0 ударов, 6 рывков сбиты его кулаком. Так в окне
 * есть и заходы под кулак (рывок сбит — в отчёте), и чистые заходы, по которым судят честность удара.
 */
export const FIGHT_GUARD = Object.freeze({ seconds: 10 });

/** Отбивается ли стример через s секунд от начала боя (чередование по FIGHT_GUARD, начиная с защиты). */
export function guarding(s) {
  return Math.floor(Math.max(0, s) / FIGHT_GUARD.seconds) % 2 === 0;
}

/**
 * Чего не хватает окну боя для проверок «Директор слал предупреждения и рывки» и «удары были»; null — хватает.
 * stats — счётчики Директора (windups, lunges), hits — ударов охотников по стримеру в событиях.
 */
export function fightShort(stats, hits) {
  const why = [];
  if ((stats?.windups ?? 0) < 3) why.push("windups");
  if ((stats?.lunges ?? 0) < 1) why.push("lunges");
  if ((hits ?? 0) < 1) why.push("hits");
  return why.length ? why.join("+") : null;
}

/**
 * Профиль, который возвращает подставной LLM в фазе привычек: числа внутри границ (Директор применяет их как есть),
 * ветки «проверять укрытия» и «ждать у выхода» — Директор оставит их, только когда привычка доказана (≥ 2 эпизода).
 */
export const FAKE_PROFILE = Object.freeze({ aggression: 0.7, curiosity: 0.9, caution: 0.3, menaceThreshold: 0.85, cooldownSec: 15, branches: Object.freeze(["check_hideouts", "wait_exit"]) });
/** Что разрешено в запросе профиля (modules/ai-director/src/profile.js profilePrompt): смертей игрока там нет. */
const PROFILE_SESSION_KEYS = new Set(["minutes", "contacts", "huntersLost", "damageDealt", "hidesBroken", "backstageCycles"]);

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

/**
 * Фонарь рядом со стримером — командой сервера, а не блоком стримера (событий bot_placed не даёт). Ночью в лесу свет у
 * стримера 0, и охотник видит его в 5 раз хуже: подтверждений мало, и число ударов за окно боя скачет от прогона к
 * прогону (на сиде 20261212 — от 0 до 3). У освещённого места боя охотники видят стримера, ударов больше.
 */
async function lightUp(ctx, vec3) {
  const bot = ctx.bot;
  const p = bot.entity.position.floored();
  // кольцо 1, затем кольцо 2 (свет фонаря 15, у стримера 11–14); на уровне ног, ступенью выше или ниже
  const ring = (r) => {
    const out = [];
    for (let dx = -r; dx <= r; dx++) for (let dz = -r; dz <= r; dz++) if (Math.max(Math.abs(dx), Math.abs(dz)) === r) out.push([dx, dz]);
    return out;
  };
  for (const [dx, dz] of [...ring(1), ...ring(2)]) {
    for (const dy of [0, 1, -1]) {
      const below = bot.blockAt(vec3(p.x + dx, p.y + dy - 1, p.z + dz));
      const at = bot.blockAt(vec3(p.x + dx, p.y + dy, p.z + dz));
      // на целый блок, в клетку без столкновений: воздух, трава, папоротник, цветы (в лесу у ног почти всегда растения)
      if (!below || !at || below.boundingBox !== "block" || at.boundingBox !== "empty" || /water|lava/.test(at.name)) continue;
      const q = { x: p.x + dx, y: p.y + dy, z: p.z + dz };
      const r = await ctx.server.query(`setblock ${q.x} ${q.y} ${q.z} minecraft:lantern`, /Changed the block|Could not set the block/i, 5000);
      if (r && /Changed the block/i.test(r.line)) return q;
    }
  }
  return null;
}

/**
 * Подставной LLM (протокол ollama /api/chat) на 127.0.0.1: на запрос профиля охотников (Система A, ProfileTuner)
 * отвечает profile, на запрос реплики моба — короткой репликой. Пишет, что Система A спрашивала: счётчики привычек
 * и ключи сводки сессии (смертей игрока там быть не должно).
 */
export async function fakeLlm(profile = FAKE_PROFILE) {
  const log = { profile: [], persona: 0, other: 0, bad: 0 };
  const srv = http.createServer((req, res) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (c) => {
      body += c;
      if (body.length > 1_000_000) req.destroy();
    });
    req.on("end", () => {
      let msg = null;
      try {
        msg = JSON.parse(body);
      } catch {
        log.bad++;
      }
      const text = (role) => msg?.messages?.find((m) => m.role === role)?.content ?? "";
      const system = text("system");
      let content;
      if (system.includes("настраиваешь характер охотников")) {
        let input = null;
        try {
          input = JSON.parse(text("user"));
        } catch {
          log.bad++;
        }
        log.profile.push({ at: Date.now(), habits: input?.habits ?? null, sessionKeys: Object.keys(input?.session ?? {}), keys: Object.keys(input ?? {}) });
        content = JSON.stringify(profile);
      } else if (system.includes("реплики мобов")) {
        log.persona++;
        content = JSON.stringify({ line: "Я слышу, как ты дышишь.", thought: "Он где-то рядом.", intent: "stalk" });
      } else {
        log.other++;
        content = "{}";
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ model: "stub", message: { role: "assistant", content }, done: true }));
    });
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  return {
    url: `http://127.0.0.1:${srv.address().port}`,
    log,
    async close() {
      srv.closeAllConnections();
      await new Promise((r) => srv.close(r));
    },
  };
}

/** Телепорт стримера и ожидание, пока клиент бота не встал в точку. */
async function tpBot(ctx, p) {
  ctx.server.command(`tp ${BOT} ${p.x} ${p.y} ${p.z}`);
  return until(() => ctx.bot.entity && Math.hypot(ctx.bot.entity.position.x - p.x, ctx.bot.entity.position.z - p.z) < 1 && Math.abs(ctx.bot.entity.position.y - p.y) < 1.5, 10_000, 50);
}

/** Команда fill с ответом сервера: true — блоки поставлены. */
async function fill(ctx, args) {
  const r = await ctx.server.query(`fill ${args}`, /Successfully filled|No blocks were filled|Too many blocks|cannot place|not loaded|Unknown|Incorrect/i, 5000);
  return !!r && /Successfully filled|No blocks were filled/i.test(r.line);
}

/**
 * Площадка для привычек вокруг (x, y, z) — точки стримера (ноги на y, земля на y − 1):
 * - ровная трава 33 × 33 без деревьев;
 * - хижина 7 × 7 на западе: стены и крыша из булыжника, внутри темно, дверь 2 × 2 на восток (паук проходит).
 *   Прятаться — в дальнем от двери углу;
 * - пруд 7 × 7 глубиной 2 на востоке в каменной чаше, по углам фонари (у воды светло — охотник видит стримера).
 *   Стример ждёт на западном берегу и плывёт на восточный.
 */
async function buildHabitsArena(ctx, { x, y, z }) {
  const ok = [];
  ok.push(await fill(ctx, `${x - 16} ${y} ${z - 16} ${x + 16} ${y + 10} ${z + 16} minecraft:air`));
  ok.push(await fill(ctx, `${x - 16} ${y - 1} ${z - 16} ${x + 16} ${y - 1} ${z + 16} minecraft:grass_block`));
  ok.push(await fill(ctx, `${x - 13} ${y} ${z - 3} ${x - 7} ${y + 3} ${z + 3} minecraft:cobblestone hollow`));
  ok.push(await fill(ctx, `${x - 12} ${y} ${z - 2} ${x - 8} ${y} ${z + 2} minecraft:air`)); // пол хижины — трава площадки
  ok.push(await fill(ctx, `${x - 7} ${y} ${z} ${x - 7} ${y + 1} ${z + 1} minecraft:air`)); // дверь
  ok.push(await fill(ctx, `${x + 6} ${y - 3} ${z - 4} ${x + 14} ${y - 1} ${z + 4} minecraft:stone`));
  ok.push(await fill(ctx, `${x + 7} ${y - 2} ${z - 3} ${x + 13} ${y - 1} ${z + 3} minecraft:water`));
  for (const [dx, dz] of [
    [6, -4],
    [14, -4],
    [6, 4],
    [14, 4],
  ]) {
    ok.push(await fill(ctx, `${x + dx} ${y} ${z + dz} ${x + dx} ${y} ${z + dz} minecraft:lantern`));
  }
  return {
    built: ok.every(Boolean),
    corner: { x: x - 12 + 0.5, y, z: z - 2 + 0.5 },
    // за северной стеной хижины, в 4 блоках от угла (дальше радиуса слияния мест пряток): отсюда стример не виден
    // тому, кто заходит в дверь на востоке
    behind: { x: x - 12 + 0.5, y, z: z - 6 + 0.5 },
    outside: { x: x - 2 + 0.5, y, z: z + 0.5 },
    westBank: { x: x + 5 + 0.5, y, z: z + 0.5 },
    eastBank: { x: x + 15 + 0.5, y, z: z + 0.5 },
  };
}

/** Переплыть пруд с запада на восток (вперёд и прыжок: в воде — всплывать, у берега — выбраться). */
async function swimAcross(bot, to, vec3, timeoutMs = 20_000) {
  await bot.lookAt(vec3(to.x, to.y + 1.6, to.z), true);
  bot.setControlState("sneak", false);
  bot.setControlState("sprint", false);
  bot.setControlState("forward", true);
  bot.setControlState("jump", true);
  const steer = setInterval(() => {
    if (bot.entity) bot.lookAt(vec3(to.x, to.y + 1.6, to.z), true).catch(() => {});
  }, 500);
  const ok = await until(() => bot.entity && bot.entity.position.x >= to.x - 0.6 && !bot.entity.isInWater, timeoutMs, 50);
  clearInterval(steer);
  bot.setControlState("forward", false);
  bot.setControlState("jump", false);
  return !!ok;
}

/**
 * Что делают охотники (раз в 250 мс, по каждому мозгу Директора): действие, задача, подтверждена ли цель, текущая
 * точка плана поиска (из памяти ли она и сколько до неё), цель в воде по памяти моба. Для отчёта: почему ветка
 * сработала или нет.
 */
function brainSampler(host, every = 250) {
  // swimSeen — охотник видит стримера в воде: что ему мешало ждать у выхода (тень, испытание контрмеры, выдохся)
  const agg = {
    samples: 0,
    actions: {},
    tasks: {},
    confirmed: 0,
    inReach: 0,
    meleeBlocked: 0,
    relief: 0,
    atk: {},
    near3: 0,
    knownPoi: 0,
    knownPoiMinDist: null,
    knownPoiByKind: {},
    memInWater: 0,
    branchWaitExit: 0,
    counter: 0,
    melee: 0,
    swimSeen: { total: 0, backstage: 0, counter: 0, exhausted: 0, free: 0 },
  };
  const inc = (o, k) => (o[k] = (o[k] ?? 0) + 1);
  const t = setInterval(() => {
    const d = host.live.dir;
    if (!d) return;
    const now = d.tickNo;
    for (const b of d.brainList) {
      const m = d.mobs.get(b.id);
      if (!m || !b.hunter) continue;
      agg.samples++;
      inc(agg.actions, b.action);
      if (b.task) inc(agg.tasks, `${b.task.type}${b.task.why ? `:${b.task.why}` : ""}`);
      if (b.mem.confirmed(now)) agg.confirmed++;
      if (b.f?.inReach) agg.inReach++;
      if (b.f?.meleeBlocked) agg.meleeBlocked++;
      if (b.f?.relief) agg.relief++;
      inc(agg.atk, b.atk?.phase ?? "none");
      const truth = d.truth ?? null;
      if (truth && Math.hypot(truth.x - m.x, truth.z - m.z) <= 3) agg.near3++;
      if (b.counter) agg.counter++;
      if (MOBS[m.kind]?.melee) agg.melee++;
      if (b.branches?.has("wait_exit")) agg.branchWaitExit++;
      const j = d.grid.cellAt(b.mem.x, b.mem.z);
      const inWater = j >= 0 && d.grid.liquid[j] === WATER;
      if (inWater) agg.memInWater++;
      if (inWater && b.mem.confirmed(now)) {
        const w = agg.swimSeen;
        w.total++;
        if (b.task?.type === "backstage") w.backstage++;
        else if (b.counter) w.counter++;
        else if (b.exhausted) w.exhausted++;
        else w.free++;
      }
      const p = b.bb.plan;
      const poi = p && !p.done ? p.pois[p.i] : null;
      if (poi?.known) {
        agg.knownPoi++;
        const dd = Math.hypot(poi.x - m.x, poi.z - m.z);
        agg.knownPoiMinDist = agg.knownPoiMinDist == null ? r2(dd) : Math.min(agg.knownPoiMinDist, r2(dd));
        agg.knownPoiByKind[m.kind] = Math.min(agg.knownPoiByKind[m.kind] ?? Infinity, r2(dd));
      }
    }
  }, every);
  return () => {
    clearInterval(t);
    return agg;
  };
}

/**
 * Фаза привычек (раунд 1 критика): ветка открывается вживую от поведения стримера и меняет поведение охотников.
 * Свой show-сервис (привычки с нуля) с подставным LLM: профиль раз в 60 с.
 *   1. Прятки: стример сидит в тёмном углу хижины, крадётся, пока Директор не засчитает эпизод (10 с охотник ищет
 *      рядом и никто его не видит), выходит наружу, пока эпизод не закроется (место — в память), и снова прячется.
 *      Три эпизода — ветка check_hideouts (по привычке; LLM может открыть её и на втором). Потом ещё раз прячется
 *      там же: охотник должен прийти к месту из памяти.
 *   2. Вода: стример ждёт на освещённом западном берегу, пока охотник его не подтвердит, и сразу плывёт на восточный
 *      берег; на берегу 11 с, чтобы привычка снова «взвелась». Три побега — ветка wait_exit. Потом ещё переправы:
 *      охотник ближнего боя должен ждать у выхода, а не плыть.
 */
async function habitsPhase(ctx, seed, opts, check, { vec3 }) {
  const out = { seed };
  const bot = ctx.bot;
  const t0 = Date.now();
  const deadline = t0 + opts.habits * 1000;
  const sec = () => r2((Date.now() - t0) / 1000);
  const timeline = [];
  const mark = (what, extra = {}) => {
    timeline.push({ t: sec(), what, ...extra });
    console.log(`  [${sec()} с] ${what}${Object.keys(extra).length ? ` ${JSON.stringify(extra)}` : ""}`);
  };
  ctx.server.command(`gamemode survival ${BOT}`);
  await tpBot(ctx, { x: ctx.place.x + 0.5, y: ctx.place.y, z: ctx.place.z + 0.5 });
  const geo = await buildHabitsArena(ctx, ctx.place);
  out.arena = geo;
  check("привычки: площадка построена (хижина, пруд, фонари)", geo.built, geo);
  const llm = await fakeLlm();
  let svc = null;
  let tapped = null;
  try {
    svc = await startDirectorService(ctx, {
      seedLabel: `alien-habits-${seed}`,
      mobs: 0,
      labels: true,
      llmUrl: llm.url,
      extraEnv: { SHOW_DIRECTOR_STYLE: "alien", SHOW_DIRECTOR_PROFILE_SEC: "60", SHOW_MODERATION_CLASSIFIER: "off" },
    });
    const host = svc.service.director;
    tapped = tapDirector(host.upstream);
    const sw = await svc.app.control("control.mode", { mode: "show" });
    check("привычки: SHOW через второй show-сервис с подставным LLM", sw.ok === true, sw);
    const w0 = Date.now();
    const A = () => host.live.dir?.alien ?? null;
    const counts = () => A()?.habits.counts ?? {};
    const branches = () => A()?.branches() ?? new Set();
    const stats = () => A()?.stats ?? {};
    const sinceConfirmed = () => {
      const d = host.live.dir;
      return d ? (d.tickNo - d.alien.lastConfirmedTick) / 20 : Infinity;
    };
    const opened = {};
    const watch = setInterval(() => {
      for (const b of ["check_hideouts", "wait_exit"]) {
        if (opened[b] || !branches().has(b)) continue;
        const a = A();
        opened[b] = { t: sec(), byHabit: a.habits.unlocked.has(b), byLlm: a.profile.branches.includes(b), count: { ...counts() }, stats: { ...stats() } };
        mark(`ветка ${b} открыта`, { byHabit: opened[b].byHabit, byLlm: opened[b].byLlm });
      }
    }, 100);
    await until(() => A() && host.live.alive() > 0, 60_000, 100);
    mark("первый охотник на сцене");

    // 1. прятки (до половины фазы)
    const hideDeadline = t0 + opts.habits * 500;
    const hide = { tries: 0, timeouts: 0, closeWaits: 0 };
    while ((counts().hide_spot ?? 0) < 3 && !branches().has("check_hideouts") && Date.now() < hideDeadline) {
      if (A()?.habits.hide?.counted) {
        // эпизод засчитан и не закрыт: выйти и ждать снаружи, пока Директор его закроет — рядом ищет охотник
        // (стример дальше 3 блоков от места) или стримера увидели; тогда место уходит в память
        await tpBot(ctx, geo.outside);
        if (!(await until(() => !A()?.habits.hide?.counted, Math.min(60_000, Math.max(0, hideDeadline - Date.now())), 200))) hide.closeWaits++;
        continue;
      }
      const before = counts().hide_spot ?? 0;
      hide.tries++;
      await tpBot(ctx, geo.corner);
      bot.setControlState("sneak", true);
      const counted = await until(() => (counts().hide_spot ?? 0) > before || branches().has("check_hideouts"), Math.min(80_000, Math.max(0, hideDeadline - Date.now())), 200);
      bot.setControlState("sneak", false);
      if (!counted) {
        hide.timeouts++;
        continue;
      }
      mark("эпизод «прятался»", { count: counts().hide_spot ?? 0 });
    }
    out.hide = { ...hide, count: counts().hide_spot ?? 0, opened: opened.check_hideouts ?? null };
    const spots = host.live.state().alien?.habits.spots ?? [];
    const near = spots.map((p) => Math.hypot(p.x - geo.corner.x, p.z - geo.corner.z));
    out.hide.spots = spots;
    out.hide.spotNearCorner = near.length ? r2(Math.min(...near)) : null;
    // после ветки стример прячется за хижиной: охотник, прочёсывая район, первым делом идёт в угол хижины — место из
    // памяти, — хотя стримера там нет (в самом углу он бы увидел стримера раньше, чем дошёл, и это был бы бой, а не
    // осмотр места). На это окно стример ещё и невидим (зелье, видимость ×0.15 в чувствах; вплотную, ближе 1.5 блока,
    // его всё равно почуют): иначе охотник по дороге к углу замечает его за стеной и идёт в бой, а не к месту —
    // так было на сиде 8675309 (подтверждён в 493 замерах из 923, до угла не дошёл). Проверка — про память мест,
    // а не про то, найдут ли стримера по пути.
    // Невидимости мало: ночной прогон с повторами (live-nightly, 2026-12-20) — 1 провал из 3 на сиде 20261212. Во всех
    // повторах, где стримера не нашли, охотник дошёл до угла за 22–39 с; где нашёл (подтверждён в 36–38 замерах, бой
    // у behind), план поиска перезапускался от каждой свежей зацепки — сначала зацепка, потом место из памяти (в плане
    // 36 раз), и до угла за 120 с не дошёл никто. behind лежит на обходе хижины к двери, охотник с севера или запада
    // проходит вплотную. Глухой чулан вокруг стримера не годится: замкнутая клетка для поиска — лучшее укрытие, охотники
    // липли к чулану, а в план место не попадало вовсе (6 из 6 провалов). Поэтому окно с контактом не считается:
    // кто-то из охотников подтвердил стримера раньше, чем дошёл до места, — стример уходит к востоку от хижины, ждёт,
    // пока его потеряют (15 с без подтверждения), и прячется за хижиной снова. Окно без контакта, в котором до места
    // не дошли, — провал. Трёх окон было мало: на 02c1994 (1 из 7) все три кончились контактом, второй — через 0.2 с,
    // охотник стоял у behind. Теперь стример входит в окно, когда в HIDE_CLEAR блоках от behind нет мобов (ждёт до
    // 20 с), и окон до HIDE_WINDOWS, всё так же в пределах 0.6 фазы привычек
    if (branches().has("check_hideouts")) {
      const s0 = { ...stats() };
      const sample = brainSampler(host);
      const inv = await ctx.server.query(`effect give ${BOT} minecraft:invisibility 600 0 true`, /Applied effect|Unable to apply/i, 5000);
      const contacted = () => {
        const d = host.live.dir;
        return d ? d.alien.lastConfirmedTick : -Infinity;
      };
      // окна — до 0.6 фазы привычек (288 с из 480): остальное — фазе воды (ей хватало ~100 с)
      const afterDeadline = t0 + opts.habits * 600;
      const windows = [];
      let visited = false;
      let invSeen = false;
      let found0 = Date.now();
      // охотник ближе HIDE_CLEAR блоков к behind найдёт стримера сразу (на 02c1994: контакт через 0.2 с после входа)
      const nearBehind = () => {
        const d = host.live.dir;
        if (!d) return 0;
        let n = 0;
        for (const m of d.mobs.values()) if (Math.hypot(m.x - geo.behind.x, m.z - geo.behind.z) < HIDE_CLEAR) n++;
        return n;
      };
      for (let w = 0; w < HIDE_WINDOWS && !visited && Date.now() < afterDeadline - 10_000; w++) {
        // прятаться, когда у behind никого: как игрок, который ныряет в укрытие, пока его не видят (до 20 с)
        const clear = await until(() => nearBehind() === 0, Math.max(0, Math.min(20_000, afterDeadline - Date.now() - 30_000)), 200);
        await tpBot(ctx, geo.behind);
        bot.setControlState("sneak", true);
        invSeen = invSeen || !!(await until(() => host.live.bot.invisible === true, 5000, 100));
        const c0 = contacted();
        const v0 = stats().spotsVisited ?? 0;
        found0 = Date.now();
        let contactAt = null;
        visited = !!(await until(
          () => {
            if ((stats().spotsVisited ?? 0) > v0) return true;
            if (contacted() > c0) {
              contactAt = contactAt ?? Date.now();
              // засчитать и визит в ту же секунду: в углу охотник мог подтвердить стримера уже после места
              return Date.now() - contactAt > 1000;
            }
            return false;
          },
          Math.max(5000, Math.min(120_000, afterDeadline - Date.now())),
          200,
        )) && (stats().spotsVisited ?? 0) > v0;
        bot.setControlState("sneak", false);
        windows.push({ s: r2((Date.now() - found0) / 1000), visited, contactS: contactAt ? r2((contactAt - found0) / 1000) : null, clear: !!clear });
        if (visited || contactAt == null) break;
        // окно с контактом: уйти к востоку от хижины и дождаться, пока охотники потеряют стримера. Если за это время
        // охотник дошёл до места из памяти (стример в 10 блоках, на виду не у места), это тоже память мест: засчитано
        await tpBot(ctx, geo.outside);
        const b0 = stats().spotsVisited ?? 0;
        const t1 = Date.now();
        await until(() => sinceConfirmed() >= 15, Math.max(0, Math.min(60_000, afterDeadline - Date.now() - 10_000)), 200);
        if ((stats().spotsVisited ?? 0) > b0) {
          visited = true;
          windows.push({ s: r2((Date.now() - t1) / 1000), visited: true, between: true });
        }
      }
      await ctx.server.query(`effect clear ${BOT} minecraft:invisibility`, /Removed effect|doesn't have/i, 5000);
      const invCleared = await until(() => host.live.bot.invisible === false, 5000, 100);
      out.hide.after = {
        planned: (stats().spotsPlanned ?? 0) - (s0.spotsPlanned ?? 0),
        visited: (stats().spotsVisited ?? 0) - (s0.spotsVisited ?? 0),
        visitS: visited ? windows.at(-1).s : null,
        visitedIn: visited ? (windows.at(-1).between ? "between" : "window") : null,
        windows,
        invisible: { applied: !!inv && /Applied effect/i.test(inv.line), seen: !!invSeen, cleared: !!invCleared },
        brains: sample(),
      };
      mark("после ветки: охотник у места из памяти", out.hide.after);
    }

    // 2. вода
    const water = { tries: 0, unseen: 0, stuck: 0, crossings: 0, afterCrossings: 0 };
    // охотник в игре видит стримера: ближнего боя, не пловец, не в тени (уход в тень после пика угрозы — сильнее
    // погони, и ждать у выхода он не станет), не выдохся, не в испытании контрмеры
    const readyHunter = () => {
      const d = host.live.dir;
      if (!d) return false;
      return d.brainList.some((b) => {
        const m = d.mobs.get(b.id);
        const spec = m ? MOBS[m.kind] : null;
        return b.hunter && spec?.melee && !spec.swimmer && b.task?.type !== "backstage" && !b.exhausted && !b.counter && b.mem.confirmed(d.tickNo);
      });
    };
    const swimOnce = async (needReady = false) => {
      water.tries++;
      await tpBot(ctx, geo.westBank);
      await bot.lookAt(vec3(geo.eastBank.x, geo.eastBank.y + 1.6, geo.eastBank.z), true);
      // ждать, пока охотник его подтвердит; переминаться (шаги — шум)
      let k = 0;
      const seen = await until(() => {
        if (++k % 20 === 0) {
          bot.setControlState("jump", true);
          setTimeout(() => bot.setControlState("jump", false), 200);
        }
        return needReady ? readyHunter() : sinceConfirmed() < 1.5;
      }, Math.min(90_000, Math.max(0, deadline - Date.now())), 100);
      if (!seen) {
        water.unseen++;
        return false;
      }
      const crossed = await swimAcross(bot, geo.eastBank, vec3);
      if (!crossed) water.stuck++;
      else water.crossings++;
      // на берегу: привычка снова «взводится» через 10 с вне воды
      await sleep(11_000);
      return crossed;
    };
    while ((counts().water_escape ?? 0) < 3 && !branches().has("wait_exit") && Date.now() < deadline) {
      const before = counts().water_escape ?? 0;
      await swimOnce();
      if ((counts().water_escape ?? 0) > before) mark("эпизод «убегал по воде»", { count: counts().water_escape ?? 0 });
    }
    out.water = { ...water, count: counts().water_escape ?? 0, opened: opened.wait_exit ?? null };
    if (branches().has("wait_exit")) {
      const s0 = { ...stats() };
      const sample = brainSampler(host);
      // ещё переправы, когда стримера видит охотник в игре: он ждёт у выхода, а не плывёт (или Директор ставит
      // засаду у выхода тому, кто пловца не видит)
      const waited = () => (stats().exitWaits ?? 0) + (stats().exitAmbushes ?? 0) > (s0.exitWaits ?? 0) + (s0.exitAmbushes ?? 0);
      while (!waited() && water.afterCrossings < 5 && Date.now() < deadline) {
        if (await swimOnce(true)) water.afterCrossings++;
      }
      out.water.after = {
        exitWaits: (stats().exitWaits ?? 0) - (s0.exitWaits ?? 0),
        exitWaitS: r2(((stats().exitWaitTicks ?? 0) - (s0.exitWaitTicks ?? 0)) / 20),
        exitAmbushes: (stats().exitAmbushes ?? 0) - (s0.exitAmbushes ?? 0),
        crossings: water.afterCrossings,
        brains: sample(),
      };
      mark("после ветки: ожидание у выхода", out.water.after);
    }
    clearInterval(watch);
    // наблюдатель отмечает открытие раз в 100 мс, а цикл пряток выходит сразу, как ветка появилась: в out.hide
    // отметки могло ещё не быть — переписать после фазы
    out.hide.opened = opened.check_hideouts ?? null;
    out.water.opened = opened.wait_exit ?? null;
    for (const c of ["forward", "sprint", "jump", "sneak"]) bot.setControlState(c, false);

    const w1 = Date.now();
    const live = host.live.state();
    const st = host.status();
    const tel = ctx.telemetry.filter((t) => t.at > w0 && t.at <= w1);
    const ms = tel.flatMap((t) => t.d.msptLast ?? []);
    const hits = tapped.summary(ALIEN_THRESH.minWindupTicks, ALIEN_THRESH.minWindupMs);
    const tuner = st.tuner ?? {};
    const a = live.alien ?? {};
    Object.assign(out, {
      windowS: r2((w1 - w0) / 1000),
      tps: r2(tickRate(tel)),
      mspt: ms.length ? { p50: r2(percentile(ms, 50)), p99: r2(percentile(ms, 99)), max: r2(Math.max(...ms)) } : null,
      habits: a.habits,
      branches: a.branches,
      profile: a.profile,
      alienStats: a.stats,
      tuner,
      llm: { profileRequests: llm.log.profile.length, personaRequests: llm.log.persona, other: llm.log.other, bad: llm.log.bad, requests: llm.log.profile.map((r) => ({ t: r2((r.at - t0) / 1000), habits: r.habits, sessionKeys: r.sessionKeys })) },
      engine: st.engine,
      hits: { melee: hits.melee, unstamped: hits.unstamped, short: hits.short, windupTicks: hits.windupTicks },
      timeline,
      errors: { loop: st.counts.errors, lastError: st.lastError },
    });
    const P = a.profile ?? {};
    const numbersApplied = ["aggression", "curiosity", "caution", "menaceThreshold", "cooldownSec"].every((k) => P[k] === FAKE_PROFILE[k]);
    check("привычки, LLM: профиль от подставного LLM принят и применён (числа как в ответе)", (tuner.stats?.accepted ?? 0) >= 1 && numbersApplied, { tuner: tuner.stats, profile: P });
    check("привычки, LLM: ветки без доказанной привычки отброшены (первый ответ — до эпизодов)", (tuner.stats?.dropped ?? 0) >= 1 && llm.log.profile.length >= 1 && (llm.log.profile[0].habits?.hide_spot ?? 0) < 2, { dropped: tuner.stats?.dropped, first: llm.log.profile[0]?.habits ?? null });
    check(
      "привычки, LLM: в запросах только профиль, счётчики привычек и сводка без смертей игрока",
      llm.log.profile.length >= 1 && llm.log.bad === 0 && llm.log.profile.every((r) => r.keys.join(",") === "profile,habits,session" && r.sessionKeys.every((k) => PROFILE_SESSION_KEYS.has(k)) && !Object.keys(r.habits ?? {}).some((k) => /death|died|смерт/i.test(k))),
      llm.log.profile.map((r) => ({ keys: r.keys, sessionKeys: r.sessionKeys })),
    );
    const ho = opened.check_hideouts;
    check("прятки: эпизоды засчитаны вживую, ветка check_hideouts открылась", !!ho && (counts().hide_spot ?? 0) >= 2 && (ho.byHabit || ho.byLlm), out.hide);
    check("прятки: место из памяти — в координатах мира, у угла хижины (≤ 2 блоков)", out.hide.spotNearCorner != null && out.hide.spotNearCorner <= 2, { spots: out.hide.spots, corner: geo.corner });
    check("прятки: ветка изменила поиск — место из памяти в плане, охотник до него дошёл", (out.hide.after?.planned ?? 0) >= 1 && (out.hide.after?.visited ?? 0) >= 1, out.hide.after ?? null);
    const wo = opened.wait_exit;
    check("вода: побеги засчитаны вживую, ветка wait_exit открылась", !!wo && (counts().water_escape ?? 0) >= 2 && (wo.byHabit || wo.byLlm), out.water);
    check("вода: ветка изменила погоню — охотник ждал у выхода (сам или в засаде Директора), а не плыл", (out.water.after?.exitWaits ?? 0) + (out.water.after?.exitAmbushes ?? 0) >= 1, out.water.after ?? null);
    check(`привычки: каждый удар — после предупреждения ≥ ${ALIEN_THRESH.minWindupTicks} тиков`, hits.unstamped === 0 && hits.short === 0, out.hits);
    check(`привычки: TPS ≥ ${ALIEN_THRESH.tps}, P99 MSPT < ${ALIEN_THRESH.msptP99} мс`, out.tps >= ALIEN_THRESH.tps && out.mspt != null && out.mspt.p99 < ALIEN_THRESH.msptP99, { tps: out.tps, mspt: out.mspt });
    check("привычки: ошибок цикла Директора нет", st.counts.errors === 0, out.errors);
    const back = await svc.app.control("control.mode", { mode: "clean" });
    const gone = await until(() => ctx.telemetry.at(-1)?.d.mode === "clean" && ctx.telemetry.at(-1)?.d.director === 0, 10_000, 200);
    check("привычки: CLEAN RUN — охотники убраны", back.ok === true && !!gone, back);
    console.log(
      `  привычки: прятки ${out.hide.count} (попыток ${hide.tries}), ветка ${ho ? `на ${ho.t} с (${ho.byHabit ? "привычка" : ""}${ho.byLlm ? " LLM" : ""})` : "нет"}, ` +
        `место из памяти в плане ${out.hide.after?.planned ?? 0}, дошёл ${out.hide.after?.visited ?? 0} (${out.hide.after?.visitS ?? "—"} с${out.hide.after?.invisible?.seen ? ", стример невидим" : ""}); ` +
        `вода ${out.water.count} (переправ ${water.crossings}, не увидели ${water.unseen}), ветка ${wo ? `на ${wo.t} с (${wo.byHabit ? "привычка" : ""}${wo.byLlm ? " LLM" : ""})` : "нет"}, ` +
        `ожиданий у выхода ${out.water.after?.exitWaits ?? 0} (${out.water.after?.exitWaitS ?? 0} с), засад у выхода ${out.water.after?.exitAmbushes ?? 0}; LLM: профилей ${llm.log.profile.length}, принято ${tuner.stats?.accepted ?? 0}, отброшено веток ${tuner.stats?.dropped ?? 0}`,
    );
  } finally {
    tapped?.restore();
    if (svc) await svc.close();
    await llm.close();
  }
  return out;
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
    const sampleFight = { stop: null };
    const smp = { alivePlugin: [], aliveHost: [], sneakSeen: 0, sneakSamples: 0, sneakAfter: null, menaceMax: 0, phases: {}, firstHunterS: null };
    let lastSwing = 0;
    let lastJump = 0;
    let turnAt = 0;
    let yaw = bot.entity.yaw;
    let placedTried = false;
    let total = opts.walk + opts.sneak + opts.fight;
    const extra = { windows: 0, why: [] };
    for (;;) {
      if (Date.now() - w0 >= total * 1000) {
        // заходов мало или все рывки сбиты кулаком стримера — продлить окно, а не судить по одному заходу
        const why = fightShort(host.live.state().stats, tapped.tap.hits.length);
        if (!why || extra.windows >= FIGHT_EXTRA.max) break;
        extra.windows++;
        extra.why.push(why);
        total += FIGHT_EXTRA.seconds;
        console.log(`  окно боя продлено на ${FIGHT_EXTRA.seconds} с (${extra.windows} из ${FIGHT_EXTRA.max}): мало ${why}`);
      }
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
          report.lantern = await lightUp(ctx, vec3);
          sampleFight.stop = brainSampler(host);
          for (let k = 0; k < 3; k++) if (await placeBeside(bot, vec3)) fight.placed++;
        }
        // все охотники в тени: стример строит стену, пока его не видят — Директор знает и это (привычка «стены»)
        if (fight.placedNoHunters < 2 && host.live.alive() === 0 && ctx.telemetry.at(-1)?.d.director === 0 && (await placeBeside(bot, vec3))) {
          fight.placed++;
          fight.placedNoHunters++;
        }
        const h = guarding(s - opts.walk - opts.sneak) ? nearestHunter(bot) : null;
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
      if (placedTried) smp.fightLight = Math.max(smp.fightLight ?? 0, host.live.bot.light ?? 0);
      smp.menaceMax = Math.max(smp.menaceMax, st.menace);
      smp.phases[st.phase] = (smp.phases[st.phase] ?? 0) + 1;
      await sleep(250);
    }
    for (const c of ["forward", "sprint", "jump", "sneak"]) bot.setControlState(c, false);
    // что делали охотники в фазе боя (для разбора, почему ударов столько, сколько есть)
    report.fightBrains = sampleFight.stop?.() ?? null;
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
      // продления окна боя: сколько и чего не хватало (windups, lunges, hits)
      fightExtra: extra,
      tps: r2(tickRate(tel)),
      mspt: ms.length ? { p50: r2(percentile(ms, 50)), p99: r2(percentile(ms, 99)), max: r2(Math.max(...ms)) } : null,
      alive: { pluginMax: Math.max(0, ...smp.alivePlugin), hostMax: Math.max(0, ...smp.aliveHost), firstHunterS: smp.firstHunterS },
      sneak: { seen: smp.sneakSeen, samples: smp.sneakSamples, after: smp.sneakAfter },
      menaceMax: r2(smp.menaceMax),
      phases: smp.phases,
      // свет у стримера в фазе боя по данным плагина (фонарь рядом — 14)
      fightLight: smp.fightLight ?? null,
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
        (extra.windows ? `окно боя продлено ${extra.windows} раз (${extra.why.join(", ")}); ` : "") +
        `рывков ${live.stats.lunges}, ударов ${hits.melee} (${report.lungeHitRate}; мимо ${report.episodes.missed.total}: в конце окна ${report.episodes.missed.late}, моба бил стример ${report.episodes.missed.botHitMob}, без причины ${report.episodes.missed.untouched}), ` +
        `блоков ${fight.placed} (без охотников ${fight.placedNoHunters}), предупреждение ${hits.windupTicks?.min}–${hits.windupTicks?.max} тиков (медиана ${hits.windupTicks?.median}), ` +
        `от приказа ${hits.sinceWindupMs?.min}–${hits.sinceWindupMs?.max} мс; отказано ${strikes.refused ?? 0}, сквозь стену ${strikes.throughWall ?? 0}; ` +
        `шумы ${noises.passed ?? 0} (далеко ${noises.far ?? 0}); в тень ${a.backstage ?? 0}, исчезли ${a.vanished ?? 0}, вернулись ${a.returned ?? 0}; ` +
        `смертей стримера ${ctx.obs.deaths}, лечений ${ctx.obs.heals}; ` +
        (report.lantern ? `фонарь у места боя, свет у стримера до ${report.fightLight}` : `фонарь поставить не удалось — бой в темноте (свет до ${report.fightLight})`),
    );
    if (report.fightBrains) console.log(`  охотники в фазе боя: ${JSON.stringify(report.fightBrains)}`);
    if (opts.habits > 0) {
      // привычки — своим show-сервисом (счётчики с нуля, подставной LLM); основной закрыт, чтобы кадры слал один
      tapped.restore();
      tapped = null;
      await svc.close();
      svc = null;
      ctx.place = report.place;
      report.habits = await habitsPhase(ctx, seed, opts, check, { vec3 });
    }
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
  const opts = { seeds, walk: Number(opt("walk", "40")), sneak: Number(opt("sneak", "20")), fight: Number(opt("fight", "120")), habits: Number(opt("habits", "480")), keep: args.includes("--keep") };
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
      printCheck(`director-alien, сид ${seed}`, name, ok, detail);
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
