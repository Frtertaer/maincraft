/**
 * Статика show-сервиса: оверлей OBS и его ES-модули из modules/ по пути /m/…, и короткий адрес /overlay.
 *
 * Отдаются только файлы с безопасными расширениями, без тестов, скрытых файлов и выхода за корень. Это исходники
 * открытого репозитория, секретов в них нет; HTML и JS — без кеша, чтобы обновление сервиса сразу доходило до OBS.
 * Токен оверлея приходит в адресе страницы (/overlay?token=…): страница не хранится в кеше (no-store), а
 * Referrer-Policy: no-referrer не даёт адресу с токеном уйти в заголовке Referer.
 */
import { readFile, stat } from "node:fs/promises";
import { join, normalize, extname, sep } from "node:path";

export const STATIC_PREFIX = "/m/";
export const OVERLAY_PAGE = `${STATIC_PREFIX}stream-overlay/overlay.html`;

const MIME = Object.freeze({
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
});

/** Путь запроса /m/… → файл под root или null (запрещено). */
export function resolveStatic(root, pathname) {
  if (!pathname.startsWith(STATIC_PREFIX)) return null;
  let rel;
  try {
    rel = decodeURIComponent(pathname.slice(STATIC_PREFIX.length));
  } catch {
    return null;
  }
  if (!rel || rel.includes("\0") || rel.includes("\\")) return null;
  const parts = rel.split("/");
  if (parts.some((p) => p === "" || p === "." || p === ".." || p.startsWith(".") || p === "test" || p === "node_modules")) return null;
  if (!MIME[extname(rel).toLowerCase()]) return null;
  const file = normalize(join(root, rel));
  if (!file.startsWith(root.endsWith(sep) ? root : root + sep)) return null;
  return file;
}

/**
 * Обработчик статики: true — запрос обработан (в том числе 404/403 под /m/ и редирект /overlay).
 * /overlay?… → /m/stream-overlay/overlay.html?source=live&… (параметры запроса сохраняются: token, stats…).
 */
export function staticHandler(root) {
  return (req, res, url) => {
    if (req.method !== "GET" && req.method !== "HEAD") return false;
    if (url.pathname === "/overlay" || url.pathname === "/overlay/") {
      const q = new URLSearchParams(url.search);
      if (!q.has("source")) q.set("source", "live");
      res.writeHead(302, { location: `${OVERLAY_PAGE}?${q}`, "cache-control": "no-store", "referrer-policy": "no-referrer" });
      res.end();
      return true;
    }
    if (!url.pathname.startsWith(STATIC_PREFIX)) return false;
    const file = resolveStatic(root, url.pathname);
    if (!file) {
      res.writeHead(403, { "content-type": "text/plain; charset=utf-8" });
      res.end("forbidden\n");
      return true;
    }
    serve(file, req, res);
    return true;
  };
}

async function serve(file, req, res) {
  try {
    const st = await stat(file);
    if (!st.isFile()) throw Object.assign(new Error("not a file"), { code: "ENOENT" });
    const body = await readFile(file);
    const type = MIME[extname(file).toLowerCase()];
    res.writeHead(200, {
      "content-type": type,
      "content-length": body.length,
      // страница — с токеном в адресе: не хранить; модули — перепроверять при каждой загрузке
      "cache-control": type.startsWith("text/html") ? "no-store" : "no-cache",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
    });
    res.end(req.method === "HEAD" ? undefined : body);
  } catch (e) {
    if (!res.headersSent) res.writeHead(e?.code === "ENOENT" ? 404 : 500, { "content-type": "text/plain; charset=utf-8" });
    res.end(e?.code === "ENOENT" ? "not found\n" : "error\n");
  }
}
