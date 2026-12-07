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

1. Клиент → `hello` `{ proto: "mc-bridge/1", token, role: "app" | "overlay" | "tool", want: ["world","director",…], resume?: {sessionId, lastSeq} }`
2. Сервер → `welcome` `{ sessionId, serverTime, tickRate: 20, channels, keyframeEvery: 100 }`, затем `world.keyframe`.
3. Пинг: `ping`/`pong` каждые 5 с; нет ответа 15 с → разрыв, клиент переподключается с backoff 0.5 → 8 с и `resume`.
4. Сервер хранит последние 2048 сообщений на канал; `resume` с `lastSeq` в окне → досылка; иначе свежий keyframe.

Аутентификация: `token` — HMAC-SHA256 от `{role, exp}` общим секретом сервера (выдаётся владельцем),
срок ≤ 24 ч. Роль `overlay` только читает. Роль `app` может отправлять команды из белого списка `control.*`.
Сырые консольные команды через мост запрещены.

### 5.3 Каналы и сообщения

| Тип | Направление | Частота | Нагрузка `d` |
|---|---|---|---|
| `world.keyframe` | S→C | при входе, каждые 5 с | все сущности в радиусе интереса: `[{id, type, x, y, z, yaw, hp, maxHp, flags}]` |
| `world.delta` | S→C | ≤ 20 Гц | изменённые сущности (поля только изменившиеся), `gone: [id]` |
| `bot.status` | S→C | 2 Гц | HP, голод, броня, инвентарь-сводка, режим, цель (как `botSnapshot`) |
| `warden.state` | S→C | 20 Гц в бою | `{id, anger, angerTarget, pose: "idle"/"roar"/"sniff"/"emerge"/"dig"/"fight", boomCharge, darknessIn}` |
| `director.state` | S→C | 4 Гц | `{menace, phase: "scout"/"pressure"/"peak"/"relief", squads: […], adaptations: […]}` |
| `persona.update` | S→C | событийно | `{entityId, name, traits, likes, hates, emotion, thought, line}` (Система A) |
| `chaos.event` | S→C | событийно | `{id, source: "donation"/"chat"/"vote", effect, amount, viewer, status}` |
| `telemetry.server` | S→C | 1 Гц | `{tps, mspt: {p50,p95,p99}, directorTickMs: {p50,p99}, players, entities}` |
| `control.chaos` | C→S | ≤ 2/с | `{effect, params, requestId}` → ответ `control.ack {requestId, ok, reason}` |
| `control.director` | C→S | редко | `{menaceBias, paused}` |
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
- **Live VPS Bridge**: URL `wss://…` + токен; приложение — клиент `role: "app"`.

## 6. Что не входит в облачную работу

Нет доступа к VPS, живому Paper-серверу и стрим-машине. Всё, что требует реального железа (GPU-энкодер,
реальная задержка сети, реальный Варден в мире), описано в документах как процедура стыковки и проверяется
детерминированными симуляторами и юнит-тестами.
