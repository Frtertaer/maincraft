#!/usr/bin/env node
/**
 * Заглушка модели для сквозного теста Директора (stand/e2e/compose.director.yml): отвечает как Ollama на
 * POST /api/chat, без ключа и без сети. Настоящую модель не заменяет: проверяет только путь реплики
 * сервис → помощник → движок личностей → запрос → разбор ответа → persona.update у оверлея.
 *
 *   GET /stats — сколько запросов пришло, какие модели и заголовки авторизации (их быть не должно).
 *
 * Слушает 0.0.0.0:11434 внутри своего контейнера; на хост опубликован только 127.0.0.1 (см. compose.director.yml).
 */
import { createServer } from "node:http";

export const STUB_MARK = "Заглушка стенда";
const PORT = Number(process.env.LLM_STUB_PORT || 11434);
const DELAY_MS = Number(process.env.LLM_STUB_DELAY_MS || 80);

const stats = { requests: 0, bad: 0, models: {}, authHeaders: 0, lastUserChars: 0, startedAt: new Date().toISOString() };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const server = createServer(async (req, res) => {
  const send = (code, obj) => {
    res.writeHead(code, { "content-type": "application/json" });
    res.end(JSON.stringify(obj));
  };
  if (req.method === "GET" && req.url === "/stats") return send(200, stats);
  if (req.method !== "POST" || req.url !== "/api/chat") return send(404, { error: "not found" });
  let body = "";
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 1 << 20) return send(413, { error: "too large" });
  }
  let msg;
  try {
    msg = JSON.parse(body);
  } catch {
    stats.bad++;
    return send(400, { error: "bad json" });
  }
  stats.requests++;
  if (req.headers.authorization || req.headers["x-api-key"]) stats.authHeaders++;
  const model = typeof msg.model === "string" ? msg.model : "?";
  stats.models[model] = (stats.models[model] ?? 0) + 1;
  const user = Array.isArray(msg.messages) ? msg.messages.find((m) => m?.role === "user")?.content ?? "" : "";
  stats.lastUserChars = String(user).length;
  await sleep(DELAY_MS);
  // у каждой реплики свой номер: движок отбрасывает повтор прошлой реплики того же моба
  const reply = { line: `${STUB_MARK}, реплика ${stats.requests}`, thought: "проверка стенда", intent: "none" };
  send(200, { model, message: { role: "assistant", content: JSON.stringify(reply) }, done: true });
});

server.listen(PORT, "0.0.0.0", () => console.log(`llm-stub: 0.0.0.0:${PORT}`));
for (const s of ["SIGTERM", "SIGINT"]) process.on(s, () => server.close(() => process.exit(0)));
