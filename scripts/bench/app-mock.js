/*
 * Имитация window.maincraft (preload API приложения) для запуска рендерера в обычном Chromium.
 * Внедряется до скриптов приложения (Playwright addInitScript). Даёт правдоподобные данные и
 * управляемый поток событий: window.__flood.start({ feedPerSec, serverLogPerSec, botLogPerSec, statusPerSec }).
 * Плюс сбор метрик: интервалы rAF, long tasks, мутации DOM.
 */
(() => {
  const now = () => Date.now();
  const listeners = new Map();
  const emit = (event, payload) => {
    const set = listeners.get(event);
    if (set) for (const fn of set) fn(payload);
  };

  const traits = { friendliness: 70, humor: 55, courage: 60, talkativeness: 50, curiosity: 65 };
  const characters = Array.from({ length: 6 }, (_, i) => ({
    id: `c${i + 1}`,
    name: ["Бублик", "Сова", "Гром", "Ива", "Шнур", "Тень"][i],
    username: `Bot_${i + 1}`,
    role: i === 0 ? "speedrun" : i % 2 ? "companion" : "settler",
    appearance: { skin: "#c8946c", hair: "#3b2a1e", eyes: "#2d5fd1", shirt: "#4b8b3b", hairStyle: i % 4 },
    bio: "Персонаж для стресс-теста рендера.",
    speech: "коротко",
    traits,
    likes: ["закаты", "железо"],
    dislikes: ["крипера"],
    favoriteFoods: ["bread"],
    hatedFoods: ["rotten_flesh"],
    fears: ["лаву"],
    goal: "добыть железо",
    behavior: { mode: "auto", combat: "auto", thinkEverySec: 5, obeys: "me", talksTo: "me" },
    voice: { enabled: false, voice: "ru-RU-DmitryNeural", rate: 0, pitch: 0 },
    vision: { enabled: false, everyNTicks: 3 },
    commands: "all",
    createdAt: 1,
    updatedAt: 1,
  }));

  let tickSeq = 0;
  const live = (i) => ({
    username: `Bot_${i + 1}`,
    health: 10 + ((tickSeq + i) % 10),
    food: 14 + ((tickSeq + i) % 6),
    xpLevel: i,
    position: { x: (tickSeq * 3 + i * 17) % 400, y: 64, z: (tickSeq * 2) % 300 },
    dimension: "overworld",
    timeOfDay: (tickSeq * 20) % 24000,
    isDay: true,
    gameMode: "survival",
    mode: "auto",
    goal: "добыть железо",
    plan: ["найти пещеру", "скрафтить кирку"],
    paused: false,
    lastThink: `Думаю над шагом ${tickSeq}`,
    lastAction: { type: "dig", ok: true, message: "выкопал камень" },
    lastError: null,
    activeCommand: null,
    budget: { requestsUsed: tickSeq, requestLimit: 500, tokensUsed: tickSeq * 100, tokenLimit: 500000 },
    combat: { mode: "auto" },
    inventory: [{ name: "cobblestone", count: 32 }, { name: "oak_log", count: 12 }],
    players: [{ name: "Streamer", distance: 5 }],
  });
  const botStatus = (i) => ({
    characterId: `c${i + 1}`,
    state: "online",
    message: null,
    viewerUrl: null,
    startedAt: now() - 60000,
    live: live(i),
  });

  const settings = {
    schema: 1,
    onboarded: true,
    playerName: "Streamer",
    ai: { provider: "anthropic", baseUrl: "", model: "claude-opus-5" },
    budget: { maxRequestsPerSession: 500, maxTokensPerSession: 500000, maxRequestsPerMinute: 12 },
    server: {
      version: "1.21.1", port: 25565, ramMb: 4096, difficulty: "normal", gamemode: "survival",
      seed: "", motd: "Maincraft", viewDistance: 10, pvp: false, eulaAccepted: true,
    },
    voice: { enabled: false, volume: 0.8 },
  };
  const serverStatus = { state: "running", players: ["Streamer"], port: 25565, version: "1.21.1", startedAt: now() - 600000, message: null };
  const serverLogs = Array.from({ length: 1500 }, (_, i) => ({ ts: now() - 100000 + i * 50, stream: "out", text: `[12:00:${String(i % 60).padStart(2, "0")} INFO]: стартовая строка ${i}` }));
  const ok = (v) => Promise.resolve(v);

  // ---- мост VPS (main-процесс): статус и пакеты, как у BridgeService; поток — __flood.start({ bridgePerSec }) ----
  let link = { state: "idle", url: "ws://127.0.0.1:8765/bridge", hasToken: true, tokenEncrypted: true, tokenRole: "app", tokenExpiresAt: now() + 3600000, info: null, sessionId: null, channels: [], stats: null };
  const setLink = (patch) => {
    link = { ...link, ...patch };
    emit("bridge-state", link);
    return link;
  };
  const bridge = {
    status: () => ok(link),
    setUrl: (url) => ok(setLink({ url })),
    setToken: (token) => ok(setLink({ hasToken: token !== null })),
    connect: () => {
      setTimeout(() => setLink({ state: "open", info: "новая сессия", sessionId: "mock-session", channels: ["world", "bot", "warden", "chaos", "telemetry", "control"], stats: { connects: 1, reconnects: 0, resumed: 0, messages: 0, keyframes: 1, deltas: 0, errors: 0, rttMs: 12 } }), 30);
      return ok(setLink({ state: "connecting", info: null }));
    },
    disconnect: () => ok(setLink({ state: "stopped" })),
    chaos: () => ok({ requestId: `mock-${now()}`, ok: true, reason: null }),
  };
  let bridgeTick = 0;
  const bridgeBatch = (mobs) => {
    bridgeTick++;
    const t = bridgeTick;
    const entities = [{ id: 7, type: "player", x: Math.sin(t / 40) * 4, y: 64, z: Math.cos(t / 40) * 4, yaw: (t * 3) % 360, hp: 18, maxHp: 20, flags: 0 }];
    for (let i = 0; i < mobs; i++) {
      const a = (i / mobs) * Math.PI * 2 + t / 120;
      const r = 6 + (i % 7) * 3;
      entities.push({ id: 100 + i, type: ["zombie", "skeleton", "spider", "creeper", "witch"][i % 5], x: Math.cos(a) * r, y: 64, z: Math.sin(a) * r, yaw: (a * 180) / Math.PI, hp: 20, maxHp: 20, flags: i % 11 === 0 ? 1 : 0 });
    }
    const msgs = [];
    if (t % 10 === 0) msgs.push({ t: "bot.status", tick: t, d: { username: "Streamer", entityId: 7, health: 18, maxHealth: 20, food: 17, inventory: [{ name: "cobblestone", count: 64 }], curses: [] } });
    if (t % 5 === 0) msgs.push({ t: "warden.state", tick: t, d: { present: true, id: 55, anger: 40 + (t % 40), angerLevel: "agitated", pose: "sniff", dist: 12.5, hunting: false } });
    if (t % 20 === 0) msgs.push({ t: "telemetry.server", tick: t, d: { tps: 20, mspt: { p50: 1.1, p95: 2.2, p99: 3.4 }, bridgeMs: { p99: 0.3 }, players: 1, entities: mobs + 1, clients: 1 } });
    if (t % 40 === 0) msgs.push({ t: "chaos.event", tick: t, d: { id: `ev-${t}`, source: "donationalerts", effect: "taunt", viewer: `Зритель${t % 13}`, status: "executed", reason: null, target: { type: "zombie", name: null } } });
    return { msgs, world: { tick: t, entities }, dropped: 0 };
  };

  window.maincraft = {
    app: {
      info: () => ok({ version: "0.1.0", platform: "linux", dataDir: "/tmp/maincraft", totalMemMb: 16000, agentFound: true }),
      openFolder: () => ok(undefined),
      openExternal: () => ok(undefined),
    },
    settings: {
      get: () => ok({ settings, hasApiKey: true, keyEncrypted: true }),
      update: () => ok({ settings, hasApiKey: true, keyEncrypted: true }),
      setApiKey: () => ok({ settings, hasApiKey: true, keyEncrypted: true }),
      testAi: () => ok({ ok: true, message: "ok", model: "claude-opus-5", latencyMs: 10 }),
    },
    characters: { list: () => ok(characters), save: (c) => ok(c), remove: () => ok(undefined) },
    commands: { list: () => ok([]), save: (c) => ok(c), remove: () => ok(undefined) },
    runtime: {
      state: () => ok({ javaReady: true, javaVersion: "21", paperReady: true, paperBuild: 133, paperVersion: "1.21.1", worldExists: true, installing: false }),
      install: () => ok(undefined),
    },
    server: {
      status: () => ok(serverStatus),
      start: () => ok(serverStatus), stop: () => ok(serverStatus), restart: () => ok(serverStatus),
      send: () => ok(undefined), logs: () => ok(serverLogs.slice()), backup: () => ok("backup.zip"), resetWorld: () => ok(undefined),
    },
    bots: {
      statuses: () => ok(characters.map((_, i) => botStatus(i))),
      start: (id) => ok(botStatus(Number(id.slice(1)) - 1)), stop: (id) => ok(botStatus(Number(id.slice(1)) - 1)),
      say: () => ok(undefined), command: () => ok(undefined), logs: () => ok([]),
    },
    feed: { recent: () => ok([]) },
    voice: { list: () => ok([]), preview: () => ok(undefined) },
    bridge,
    on(event, listener) {
      let set = listeners.get(event);
      if (!set) listeners.set(event, (set = new Set()));
      set.add(listener);
      return () => set.delete(listener);
    },
  };

  // ---- поток событий ----
  let feedSeq = 0;
  const kinds = ["chat", "say", "think", "command", "system"];
  const timers = [];
  window.__flood = {
    emitted: 0,
    start({ feedPerSec = 0, serverLogPerSec = 0, botLogPerSec = 0, statusPerSec = 0, bridgePerSec = 0, bridgeMobs = 60 } = {}) {
      this.stop();
      const every = (perSec, fn) => {
        if (!perSec) return;
        // Пачки каждые 10 мс: как реальный IPC, события приходят кучно.
        const perTick = perSec / 100;
        let acc = 0;
        timers.push(setInterval(() => {
          acc += perTick;
          while (acc >= 1) {
            fn();
            acc -= 1;
            this.emitted++;
          }
        }, 10));
      };
      every(feedPerSec, () => {
        const i = feedSeq++;
        emit("feed", { id: `f${i}`, ts: now(), kind: kinds[i % kinds.length], characterId: `c${(i % 6) + 1}`, author: `Bot_${(i % 6) + 1}`, text: `Сообщение ленты номер ${i}: бот что-то сказал и подумал` });
      });
      every(serverLogPerSec, () => emit("server-log", { ts: now(), stream: feedSeq % 17 ? "out" : "err", text: `[12:00:00 ${feedSeq++ % 23 ? "INFO" : "WARN"}]: Строка лога сервера ${feedSeq} — chunk save / entity tick` }));
      every(botLogPerSec, () => emit("bot-log", { characterId: "c1", line: { ts: now(), stream: "out", text: `[12:00:00] think ${feedSeq++}` } }));
      every(statusPerSec, () => {
        tickSeq++;
        emit("bot-status", botStatus(tickSeq % 6));
      });
      every(bridgePerSec, () => emit("bridge-batch", bridgeBatch(bridgeMobs)));
    },
    stop() {
      while (timers.length) clearInterval(timers.pop());
    },
  };

  // ---- метрики ----
  const stats = { intervals: [], longTasks: [], mutations: 0, recording: false };
  window.__bench = {
    begin() {
      stats.intervals = [];
      stats.longTasks = [];
      stats.mutations = 0;
      stats.recording = true;
      let last = null;
      const loop = (ts) => {
        if (!stats.recording) return;
        if (last !== null) stats.intervals.push(ts - last);
        last = ts;
        requestAnimationFrame(loop);
      };
      requestAnimationFrame(loop);
    },
    end() {
      stats.recording = false;
      return { intervals: stats.intervals.slice(), longTasks: stats.longTasks.slice(), mutations: stats.mutations };
    },
  };
  try {
    new PerformanceObserver((list) => {
      if (stats.recording) for (const e of list.getEntries()) stats.longTasks.push(e.duration);
    }).observe({ type: "longtask", buffered: false });
  } catch {
    /* longtask API недоступен */
  }
  const mo = new MutationObserver((records) => {
    if (stats.recording) stats.mutations += records.length;
  });
  document.addEventListener("DOMContentLoaded", () => mo.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true }));
})();
