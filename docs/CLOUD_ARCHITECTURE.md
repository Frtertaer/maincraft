# CLOUD_ARCHITECTURE: карта модулей и Bridge Protocol v1

Документ описывает, что уже есть в репозитории, что добавляет ветка `feat/ai-director-warden-stream`
и как всё соединяется с будущим Paper/Mineflayer-сервером на VPS.

## 1. Ветки (аудит 2026-12-06)

| Ветка | Что внутри | Отношение к этой работе |
|---|---|---|
| `main` (`8312b70`) | Paper-сервер, агент OpusBot (Mineflayer + LLM), скрипты Windows | общий предок |
| `claude/funny-archimedes-bxf7zv` (PR #4, `d4b390e`) | **готовое приложение** `app/` (Electron + React + TS): установщик, мир, персонажи с чертами, «любит / терпеть не может», страхами, кастомные команды; IPC-мост агента `agent/src/app-bridge.js` | **база этой ветки** |
| `devin/1790051695-two-mind-controller` (PR #1) | двухмодульный стек агента, диалоги, путь к дракону/визеру/вардену | не трогаем |
| `work/dragon-marathon`, `devin/1791754053-unified-risk-architecture` (PR #5), `claude/exciting-cray-a41mar` (PR #6) | спидран-бот: Незер, крепость, дракон, риск-архитектура | **не трогаем** (активный спидран-контур) |
| `work/legit-dragon` | упомянута в задаче, в `origin` отсутствует | не трогаем |

Заготовка «характеров» есть только в приложении: `app/src/shared/types.ts` (`Character`, `Traits`: friendliness,
humor, courage, talkativeness, curiosity; `likes`, `dislikes`, `fears`, `favoriteFoods`, `hatedFoods`) и
`app/src/shared/persona.ts` (`composePersona` → промпт). Она описывает **ботов-персонажей**; для мобов и боссов
модели нет. M3 расширяет эту модель на мобов и боссов (`modules/character-engine`), сохраняя совместимость
с существующими полями.

## 2. Что уже есть

```mermaid
flowchart LR
  subgraph PC["ПК стримера / игрока"]
    subgraph App["app/ (Electron)"]
      R["renderer (React, zustand)\nHome, Characters, Commands, World, Journal, Settings"]
      P["preload: window.maincraft\n(invoke mc:*, событие mc:event)"]
      M["main: services/\nserver.ts, bots.ts, runtime.ts,\ntts.ts, secrets.ts, feed.ts"]
      R <--> P <--> M
    end
    Paper["Paper 1.21.1\n(java, 127.0.0.1:25565)"]
    Agent["agent/ (Node)\nMineflayer + brain(LLM) + actions\ncombat-reflex, progression"]
    M -- spawn java --> Paper
    M -- "spawn node, stdio ipc\napp-bridge.js" --> Agent
    Agent -- "Minecraft protocol" --> Paper
  end
  Agent -- "HTTPS /v1/messages" --> LLM["LLM API"]
```

- **Протокол app ↔ agent** сейчас: Node IPC (`process.send`), сообщения `{type, ts, ...}`; статус бота каждые 1.5 с
  (`agent/src/index.js:207`), события речи/мыслей/логов. Работает только локально, на одном ПК.
- **Рендер**: React 19 + zustand. Каждое IPC-событие сразу делает `set()` → перерисовку; лента копирует массив
  на каждое событие; `LogView` перерисовывает до 1500 строк с регулярками на каждый рендер. Детали и исправления: M1.

## 3. Целевая карта модулей

```
modules/                      ESM, Node ≥ 22 и браузер, 0 runtime-зависимостей
  core/                       seeded RNG, vec3, ring buffer, object pool, статистика, шина событий, fixed-step часы
  telemetry/                  Frame-Pacing & Stutter Profiler, event-loop lag, перцентили
  bridge/                     Bridge Protocol v1: схема, кодек, батчер, клиент/сервер-хелперы
  warden-killer/              [B] симулятор Вардена 1.21, тактический контроллер, самообучение, WardenAdapter
  ai-director/                [B] Макро-Директор (Menace Gauge), микро-мозги мобов, anti-cheese, рой, nemesis
  hardcore-governor/          [B] оценка риска смерти, вето самоубийственных действий
  chaos-director/             [B] шина донатов/чата, каталог воздействий, лимитер, цены, голосования;
                              net/ — живые клиенты DonationAlerts, Twitch EventSub, YouTube (сеть вне Системы B)
  character-engine/           [A] личности мобов/боссов (seed + entityId), эмоции, async LLM-адаптер, фолбэк
  stream-overlay/             browser source оверлей 60 FPS (читает bridge/telemetry)
server-pack/                  Paper-плагин (Java) + мост WebSocket + Docker/конфиги + документация
scripts/                      gen-code-map.mjs, check-invariants.mjs, бенчмарки
stream-profiles/              OBS / FFmpeg / JVM профили
app/                          интеграция панелей (M5)
```

[A] — Система A (LLM / Character Engine), [B] — Система B (математика). Модули без пометки общие.

### Граница Системы A и Системы B

```mermaid
flowchart TB
  subgraph Tick["тик-луп 20 TPS (Система B, ≤ 2 мс/тик)"]
    D["Director: Menace Gauge"] --> MB["микро-мозги мобов\nUtility AI + BT + память"]
    AC["Anti-Cheese матрица"] --> MB
    MB --> ACT["намерения → действия"]
    W["Warden тактика"] --> ACT
    G["Hardcore Governor\n(вето)"] --> ACT
  end
  subgraph Async["асинхронный контур (Система A)"]
    CE["Character Engine\nличность, эмоции"] --> Q["очередь запросов LLM\nкеш, таймауты, фолбэк"]
    Q --> LLM["LLM провайдер"]
  end
  EV["игровые события"] --> Tick
  EV -. "копия, без ожидания" .-> CE
  CE -- "PersonaState (числа): черты, эмоции,\nмодификаторы весов — snapshot" --> MB
  CE -- "реплики, ролевые цели" --> OV["оверлей / чат"]
```

Правила (проверяются `scripts/check-invariants.mjs` и тестами):
1. Модули [B] не импортируют `character-engine/src/llm*`, сетевые API (`fetch`, `http`, `net`, `ws`) и `Math.random`.
2. Тик-луп читает только **снимок** состояния Системы A (числовой `PersonaState`); снимок обновляется атомарно
   между тиками. Тик никогда не ждёт LLM.
3. Character Engine работает без API: детерминированный фолбэк от `seed + entityId` даёт личность, эмоции и реплики.
4. Рендер (60 FPS) только интерполирует состояние, пришедшее из тиков (20 Гц), и не вызывает ни симуляцию, ни LLM.

## 4. Потоки и циклы

| Контур | Частота | Где выполняется | Бюджет |
|---|---|---|---|
| Игровая логика / Director / Warden-контроллер | 20 Гц (50 мс) | Paper/агент на VPS; в оффлайне — Web Worker | ≤ 2 мс/тик |
| Рендер UI / оверлея | 60 Гц (rAF) | renderer / browser source | ≤ 16.67 мс/кадр, P99 |
| Character Engine (LLM) | событийно, ≤ 1 запрос / сущность / 10 с | main-процесс или worker, async | вне тика |
| Телеметрия → UI | батч ≤ 60 Гц | renderer | без лишних перерисовок |

Обмен worker ↔ renderer: ring buffer снимков (transferable `Float32Array` или `SharedArrayBuffer`, если включён
cross-origin isolation), UI берёт два последних тика и интерполирует.

## 5. Bridge Protocol v1

Связывает **Paper-плагин / Mineflayer-агента на VPS** (сервер моста) с **приложением, оверлеем и инструментами**
(клиенты). Транспорт: WebSocket (`wss://` вне localhost), текстовые кадры JSON. Высокочастотные данные
идут батчами не чаще 20 Гц.

### 5.1 Конверт

```json
{ "v": 1, "t": "world.delta", "seq": 1842, "tick": 73112, "ts": 1796600000123, "d": { } }
```

| Поле | Тип | Смысл |
|---|---|---|
| `v` | int | версия протокола (1) |
| `t` | string | тип сообщения `канал.событие` |
| `seq` | uint | номер сообщения сервера (монотонный, для пропусков и resume) |
| `tick` | uint | игровой тик сервера (для интерполяции на 60 Гц) |
| `ts` | uint | серверное время, мс |
| `d` | object | полезная нагрузка |

`batch` упаковывает несколько сообщений одного тика: `{ "v":1, "t":"batch", "seq":…, "tick":…, "d":[ {…}, {…} ] }`.

### 5.2 Рукопожатие и сессия

1. Клиент → `hello` `{ proto: "mc-bridge/1", token, role: "operator" | "app" | "overlay" | "tool", want: ["world","director",…], resume?: {sessionId, lastSeq} }`
2. Сервер → `welcome` `{ sessionId, serverTime, tickRate: 20, channels, keyframeEvery: 100, mode }`, затем `world.keyframe`.
3. Пинг: `ping`/`pong` каждые 5 с; нет ответа 15 с → разрыв, клиент переподключается с backoff 0.5 → 8 с и `resume`.
4. Сервер хранит последние 2048 сообщений на канал; `resume` с `lastSeq` в окне → досылка; иначе свежий keyframe.

Аутентификация: `token` — HMAC-SHA256 от `{role, exp}` общим секретом сервера (выдаётся владельцем),
срок ≤ 24 ч. Роль `overlay` только читает. Роль `app` может отправлять команды из белого списка `control.*`
(`control.chaos`, `control.director`, `control.bot`), но не `control.mode`. Роль `operator` — то же и `control.mode`:
режим clean ↔ show меняет только консоль владельца (приложение, show-сервис). Роль `moderator` есть только у
show-сервиса (M15): читает каналы `mode` и `donation`, команд не шлёт, решает по текстам зрителей через REST
(`docs/MODERATION.md`); плагин её не знает и отвечает `bad_role`. Сырые консольные команды через мост запрещены.

### 5.3 Каналы и сообщения

| Тип | Направление | Частота | Нагрузка `d` |
|---|---|---|---|
| `world.keyframe` | S→C | при входе, каждые 5 с | все сущности в радиусе интереса: `[{id, type, x, y, z, yaw, hp, maxHp, flags}]`; `flags` — биты: 1 рядом со стримером, 2 моб хаоса, 4 немезида, 8 охотится, 16 моб Директора (M10) |
| `world.delta` | S→C | ≤ 20 Гц | изменённые сущности (поля только изменившиеся), `gone: [id]` |
| `bot.status` | S→C | 2 Гц | HP, голод, броня, инвентарь-сводка, режим, цель (как `botSnapshot`) |
| `warden.state` | S→C | 20 Гц в бою | `{id, anger, angerTarget, pose: "idle"/"roar"/"sniff"/"emerge"/"dig"/"fight", boomCharge, darknessIn}` |
| `director.state` | S→C | 4 Гц | `{menace, phase: "scout"/"pressure"/"peak"/"relief", alive, pending, squads, cheese, adaptations: [{tactic, counter, outcome, reward}], tickMs, terrain, labels, stress, stats}`; публикует Директор show-сервиса (M10) |
| `persona.update` | S→C | событийно | `{entityId, name, type, badge, traits, likes, hates, emotion, intent, thought, line, source: "fallback"/"llm"/"card"}` (Система A); `entityId` — id сущности мира |
| `chaos.event` | S→C | событийно | `{id, source: "donation"/"chat"/"vote", effect, amount, viewer, status}` |
| `telemetry.server` | S→C | 1 Гц | `{tps, mspt: {p50,p95,p99}, msptLast: [20 последних тиков, мс], bridgeMs: {p50,p95,p99}, players, entities, clients, streamer, mode, director: живых мобов Директора}` |
| `mode.state` | S→C | при смене | `{mode: "clean"/"show", label: "CLEAN RUN"/"SHOW MODE", since, source}` |
| `donation.event` | S→C | событийно | `{id, viewer, amount, currency, message, textState, title?, effect?, status, …}`; публикует show-сервис, не плагин (M9); `textState: "pending"` — текст придёт позже (M15) |
| `donation.text` | S→C | событийно | `{id, viewer, amount, currency, message, tts, by}` — текст доната вышел в эфир после модерации и окна модератора (M15, `docs/MODERATION.md`); публикует show-сервис |
| `control.chaos` | C→S | ≤ 2/с | `{effect, params, requestId}` → ответ `control.ack {requestId, ok, reason}`; только в `show` |
| `control.director` | C→S | 10 Гц | `{op: "frame"/"terrain"/"clear", …}` — приказы Директора show-сервиса плагину (§5.7); только в `show` |
| `control.mode` | C→S | редко | `{mode, requestId}` → `control.ack` с `data: {mode, label, since, source, changed}` |
| `control.bot` | C→S | редко | `{command}` из белого списка |

Координаты передаются в блоках (float, 2 знака). Углы в градусах. Имена полей в camelCase.

### 5.4 Обработка нагрузки

- Сервер объединяет события тика в один `batch`. Если у клиента `bufferedAmount` > 256 KiB, сервер пропускает
  `world.delta` для него до следующего `keyframe` (состояние сходится по keyframe).
- Клиент применяет пришедшие данные к store **один раз за кадр** (rAF), а не на каждое сообщение.
- Размер кадра ≤ 64 KiB; большие keyframe режутся на части `world.keyframe` с `part`/`parts`.

### 5.5 Режимы приложения

- **Offline Sandbox**: тот же протокол, но «сервер» — локальный симулятор в Web Worker (`modules/*`).
  Позволяет тестировать всё без VPS.
- **Live VPS Bridge**: URL `wss://…` + токен; приложение — клиент `role: "operator"` (с токеном `app` — без смены
  режима).

### 5.6 Уточнения реализации (M4.4)

Реализации две, и обе проходят одну проверку совместимости `modules/bridge/conformance/conformance.mjs`:
- `modules/bridge` — Node и браузер, без зависимостей: протокол, хаб сессий, сервер RFC 6455, клиент
  (проверка — `modules/bridge/test/conformance.test.mjs`);
- `server-pack/paper-plugin` — Paper 1.21.1, Java 21 (проверка — `server-pack/scripts/paper-it.mjs` на настоящем
  Paper 1.21.1-133 с ботом Mineflayer в роли стримера, см. `docs/SERVER_PACK.md`).

**Потоки в плагине.** Хаб, мир и воздействия — только на главном потоке сервера. Подключения принимает отдельный
поток, каждое соединение читает свой виртуальный поток; прочитанное он кладёт в очередь, тик её разбирает
(до 4096 задач за тик).
В очереди не больше 64 сообщений от одного соединения: дальше чтение сокета ждёт. Отправку ведёт свой поток
соединения. Сверх протокола плагин отказывает 65-му соединению (HTTP 503) и закрывает кодом 1008 клиента,
у которого больше 8 MiB неотправленного.

**Токен.** `base64url(JSON {role, exp[, sub][, jti]})` + `.` + `base64url(HMAC-SHA256(секрет, первая часть))`, без `=`.
- Подписывается строка base64url, поэтому JSON не нужно канонизировать.
- `exp` — секунды Unix, срок не больше 24 ч.
- `jti` — необязательный номер токена (8–64 символа base64url), по нему show-сервис отзывает токены. Плагин проверяет
  только формат. Дольше 24 ч живёт лишь токен оверлея у show-сервиса (`docs/WEB_API.md`, раздел 2.1); мост плагина
  такой токен не принимает (`too_long`).
- Секрет — не меньше 32 байт, из окружения `MAINCRAFT_BRIDGE_SECRET`.
- Выпуск: `scripts/bridge-token.mjs`.
- Роль в `hello` необязательна. Если она указана и не совпадает с ролью токена, это отказ.

**Коды закрытия.**

| Код | Когда |
|---|---|
| 4400 | нет `hello`, испорченный `hello`, чужая версия `proto`, больше 10 испорченных сообщений |
| 4401 | токен не прошёл, роль не совпала |
| 4408 | нет `hello` за 5 с или 15 с тишины |
| 1009 | сообщение больше 64 KiB |
| 1002, 1007 | нарушения RFC 6455 |

После 4400 и 4401 клиент не переподключается.

**seq и tick.**
- Сообщения каналов (`world.*`, `bot.status`, `chaos.event` и т. д.) получают `seq` при публикации и хранятся
  в кольце канала: 2048 сообщений.
- Сообщения одному клиенту (`welcome`, `pong`, `error`, `control.ack`, части `world.keyframe`) несут `seq`
  последнего доставленного ему сообщения канала. Так `seq` у клиента не убывает, а `resume` не перескакивает
  через опубликованное, но ещё не отправленное.
- У `welcome` при `resume` `tick` — как у первого досылаемого сообщения. В соединении и `seq`, и `tick`
  не убывают.

**resume.**
- Сессия живёт в пределах одного запуска сервера: `sessionId` = метка запуска + номер.
- По каждому каналу проверяется, вытеснено ли из кольца что-то новее `lastSeq`.
- Покрытые каналы досылаются по порядку `seq`.
- Непокрытые перечисляются в `welcome.missed`.
- Мир приходит `keyframe`-ом, если окно его не покрыло или клиент перед разрывом отставал из-за затора.
- `delta` несут абсолютные значения полей, поэтому повторное применение безопасно.

**Затор.** Если у клиента больше 256 KiB неотправленного, он не получает `world.delta`. Остальные каналы идут.
Когда буфер разгрузился, приходит `keyframe`.

**Режим сервера (M7).**
- `clean` (CLEAN RUN, по умолчанию) — только телеметрия и оверлей; `show` (SHOW MODE) — Директор, воздействия
  и донаты.
- Хаб отклоняет `control.chaos` и `control.director` в `clean` с причиной `clean_mode`. Проверка идёт после проверки
  роли и повтора `requestId`, но раньше лимитера и обработчиков: отказ в `clean` не тратит жетоны.
- `control.mode` проходит в любом режиме, но только от роли `operator`; неизвестный режим — `bad_mode`.
- При смене режима публикуется `mode.state` (канал `mode` читают и оверлей, и приложение). Повтор того же режима
  возвращает `changed: false` и ничего не публикует.
- Режим при запуске — из конфигурации сервера (`MAINCRAFT_MODE` сильнее `mode` в `config.yml`). Смена через мост
  не переживает перезапуск.
- Хост при переходе в `clean` снимает всё внесённое зрителями и Директором (Paper: `ChaosHost.endAll`).

**control.\*.**
- `control.chaos` — не больше 2 в секунду на сессию (корзина жетонов ёмкостью 2).
- Повтор `requestId` из последних 256 возвращает тот же `control.ack` и не исполняет команду снова.
  Если команда ещё исполняется, ack придёт один раз, когда она закончится.
- `control.ack` уходит текущему соединению сессии: команда, начатая до разрыва, подтверждается после `resume`.
- Хост не ответил за 5 с — `{ok: false, reason: "timeout"}`.
- Ошибки:
  - `forbidden` — роль не может отправить эту команду (`overlay`, `tool` — ничего; `app` — `control.mode`);
  - `clean_mode` — сервер в CLEAN RUN;
  - `bad_mode` — `control.mode` с неизвестным режимом;
  - `rate_limited` — превышена частота;
  - `unsupported` — для типа нет обработчика;
  - `unknown_effect` — нет такого воздействия;
  - `host_error` — исключение в хосте.
- Неизвестный тип сообщения даёт `error {code}`, соединение остаётся открытым.

**Клиент: отказ соединения (M9).**
- Сокет не открылся за `connectTimeoutMs` (10 с) — разрыв 1006 и переподключение с паузой.
- `error` без `close` тоже считается разрывом 1006. Так ведёт себя WebSocket в Node 22 (undici) при отказе
  соединения: он остаётся в `CONNECTING`.
- Без этих двух правил клиент, запущенный раньше сервера, навсегда оставался в `connecting`. Это нашла
  staging-установка: show-сервис стартовал раньше моста Paper.
- Брошенный сокет закрывается, даже если откроется позже.

**Show-сервис (M9).** Третья реализация сервера моста, для зрителей и сайта (`modules/show-service`,
`docs/WEB_API.md`):
- наверх сервис — один клиент роли `operator` плагина: токен выпускает сам из `MAINCRAFT_BRIDGE_SECRET` и
  продлевает на половине срока;
- вниз — свой хаб с токенами, подписанными `SHOW_API_SECRET`;
- мир пересобирается у себя и раздаётся своими `keyframe` и `delta`;
- `bot`, `warden`, `director`, `persona`, `chaos` и `telemetry` идут вниз как есть;
- `donation.event` и `donation.text` публикует сам сервис;
- режим — зеркало `mode.state` плагина;
- `control.mode` уходит плагину (у хаба для этого режим прокси: обработчик `control.mode` вместо своего
  переключения);
- `control.chaos` и `control.director` в `clean` отклоняются хабом сервиса и до плагина не доходят;
- с Директором в сервисе (`SHOW_DIRECTOR=1`, §5.7) `control.director` снизу отклоняется с `service_director`:
  мобами Директора командует только он;
- проверка совместимости — тот же `conformance.mjs`.

### 5.7 ИИ-Директор в SHOW MODE (M10, M16)

Директор (Система B, `modules/ai-director/live`) и личности мобов (Система A) живут в show-сервисе
(`SHOW_DIRECTOR=1`), а не в плагине. Плагин — исполнитель: зовёт мобов, ведёт их ванильным ИИ и pathfinder Paper,
отдаёт рельеф и события. Так весь интеллект — в одном JS-коде с симулятором, а главный поток сервера тратит на
Директора доли миллисекунды за тик.

```
плагин (Paper, 20 TPS)                         show-сервис (Node)
  мир моста 20 Гц ─────────────────────────────▶ LiveDirector.observe → step (20 Гц, по сетке времени)
  control.director terrain ◀──── запрос среза ─┤   карта: срез 112×112 вокруг стримера
    ChunkSnapshot (≤ 12 чанков за тик) → BFS     │
    на async-потоке → ack: срез (base64) ──────▶ │   LiveTerrain → Grid симулятора
  control.director frame ◀────────── кадр 10 Гц ┤   spawn ≤ 4, orders (только изменённые), despawn
    появление, приказы, подписи → ack: id,       │
    события mob_hurt/mob_died/bot_hurt/          │
    bot_placed/noise, состояние стримера ──────▶ │   applyAck → события и шумы Директору и Системе A
                                                 └─▶ вниз: director.state 4 Гц, persona.update
```

- **Срез рельефа** (`op: "terrain"`, `{x0, z0, w, d}`, 8–128 блоков, стример внутри). Плагин снимает
  `ChunkSnapshot` загруженных чанков на главном потоке (не больше `chunks-per-tick` за тик) и обходит в ширину
  клетки, куда можно дойти от ног стримера (шаг вверх на 1 с запасом над головой, спуск до 3), на async-потоке.
  Ответ: `{x0, z0, w, d, y, reached, cls, dy, chunks, mainMs, asyncMs}`; `cls` и `dy` — base64 по клетке:
  класс (0 пол, 1 вода, 2 лава, 3 стена, 4 неизвестно) и высота пола относительно `y`. Листва, стволы, вода,
  пещеры и обрывы — всё через один класс клетки и высоту. Срез обновляется раз в 10 с, при изменении блоков
  в области (не чаще раза в 1.5 с) и когда стример отошёл от центра дальше 20 блоков. Новая область — тот же
  AIDirector: память мобов, карта памяти, отряды и детектор сдвигаются на разницу углов среза (`rebase`, M16),
  мобы вне новой области убираются.
- **Кадр** (`op: "frame"`): `spawn: [{did, kind, x, y, z}]` ≤ 8, `orders: [{id, mode, x?, y?, z?, speed?, label?,
  look?, ability?}]` ≤ 64, `despawn: [id]` ≤ 64, `labels`. Режимы `mode`:
  - `hold` — стоять (путь и цель снимаются), смотреть на `look: {x, y, z}`, если он есть;
  - `move` — идти к точке (путь строит Paper);
  - `windup` — предупреждение перед ударом (M16): стоять, смотреть на `look`, рычание вида и частицы;
  - `lunge` — рывок и удар ближнего боя: цель — стример, но только пока открыто окно удара (см. ниже);
  - `engage` — цель стример, бой ванильным ИИ; только стрелки, ведьма и крипер (выстрел, зелье, взрыв).
    `engage` для моба ближнего боя плагин понимает как `hold`: без предупреждения он не бьёт.

  `ability` (M16): `{type: "break"|"place", x, y, z}`, `{type: "tower"}`, `{type: "teleport", x, y, z}`.
  Ответ: `{spawned: [{did, id}], failed: [{did, reason}], missing: [id], alive, events, dirty, streamer}`; `streamer`
  (M16) — `{sneaking, sprinting, invisible, light, inWater}` для зрения мобов. Мобы помечены PDC
  `maincraft:director` (флаг 16 в мире), не сохраняются в мир, без кадров дольше `orphan-seconds` убираются, при
  переходе в `clean` снимаются.
- **Честный удар (M16, `StrikeGuard`).** `windup` открывает стойку; `lunge` разрешает удар не раньше чем через
  10 тиков стойки (ранний `lunge` ждёт) и только в окне 20 тиков, один удар на окно. Урон моба Директора по стримеру
  без окна, повторный в том же окне или без линии видимости (сквозь стену) отменяется в `EntityDamageByEntityEvent`.
  Счётчики — `stats().strikes`: `windups`, `allowed`, `refused`, `throughWall`.
- **Шумы (M16).** Игровые события Paper (`GenericGameEvent`) от стримера становятся событиями `{type: "noise", kind,
  x, y, z, radius}`: шаг (6 блоков, бегом 10), плавание и приземление 6, плеск, ломание блока и удар 10, установка
  блока 8, выстрел 12, взрыв 24. Шум дальше радиуса + 4 блока от ближайшего моба Директора отбрасывается, один вид
  не чаще раза в 2–6 тиков, всего не больше 20 за секунду (`NoiseGate`, счётчики `stats().noises`). Блок, поставленный
  стримером, — ещё и событие `bot_placed` (привычка «ставит стены»).
- **Способности (M16).** Мир стримера мобы не портят:
  - `break` — только блоки, поставленные стримером в этой сессии (до 4096), и временные блоки мобов; ближе 4.5
    блока, 15 тиков с частицами и звуком;
  - `place` и `tower` — временный булыжник: исчезает через `director.temp-block-seconds` (60 с), при выходе из
    `show` и при остановке плагина; блок под ногами стримера не убирается, пока он на нём стоит; башня — не выше
    стримера + 2;
  - `teleport` — только эндермен, до 32 блоков, не ближе 2 блоков к стримеру, раз в 2 с.

  Отказы считаются в `stats().abilities`.
- **Отказы** кадра и среза: `clean_mode`, `offline`, `too_many`, `bad_request`, `bad_size`, `out_of_area`, `busy`,
  `unknown_op`; появления: `unknown_kind`, `peaceful`, `capacity`, `bad_point`, `too_far`, `no_spot`,
  `spawn_blocked`.
- **Цикл не ждёт плагин и LLM.** Кадров в полёте не больше трёх, ответы применяются, когда придут. Система A —
  отдельным таймером 4 Гц; запрос к LLM асинхронный, к дедлайну (`SHOW_LLM_DEADLINE_MS`) без ответа звучит
  детерминированный фолбэк.
- **Что из симулятора живьём не исполняется:** точная скорость и направление на каждый тик (плагин получает точку
  на 4 клетки вперёд, путь строит Paper); ломание чужих построек (живьём — только блоки стримера этой сессии).
  Подробности и замеры — `CLOUD_DELIVERY_REPORT.md` §10.4 и §12.3, устройство охотников — `docs/AI_DIRECTOR.md` §13.

## 6. Что не входит в облачную работу

Нет доступа к VPS, к Paper-серверу владельца и к стрим-машине. Всё, что требует реального железа (GPU-энкодер,
реальная задержка сети), описано в документах как процедура стыковки и проверяется детерминированными
симуляторами и юнит-тестами. Плагин проверяется на локальном Paper той же сборки (1.21.1-133) с ботом Mineflayer
вместо стримера — там же настоящий Варден (`/summon`), см. `docs/SERVER_PACK.md`.
