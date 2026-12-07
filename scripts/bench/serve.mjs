/**
 * Минимальный статический HTTP-сервер для бенчмарков в headless Chromium (только 127.0.0.1).
 */
import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { join, normalize, extname, resolve, sep } from "node:path";

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ico": "image/x-icon",
};

/**
 * mounts: { "/prefix": "/abs/dir" }. Возвращает { url, close }.
 * port 0 — свободный порт (бенчмарки); фиксированный — для browser source в OBS.
 */
export async function startStaticServer(mounts, { port: listenPort = 0 } = {}) {
  const entries = Object.entries(mounts)
    .map(([prefix, dir]) => [prefix.endsWith("/") ? prefix : prefix + "/", resolve(dir)])
    .sort((a, b) => b[0].length - a[0].length);
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://localhost");
      let path = decodeURIComponent(url.pathname);
      if (path.endsWith("/")) path += "index.html";
      const mount = entries.find(([prefix]) => path.startsWith(prefix) || path + "/" === prefix);
      if (!mount) {
        res.writeHead(404).end("not found");
        return;
      }
      const [prefix, dir] = mount;
      const file = normalize(join(dir, path.slice(prefix.length)));
      if (!file.startsWith(dir + sep) && file !== dir) {
        res.writeHead(403).end("forbidden");
        return;
      }
      const st = await stat(file);
      if (!st.isFile()) {
        res.writeHead(404).end("not found");
        return;
      }
      res.writeHead(200, {
        "content-type": MIME[extname(file)] || "application/octet-stream",
        "cache-control": "no-store",
        // Кросс-оригинальная изоляция: performance.now() с разрешением 5 мкс вместо 100 мкс —
        // нужно для честного замера кадров, работа которых занимает доли миллисекунды.
        "cross-origin-opener-policy": "same-origin",
        "cross-origin-embedder-policy": "require-corp",
      });
      res.end(await readFile(file));
    } catch {
      res.writeHead(404).end("not found");
    }
  });
  await new Promise((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(listenPort, "127.0.0.1", resolveListen);
  });
  const { port } = server.address();
  return { url: `http://127.0.0.1:${port}`, close: () => new Promise((r) => server.close(r)) };
}
