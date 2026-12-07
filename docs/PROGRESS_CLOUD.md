# PROGRESS_CLOUD: AI Director × Warden × Stream

Ветка: `feat/ai-director-warden-stream`. База: `claude/funny-archimedes-bxf7zv`
(PR #4, Electron-приложение с ИИ-персонажами, коммит `d4b390e`).
Работа автономная, в облаке, без VPS, живого сервера и стрим-машины. Всё проверяется локально:
юнит-тесты, детерминированные симуляторы, стресс-бенчмарки, статические проверки.

## Как продолжить после пробуждения

1. `cd /home/user/maincraft && git fetch origin feat/ai-director-warden-stream`. Если текущая ветка не эта:
   `git checkout feat/ai-director-warden-stream`, если она есть локально, иначе
   `git checkout -b feat/ai-director-warden-stream origin/feat/ai-director-warden-stream`.
   Затем `git pull --ff-only origin feat/ai-director-warden-stream`.
2. Найти первый пункт `- [ ]` в «Плане» ниже и прочитать последние строки «Журнала».
3. Лимиты: `get_session` → `rate_limit_info`. Шаги маленькие, коммит и пуш после каждого.
4. Зависимости (если контейнер новый):
   - `cd agent && npm ci --no-audit --no-fund --registry=https://registry.npmjs.org/ --replace-registry-host=registry.npmmirror.com`
   - `cd app && ELECTRON_SKIP_BINARY_DOWNLOAD=1 npm ci` с теми же флагами реестра (бинарник Electron с GitHub в облаке недоступен).
   - `modules/` без зависимостей: `cd modules && npm test`.
5. После вехи: тесты и бенчмарки, метрики в таблицу ниже, атомарный коммит `feat(mN): ...`, пуш.
6. Финал (M6 зелёная): отключить запланированную задачу-пульс, `PushNotification` с итогом.

## Жёсткие ограничения

- **Не трогать** (0 изменений относительно базы): `agent/src/progression.js`, `agent/src/combat-reflex.js`,
  `agent/src/nether-fortress.js`, `agent/src/selftest.js`, ветки `work/legit-dragon` и `work/dragon-marathon`.
  Проверка: `node scripts/check-invariants.mjs`.
- Ветки `work/legit-dragon` в `origin` нет (есть `work/dragon-marathon`). Ни одну из них не трогаем.
- Система A (LLM / Character Engine) и Система B (математика) строго разделены:
  модули Системы B не импортируют LLM-слой; вызовы LLM никогда не идут из тик-лупа (20 TPS) или рендер-лупа (60 FPS).
- Никаких TODO-заглушек в критических путях и тестов, которые просто возвращают true.
  Симуляторы честно считают физику, тайминги и ресурсы.
- Метрики записываются как есть. Если порог не взят, это пишется прямо, без подгонки.
- Коммиты добавляют файлы явно по путям, не `git add -A`.

## План

### M0. Аудит и инфраструктура
- [x] M0.1 Аудит веток и приложения → `docs/CLOUD_ARCHITECTURE.md` (карта модулей, Bridge Protocol v1)
- [x] M0.2 `scripts/gen-code-map.mjs` (read-only, AST/regex) → `docs/CODE_MAP.md`
- [x] M0.3 `docs/INVARIANTS.md` + `scripts/check-invariants.mjs`
- [x] M0.4 `modules/` (ESM, 0 зависимостей): core (seeded RNG, vec3, ring buffer, pool, stats), `npm test`; коммит M0

### M1. 60 FPS без статтеров
- [x] M1.1 Профилирующий аудит рендера приложения (статический + замер в Chromium) → раздел в `docs/STREAM_60FPS_SETUP.md`
- [x] M1.2 `modules/telemetry`: Frame-Pacing & Stutter Profiler (FPS, P50/P95/P99, >16.67/>33.3 мс, event-loop lag)
- [x] M1.3 Рендер-примитивы: rAF-батчер, fixed-step 20 Гц + интерполяция 60 Гц, worker-хост с ring buffer, пулы объектов
- [x] M1.4 Исправления в приложении (батчинг обновлений стора, лимиты логов, лишние перерисовки)
- [x] M1.5 Стресс-бенчмарк (20 мобов + поток донатов + HUD) в headless Chromium: P99 ≤ 16.67 мс, 0 кадров > 33.3 мс
- [x] M1.6 `docs/STREAM_60FPS_SETUP.md` + `stream-profiles/` (OBS, FFmpeg NVENC/x264, JVM-флаги); коммит M1

### M2. Warden Killer (Система B)
- [ ] M2.1 Механика 1.21 (константы с источниками) + генератор арен древнего города
- [ ] M2.2 Детерминированный симулятор (гнев, вибрации, окклюзия шерстью, нюх, Тьма, рёв, ближний бой, Sonic Boom, физика бота, снаряды, голод/реген)
- [ ] M2.3 Тактический контроллер (utility-планировщик опций)
- [ ] M2.4 Самообучение (эволюционная оптимизация параметров + повтор поражений), веса в JSON
- [ ] M2.5 Валидация на 500 новых сидах → цель ≥ 98% побед, 0 падений; отчёт
- [ ] M2.6 `WardenAdapter` (Mineflayer) + тесты на моке бота; коммит M2

### M3. Alien-Director + личности
- [ ] M3.1 Character Engine (Система A): личность из seed+entityId, эмоции → модуляция весов Системы B
- [ ] M3.2 Асинхронный LLM-адаптер (Anthropic / OpenAI-совместимый / локальный), кеш, автомат-предохранитель, детерминированный фолбэк
- [ ] M3.3 Макро-Директор: Menace Gauge (разведка → давление → пик → передышка)
- [ ] M3.4 Микро-мозги: сенсорная память, карта памяти, Utility AI + Behavior Tree
- [ ] M3.5 Anti-Cheese матрица, роевая тактика, Nemesis-память
- [ ] M3.6 Симулятор «Охотник vs Бот» 200+ сценариев: адаптация, различие сидов, < 2 мс/тик при 30 сущностях; коммит M3

### M4. Chaos / Donation Director + Hardcore Governor + server-pack
- [ ] M4.1 `modules/chaos-director`: шина, адаптеры (DonationAlerts, Twitch/YouTube-схема), симулятор потока, каталог, лимитер/цены/кулдауны, голосования
- [ ] M4.2 Оверлей 60 FPS (browser source)
- [ ] M4.3 `modules/hardcore-governor` + оффлайн-сценарии с нулевой смертностью
- [ ] M4.4 `server-pack/`: скелет Paper-плагина (сборка против paper-api), WebSocket-мост, Docker, деплой, монетизация в рамках EULA; коммит M4

### M5. Интеграция в приложение
- [ ] M5.1 Подключение `modules/` в приложение (алиасы, Web Workers)
- [ ] M5.2 60 FPS пайплайн + монитор frametime в UI
- [ ] M5.3 Панель Warden Simulator & Trainer
- [ ] M5.4 Панель Alien-Director & Mob Personalities
- [ ] M5.5 Панель Stream Chaos & Donation Console
- [ ] M5.6 Переключатель Offline Sandbox ↔ Live VPS Bridge
- [ ] M5.7 typecheck + тесты + build + запуск без ошибок консоли; коммит M5

### M6. Финал
- [ ] M6.1 Все тесты + 500 матчей Warden + 200 сценариев Director + стресс 60 FPS
- [ ] M6.2 Diff против базы: запретные файлы без изменений
- [ ] M6.3 `docs/CLOUD_DELIVERY_REPORT.md`; коммит M6

## Метрики

| Метрика | Цель | Факт | Когда |
|---|---|---|---|
| Frame work P99 (стресс 20 мобов + донаты + HUD) | ≤ 16.67 мс | 0.78 мс (100 мобов и 20 донатов/с: 0.90 мс) | M1, headless Chromium 158, CPU-растр |
| Кадры > 33.3 мс | 0 | 0 (оверлей: оба сценария; приложение: 4 сценария) | M1 |
| FPS оверлея / приложения под нагрузкой | ≥ 58 | 60.00 / 60 (до исправлений приложения: 50.8 / 11.8 / 10.7) | M1 |
| Long tasks на главном потоке | 0 | 0 (до исправлений: 63 в логах сервера) | M1 |
| Потерянные донаты в очереди оверлея | 0 | 0 (131 и 421 донат за 20 с) | M1 |
| Warden winrate (500 сидов) | ≥ 98% | — | — |
| Warden необработанные падения | 0 | — | — |
| Director тик, 30 сущностей (P99) | < 2 мс | — | — |
| Cheese-эффективность по итерациям | убывает | — | — |
| Различие профилей двух сидов | статистически значимо | — | — |
| Hardcore Governor: смерти в оффлайн-сценариях | 0 | — | — |

## Журнал

- 2026-12-06 23:25 UTC: ветка создана от `d4b390e`, план записан. Исходное состояние приложения:
  `npm run typecheck` ok, `npm test` 19/19 (один холодный прогон упал без тестов, следующие 3/3 зелёные), `npm run build` ok.
- 2026-12-06 23:55 UTC: **M0 закрыта.** `docs/CLOUD_ARCHITECTURE.md` (ветки, карта модулей, граница A/B, Bridge Protocol v1),
  `scripts/gen-code-map.mjs` → `docs/CODE_MAP.md` (71 файл, 631 функция, 740 рёбер, 0.16 с; read-only проверен хешами),
  `docs/INVARIANTS.md` + `scripts/check-invariants.mjs` (I1–I8 зелёные; негативные проверки ловят нарушения),
  `modules/core` (RNG, vec3, ring buffer, pool, статистика, шина, fixed-step часы): тесты 11/11, scripts 3/3.
- 2026-12-07 00:10 UTC: **M1 закрыта.** Аудит рендерера приложения: до и после исправлений, 8 с на сценарий,
  `docs/bench/app-renderer-{before,after}.json`. Лента: 50.84 → 60 FPS, кадров > 33 мс 26 → 0.
  Логи сервера: 11.8 / 10.7 → 60 FPS, long tasks 63 → 0, главный поток ~1030 → 355–393 мс/с.
  Оверлей `modules/stream-overlay` (canvas, Worker 20 Гц, интерполяция 60 Гц, кешированные слои) под стрессом
  `scripts/bench/stress-60fps.mjs` → `docs/bench/stress-60fps.json`:
  - nominal (20 мобов, 4 доната/с + всплески): work P99 0.78 мс, 60.00 FPS, 0 фризов, 0 long tasks;
  - heavy (100 мобов, 20 донатов/с): work P99 0.90 мс, 60.00 FPS, 0 фризов.
  Найдено и исправлено по ходу:
  - очередь донатов не успевала (показано 20 из ~96): адаптивное время показа и сводные карточки, потерь 0, инвариант в тестах;
  - `RafBatcher` без ограничения рос при свёрнутом окне (rAF стоит): добавлен `maxList`, в приложении он равен лимитам UI;
  - пауза скрытого источника OBS считалась фризом: добавлен `FrameProfiler.markGap()`.
  Worker-хост: вместо кольца в `SharedArrayBuffer` — кольцо переиспользуемых transferable-буферов.
  Оно тоже без копий и аллокаций, но не требует кросс-оригинальной изоляции в Electron и OBS.
  Профили `stream-profiles/` проверены доступными средствами:
  - x264-скрипт закодировал тестовый поток (High, 1080p60, ключевые кадры ровно через 2 с);
  - NVENC-скрипт: все параметры приняты, запуск упирается только в отсутствие GPU;
  - JVM-флаги приняты OpenJDK 21;
  - OBS-профили проверены разбором INI и JSON.
  Ограничение: GPU, OBS и игра на реальной машине не измерены; чек-лист приёмки в `STREAM_60FPS_SETUP.md`, раздел 8.
  Тесты: modules 29/29, scripts 3/3, приложение: typecheck, 19/19, build.
