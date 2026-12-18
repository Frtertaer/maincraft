#!/usr/bin/env node
/**
 * Заменитель плагина MaincraftBridge для проверки стенда без Minecraft (compose.fake-paper.yml): настоящий мост на
 * Node (modules/bridge) на 0.0.0.0:8765/bridge, мир 20 Гц со стримером и мобами, bot.status, telemetry.server,
 * режим clean/show решает сам мост. Воздействия «исполняются» событием chaos.event; nemesis добавляет моба с флагами
 * CHAOS|NEMESIS, переход в clean его убирает — как у плагина, чтобы сквозной тест шёл по тем же шагам.
 * Секрет — MAINCRAFT_BRIDGE_SECRET из окружения.
 */
import { startBridgeServer } from "../../modules/bridge/src/server.js";

const FLAG = { CHAOS: 2, NEMESIS: 4 };
const STREAMER = process.env.MAINCRAFT_STREAMER || "Streamer";
const mobs = new Map();
let nextId = 1000;

const srv = await startBridgeServer({
  secret: process.env.MAINCRAFT_BRIDGE_SECRET,
  host: "0.0.0.0",
  port: 8765,
  mode: process.env.MAINCRAFT_MODE === "show" ? "show" : "clean",
  controls: {
    "control.chaos": (d) => {
      const viewer = !["app", "site", "director"].includes(d.source);
      if (viewer) return { ok: false, reason: "donations_off" };
      let data = {};
      if (d.effect === "nemesis") {
        const id = nextId++;
        mobs.set(id, { id, type: d.params?.kind ?? "zombie", x: 18, y: 64, z: 0, yaw: 0, hp: 24, maxHp: 24, flags: FLAG.CHAOS | FLAG.NEMESIS });
        data = { id, kind: d.params?.kind ?? "zombie", dist: 18, inSight: false };
      } else if (d.effect === "taunt") {
        data = { text: d.params?.text ?? null };
      } else {
        return { ok: false, reason: "unknown_effect" };
      }
      srv.hub.publish("chaos.event", { id: d.requestId, source: d.source, effect: d.effect, amount: d.amount ?? null, viewer: d.params?.donor ?? null, status: "executed", reason: null, target: STREAMER, ...data });
      return { ok: true, target: STREAMER, data };
    },
  },
});
srv.hub.onMode((mode) => {
  if (mode === "clean") mobs.clear();
});

let tick = 0;
setInterval(() => {
  tick++;
  srv.hub.tick = tick;
  srv.hub.world([{ id: 7, type: "player", x: 0, y: 64, z: 0, yaw: 0, hp: 20, maxHp: 20, flags: 0 }, ...mobs.values()]);
  if (tick % 10 === 0) srv.hub.publish("bot.status", { username: STREAMER, entityId: 7, health: 20, maxHealth: 20, food: 20, inventory: [], curses: [] });
  if (tick % 20 === 0) srv.hub.publish("telemetry.server", { tps: 20, mspt: { p50: 1, p95: 2, p99: 3 }, players: 1, entities: 1 + mobs.size, mode: srv.hub.mode, streamer: STREAMER });
  srv.hub.flush();
  srv.hub.sweep();
}, 50);
console.log(`fake plugin: ${srv.url}`);
const stop = () => srv.close().then(() => process.exit(0));
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
