// Память сервиса на Rust под долгим потоком. Кольца resume (2048 сообщений на канал) и журнал событий ограничены: когда
// они полны, память процесса больше не растёт. Поток ускорен: каждый тик несёт сообщение каждого канала плагина, и за
// секунды проходят часы шоу. Живой прогон (director-stress --soak) такого не покажет: за его минуты медленные каналы
// заполниться не успевают, и рост буферов не отличить от утечки.
// У сервиса на Node утечки видит живой прогон: он в одном процессе с ним и меряет кучу после сборки мусора.
//
// Бинарник — релизный, из SHOW_SERVICE_BIN: на отладочном поток идёт минуты. Поэтому файл не service-*.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { startBridgeServer } from "../../bridge/src/server.js";
import { startService } from "../harness/start.mjs";

const BRIDGE_SECRET = "show-test-bridge-secret-0123456789-abcdefgh";
const API_SECRET = "show-test-api-secret-0123456789-abcdefghijk";
// Кольца полны через 2048 тиков, но куча glibc дробится ещё долго: занятое в ней (mallinfo2) стоит на месте, а
// свободное между блоками прибывает примерно до стотысячного тика. У статической сборки (musl) память ровная сразу.
const FILL = 100_000;
const STREAM = 50_000;
const GROWTH_MIB = 0.5; // 10 байт на тик: одна забытая строка с каждого тика — уже больше
const skip = !process.env.SHOW_SERVICE_BIN ? "нужен бинарник в SHOW_SERVICE_BIN" : process.platform !== "linux" && "память процесса — из /proc";

const rssMiB = (pid) => Number(/^VmRSS:\s+(\d+)/m.exec(readFileSync(`/proc/${pid}/status`, "utf8"))[1]) / 1024;

/** Плагин, который шлёт тики так быстро, как сервис их принимает. */
function plugin(srv, service) {
  const mobs = Array.from({ length: 24 }, (_, i) => ({ id: 100 + i, type: i % 2 ? "zombie" : "skeleton", y: 64, z: 0, hp: 20, maxHp: 20, flags: 0 }));
  let tick = 100_000;
  const step = () => {
    srv.hub.tick = ++tick;
    const two = (i) => 10 + ((tick * 7 + i * 31) % 90); // всегда две цифры
    srv.hub.world(mobs.map((m, i) => ({ ...m, x: two(i), yaw: two(i + 1) })));
    srv.hub.publish("bot.status", { username: "Streamer", entityId: 7, health: two(0), maxHealth: 99, food: 17, inventory: [], curses: [] });
    srv.hub.publish("telemetry.server", { tps: 20, mspt: { p50: 1, p95: 2, p99: two(0) }, players: 1, entities: mobs.length, mode: srv.hub.mode });
    srv.hub.publish("chaos.event", { id: `e${tick}`, source: "director", effect: "taunt", amount: null, viewer: null, status: "executed", reason: null, target: "zombie", text: `реплика ${tick}` });
    srv.hub.publish("persona.update", { id: two(0), name: `Моб ${two(0)}`, mood: "зол", thought: `мысль ${tick}` });
    srv.hub.flush();
  };
  return async (ticks) => {
    for (const end = tick + ticks; tick < end; ) {
      for (let i = 0; i < 100 && tick < end; i++) step();
      while ((await service.state()).world.tick < tick) await sleep(1);
    }
  };
}

test("память сервиса на Rust не растёт, когда буферы полны", { skip }, async (t) => {
  const srv = await startBridgeServer({ secret: BRIDGE_SECRET });
  // одна арена glibc: с несколькими память растёт и без утечки, пока потоки сервиса раскладывают буферы по своим аренам
  const service = await startService({ SHOW_API_SECRET: API_SECRET, SHOW_BRIDGE_URL: srv.url, MAINCRAFT_BRIDGE_SECRET: BRIDGE_SECRET, SHOW_HTTP_PORT: "0", MALLOC_ARENA_MAX: "1" });
  try {
    while ((await service.link()) !== "open") await sleep(10);
    const run = plugin(srv, service);
    await run(FILL);
    const full = rssMiB(service.pid);
    await run(STREAM);
    const after = rssMiB(service.pid);
    t.diagnostic(`за ${FILL} тиков память ${full.toFixed(1)} МиБ, ещё через ${STREAM} — ${after.toFixed(1)} МиБ`);
    assert.ok(after - full <= GROWTH_MIB, `память выросла на ${(after - full).toFixed(1)} МиБ`);
  } finally {
    await service.close();
    await srv.close();
  }
});
