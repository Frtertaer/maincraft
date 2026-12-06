# AUTOPILOT: автономная работа Claude над maincraft

Claude работает над задачей без пользователя. Он просыпается по расписанию, читает этот файл
и продолжает с первого невыполненного пункта плана. Это единственная надёжная память между
пробуждениями: облачный контейнер временный, контекст разговора сжимается.
Всё важное записывается сюда и пушится.

Ветка: `claude/youthful-dirac-47dfo2` (черновой PR). Время ниже указано в UTC (МСК = UTC+3).

## Протокол пробуждения (по порядку)

1. **Код.** `cd /home/user/maincraft && git status`. Если ветка `claude/youthful-dirac-47dfo2`:
   `git pull --ff-only origin claude/youthful-dirac-47dfo2`. Если другая:
   `git fetch origin claude/youthful-dirac-47dfo2 && git checkout -b claude/youthful-dirac-47dfo2 FETCH_HEAD`.
2. **Прочитать** разделы «Задача», «План», «Вопросы к пользователю» и последние записи «Журнала».
   Если задача пуста, ничего не делать и отключить расписание (см. «Расписание»).
3. **Лимиты.** `get_session` → `external_metadata.rate_limit_info` (`status`, `resetsAt`, `rateLimitType`).
   При `allowed_warning` работать мелкими шагами и пушить после каждого.
   Если лимит вот-вот кончится, поставить `send_later` на `resetsAt` + 10 минут.
4. **Зависимости.** Если нет `agent/node_modules`, выполнить
   `cd agent && npm ci --no-audit --no-fund --registry=https://registry.npmjs.org/ --replace-registry-host=registry.npmmirror.com`.
   В lock-файле ссылки на `registry.npmmirror.com`, сеть облака его блокирует, без флагов `npm ci` зависает.
5. **Работа.** Взять первый пункт `- [ ]` из «Плана», сделать, проверить настоящим запуском
   (тесты, бенчмарк, сервер), закоммитить, запушить, отметить `- [x]` и добавить строку в «Журнал».
   Повторять, пока есть пункты. Шаги должны быть маленькими, чтобы обрыв по лимиту ничего не терял.
6. **Блок.** Если нужен ответ пользователя, записать вопрос в «Вопросы к пользователю»,
   отправить `PushNotification` и перейти к пунктам, которые от этого не зависят.
   Если таких нет, отключить расписание и остановиться.
7. **Финиш.** Все пункты выполнены: итог в «Журнал», отключить расписание
   (`update_trigger enabled=false`), `PushNotification` с итогом. PR оставить черновиком, мержит пользователь.

## Правила

- Пушить только в `claude/youthful-dirac-47dfo2`. Без force-push, без мержа, без переписывания истории.
- Добавлять файлы в коммит явно по путям. Никогда `git add -A` / `git add .`:
  `npm run check` перезаписывает отслеживаемые файлы `logs/vision_selftest.jpg`,
  `logs/vision_provider_selftest.jpg`, `logs/mantella-memory/local/Opus/chat.jsonl`.
  Убрать их: `git stash push -m selftest-artifacts -- logs/` (`git checkout -- logs/` блокирует auto mode).
- Paper-сервер запускать только через `tools/cloud/paper-sandbox.sh`, он работает в копии вне репозитория.
  Не запускать сервер в `server/`: мир и логи там под git.
- **LLM API (`api.cheat-ai.shop`).** Ключ сохранён в окружении `maincraft` как сетевой секрет,
  прокси подставляет его в заголовок `x-api-key`. В коде и переменных его нет, и печатать его некуда.
  Любой запуск, которому нужен ключ, идёт с двумя переменными:
  `NODE_USE_ENV_PROXY=1 OPUS_API_KEY=sk-proxy-injected-placeholder`.
  Без первой встроенный `fetch` в Node идёт мимо прокси и падает с `api_network_error`.
  Вторая нужна только для проверки формата ключа, реальный ключ подставит прокси.
  Детерминированные скрипты (`combat-bench` и т.п.) работают с той же заглушкой и API не вызывают.
- Бюджет API общий с пользователем: живые прогоны с моделью делать, только когда они нужны для проверки,
  и в пределах лимитов из `agent/config*.json`. Остаток токенов показывает `npm run check-api`.
- Результаты не выдумывать. «Работает» пишется только после реального запуска. Миссия «игра пройдена»
  засчитывается только при серверном подтверждении (см. `.remember/remember.md`).
- Секреты не коммитить и не печатать.

## Облачное окружение (проверено 2026-12-06)

- Окружение `maincraft` (личное): сеть = пакетные реестры + `fill.papermc.io`, `fill-data.papermc.io`,
  `piston-data.mojang.com`. Setup-скрипт делает `npm ci` с подменой реестра (как в п. 4).
- Node 22, Java 21, 4 CPU, 15 GB RAM.
- Тест-сервер: `tools/cloud/paper-sandbox.sh start|stop|status|log|reset`. Paper 1.21.1 build 133
  с проверкой SHA-256, первый старт ~15 с, повторный ~10 с. `OpusBot` в ops.
- Проверено: `COMBAT_MOBS=zombie,skeleton,creeper node src/combat-bench.js`: 3/3 победы, HP 20/20.
- Проверено 2026-12-06 23:10: `npm run check-api` → ok. Модели на ключе: `claude-opus-5` (новейшая; `claude-opus-5-5`
  в списке нет), `claude-opus-4-8` и старше. Остаток 90.3M из 126M токенов.
- **Исходное состояние тестов:** `npm run check` → 45 pass / 1 fail.
  `craft action uses output count`: мок `craftBot` в `agent/src/selftest.js` без `inventory`,
  а `craft` в `agent/src/actions.js` теперь сверяет инвентарь до и после крафта. Это не регресс автопилота.

## Расписание

- Пульс: запланированная задача каждые 2 часа шлёт в эту сессию текст ниже. ID: `trig_01RNJefw28SKncDpjxiupKk5` (каждые 2 часа в :26 UTC).
- Недельный лимит при подготовке: `allowed_warning`, сброс **2026-12-10 13:00 UTC** (16:00 МСК).

Текст пульса:

> Автопилот maincraft: продолжай работу. Открой AUTOPILOT.md на ветке claude/youthful-dirac-47dfo2
> и выполни «Протокол пробуждения». Если всё сделано или задачи нет, отключи эту запланированную задачу.

## Задача

Дорожная карта M0–M6 (AI-Director × Warden × Stream). Работа идёт в ветке `feat/ai-director-warden-stream`
(база `claude/funny-archimedes-bxf7zv`, PR #8). Полный план, метрики и журнал там: `docs/PROGRESS_CLOUD.md`.
Протокол пробуждения отсюда действует, но вместо раздела «План» ниже используется план из `docs/PROGRESS_CLOUD.md`.

## План

См. `docs/PROGRESS_CLOUD.md` в ветке `feat/ai-director-warden-stream`.

## Вопросы к пользователю

_(нет)_

## Журнал

- 2026-12-06 22:55 UTC: подготовка автопилота: окружение `maincraft`, `tools/cloud/paper-sandbox.sh`,
  этот протокол. Paper + бот + combat-bench в облаке работают.
- 2026-12-06 23:27 UTC: получена задача M0–M6, ветка `feat/ai-director-warden-stream`, PR #8, пульс включён.
- 2026-12-06 23:10 UTC: пользователь дал ключ API, он сохранён как сетевой секрет окружения.
  `check-api` ok через прокси (нужен `NODE_USE_ENV_PROXY=1`).
