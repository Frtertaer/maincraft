#!/usr/bin/env bash
# Бенчмарк оверлея show-сервиса на Linux без GUI одной командой (M9): headless Chromium открывает оверлей так же,
# как OBS Browser Source (1920×1080), и проверяет 60 FPS. X-сервер и видеокарта не нужны.
#
#   scripts/bench-linux-overlay.sh                     # эмулятор плагина → show-сервис → оверлей; оба сценария
#   scripts/bench-linux-overlay.sh --seconds 30 --json docs/bench/m9/linux-overlay.json
#   scripts/bench-linux-overlay.sh --only live-heavy   # 100 мобов, 20 донатов/с
#   scripts/bench-linux-overlay.sh --url "http://127.0.0.1:8790/overlay?token=…" --seconds 30
#                                                      # настоящий сервис (токен роли overlay; в вывод не попадает)
#
# Нужны Node.js 22+ и Playwright с Chromium, один раз:
#   npm install -g playwright && npx playwright install --with-deps chromium
# Код выхода: 0 — все пороги выполнены, 1 — нарушение (причины в выводе), 2 — нет Node.js или Playwright.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

if ! command -v node >/dev/null 2>&1; then
  echo "bench-linux-overlay: нужен Node.js 22+ (https://nodejs.org)" >&2
  exit 2
fi
if ! node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 22 ? 0 : 1)'; then
  echo "bench-linux-overlay: нужен Node.js 22+, сейчас $(node -v)" >&2
  exit 2
fi
if ! node -e 'require("node:module").createRequire(process.argv[1]).resolve("playwright")' "$ROOT/scripts/bench/linux-overlay.mjs" >/dev/null 2>&1; then
  echo "bench-linux-overlay: не найден Playwright. Установка: npm install -g playwright && npx playwright install --with-deps chromium" >&2
  echo "  (глобальный пакет виден, если NODE_PATH указывает на \$(npm root -g))" >&2
  exit 2
fi
exec node "$ROOT/scripts/bench/linux-overlay.mjs" "$@"
