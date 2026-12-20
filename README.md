# Opus 5 × Minecraft

## Приложение Maincraft — для всех

В папке [`app/`](app/README.md) лежит приложение для ПК с установщиком в один клик: оно само скачивает
Java и сервер, запускает мир, поселяет в нём ИИ-персонажей с характером и позволяет настраивать их
и придумывать свои команды — без PowerShell и ручной настройки.
Готовый установщик для Windows собирает GitHub Actions (**Actions → Desktop app**, артефакт
`Maincraft-Setup-windows`; при публикации тега `v*` — страница Releases).

![Maincraft](app/docs/screenshots/home.png)

## Шоу-стек на Linux: с нуля до стрима

Плагин MaincraftBridge на Paper 1.21.1, show-сервис (оверлей OBS, REST и WebSocket для сайта, донаты, ИИ-Директор)
и установка одной командой. Один маршрут, по шагам; подробности — по ссылкам в конце. Нужны Linux (с systemd или без,
`--no-systemd`), JDK 21 (`javac`), Node.js 22+ и `sudo`. Порт 25565 и мир боевого сервера скрипты не трогают.

1. **Код.** `git clone https://github.com/Frtertaer/maincraft && cd maincraft`. Плагин отдельно собирать не нужно:
   установка соберёт его сама (`scripts/build-plugin.sh`: Gradle, JUnit, библиотеки Paper со сверкой SHA-256).
2. **Сначала staging.** Отдельный Paper на 25566 со своим миром, рядом с боевым сервером. Сначала только проверки
   и план, потом установка с запуском:

   ```bash
   sudo scripts/deploy-staging-linux.sh --accept-eula --dry-run
   sudo scripts/deploy-staging-linux.sh --accept-eula --start
   ```

   `--accept-eula` — ваше согласие с [Minecraft EULA](https://aka.ms/MinecraftEULA). Скрипт ждёт, пока Paper
   поднимет порт и show-сервис свяжется с мостом плагина, и печатает адреса, команду выпуска токена OBS и
   управление службами (`show-staging-paper`, `show-staging-show`).
3. **Цепочка жива.** `curl -s http://127.0.0.1:8791/api/v1/health` — в ответе `"ok": true` и `"upstream": "open"`.
4. **Токены.** Команду для токена оверлея установка печатает целиком (строка «токен OBS»). Так же, с
   `--role operator --ttl 12h --sub owner`, выпускается токен консоли владельца: только он переключает CLEAN RUN и
   SHOW MODE (`POST /api/v1/mode`). Все роли — `node scripts/bridge-token.mjs --help`.
5. **OBS.** Browser Source с адресом `http://127.0.0.1:8791/overlay?token=<токен overlay>`, 1920×1080, Custom FPS
   60, «Shutdown source when not visible» выключено. С другой машины — через `ssh -L` или TLS-прокси
   ([WEB_API.md §1](docs/WEB_API.md#снаружи-tls-прокси)). Настройки OBS для 1080p60 —
   [STREAM_60FPS_SETUP.md §6](docs/STREAM_60FPS_SETUP.md).
6. **Донаты и модерация.** По умолчанию выключены. Включаются в `/opt/show-staging/show.env`: `SHOW_DONATIONS=1`,
   источник (вебхук с `SHOW_DONATIONS_WEBHOOK_SECRET` или `DONATIONALERTS_TOKEN`), площадки фильтра
   `SHOW_MODERATION_PLATFORMS=twitch` (или `youtube`, `kick`, `vk`, несколько через запятую). В игру донаты идут
   только в SHOW MODE и при двух флагах: `SHOW_DONATIONS_TRIGGER_GAMEPLAY=1` в `show.env` и
   `MAINCRAFT_DONATIONS_TRIGGER_GAMEPLAY=true` в `/opt/show-staging/paper.env` (или `/bridge donations gameplay on`
   в консоли сервера). Затем `sudo systemctl restart show-staging-show show-staging-paper`.
   Проверка без денег — эмулятор ([WEB_API.md §9.5](docs/WEB_API.md)).
7. **Боевой сервер.** Когда на staging всё нравится, тот же стек ставится к боевому Paper:

   ```bash
   sudo scripts/deploy-show-linux.sh --prod-dir /srv/minecraft --prod-unit minecraft --dry-run
   sudo scripts/deploy-show-linux.sh --prod-dir /srv/minecraft --prod-unit minecraft
   # перезапуск сервера — когда удобно, сами:
   sudo systemctl restart minecraft
   sudo scripts/deploy-show-linux.sh --check
   ```

   Скрипт кладёт jar в `plugins/` (прежний — в копию), ставит службу `maincraft-show` и передаёт серверу секрет
   моста; сам сервер не останавливает. `--check` после перезапуска пишет «цепочка работает». Без systemd у сервера
   вместо `--prod-unit` скрипт подскажет строку для скрипта запуска.
8. **Обновление и откат.** `git pull` и та же команда установки — новый выпуск. `--rollback` возвращает прежний,
   `--releases` показывает список, `--uninstall` убирает шоу-стек (мир и секреты остаются, `--purge` — всё). Так же
   у `deploy-staging-linux.sh`.

Подробности: установка и эксплуатация — [SERVER_PACK.md](docs/SERVER_PACK.md) §4–§6, токены, REST, WebSocket и
донаты — [WEB_API.md](docs/WEB_API.md), фильтр для площадок — [MODERATION.md](docs/MODERATION.md), ИИ-Директор —
[AI_DIRECTOR.md](docs/AI_DIRECTOR.md). Справка у каждого скрипта — `--help`.

Ниже — описание исходного консольного режима (скрипты PowerShell), который по-прежнему работает.

Локальный эксперимент: Paper-сервер работает на этом ПК, а `OpusBot` входит в мир отдельным персонажем через Mineflayer. Модель получает структурированное состояние мира, выбирает действие и может автономно добывать ресурсы, крафтить, исследовать и выполнять команды.

## Текущее состояние

Уже проверено реальным запуском:

- Paper 1.21.1 запускается на локальной OpenJDK 21;
- `OpusBot` подключается отдельным offline-персонажем;
- API принимает ключ из `C:\Users\user\Desktop\opus4.8api.txt` и возвращает модель с ID `claude-opus-5`;
- бот осматривает мир, планирует действия, добывает древесину и крафтит предметы;
- в контрольном survival-прогоне бот действительно изготовил `spruce_planks` и `crafting_table`; результат подтверждён сервером по настоящему инвентарю;
- POV бота открывается на `http://127.0.0.1:3007`; viewer слушает только localhost;
- сервер и бот корректно останавливаются без ошибок.

## Может ли Opus пройти Minecraft

Технически такой агент может пройти игру, но текущая версия пока не гарантирует полное автономное прохождение.

Сейчас реализованы:

- перемещение, поиск и добыча блоков;
- крафт и выбор подходящего инструмента;
- плавка в печи;
- еда, сон и ограниченный ближний бой;
- установка и активация блоков/предметов;
- просмотр, изъятие и складывание предметов в контейнеры;
- многошаговая цель, история действий и лимиты API;
- координаты мобов, предметов, ресурсов и опасностей.

Для надёжного полного прохождения ещё нужны высокоуровневые детерминированные навыки: стабильное строительство Nether-портала, навигация по Nether/stronghold, добыча blaze rods и pearls, дальний бой с драконом, восстановление после смерти и проверяемый детектор победы. Opus уже может развиваться и экспериментировать в survival, но фразу «игра пройдена» следует считать доказанной только после реального убийства дракона и серверного подтверждения.

## Лицензия Minecraft

Для режима `Paper + OpusBot + browser viewer` купленная копия Minecraft не нужна: игровой клиент вообще не запускается.

Собственная лицензия Minecraft Java нужна только если вы хотите лично войти в этот мир официальным клиентом. Боту отдельная лицензия не нужна. Сервер используется только локально с `online-mode=false` и привязкой к `127.0.0.1`.

## Быстрый запуск

Первоначальная установка уже выполнена. Для воспроизводимого развёртывания с нуля:

```powershell
cd D:\maincraft
.\install-java.ps1 -Mode Portable

# Сначала прочитайте https://aka.ms/MinecraftEULA.
# Параметр ниже означает явное принятие EULA.
.\server\setup-server.ps1 -AcceptEula
```

Обычный запуск выполняется в двух окнах PowerShell.

Окно 1 — сервер:

```powershell
cd D:\maincraft\server
.\start-server.ps1
```

Окно 2 — бот:

```powershell
cd D:\maincraft
.\start-bot.ps1
```

После появления строки `Spawned` откройте:

```text
http://127.0.0.1:3007
```

Для остановки бота введите `exit` в его консоли. Сервер останавливается командой `stop` в серверной консоли.

## Управление ботом

Команды вводятся в локальной консоли бота:

```text
status
!mode auto
!mode hybrid
!mode listen
!mode observe
!goal добудь дерево, сделай каменные инструменты и безопасное убежище
!pause
!resume
!stop
!vision on
!vision off
exit
```

Режимы:

| Режим | Поведение |
|---|---|
| `auto` | Самостоятельно развивается по текущей цели |
| `hybrid` | Развивается сам и принимает локальные команды |
| `listen` | Действует только после команды |
| `observe` | Почти не меняет мир |

Команды из игрового чата по умолчанию отключены: offline-ник нельзя считать надёжной авторизацией. Это также защищает API-бюджет от посторонних команд.

## API и ключ

Ключ читается в таком порядке:

1. переменная окружения `OPUS_API_KEY`;
2. файл `C:\Users\user\Desktop\opus4.8api.txt`.

Сырой ключ не записывается в логи и не хранится внутри JSON-конфига. Проверка API:

```powershell
cd D:\maincraft\agent
npm run check-api
```

Важно: проект сейчас обращается к стороннему Anthropic-совместимому endpoint `api.cheat-ai.shop`. Код проверяет HTTPS, разрешённый host, доступность заявленной модели и совпадение ID ответа с `claude-opus-5`, но технически не может криптографически доказать, какая модель находится за сторонним прокси. Используйте только ключ, предназначенный именно для этого сервиса.

В `agent\config.json` установлены ограничения на запросы, частоту и суммарные токены одной сессии.

## Vision (Opus 5)

Есть два режима:

| source | Что видит модель |
|---|---|
| `viewer` (рекомендуется) | Синтетический first-person JPEG из `bot.world` (raycast + canvas). Без desktop capture. |
| `file` | Читает готовый JPEG `D:\maincraft\logs\vision_frame.jpg` (ручной/внешний захват). |

Запуск vision-версии (отдельный конфиг):

```powershell
cd D:\maincraft\server
.\start-server.ps1

# другое окно
cd D:\maincraft
.\start-bot-vision.ps1
```

Конфиг: `agent\config.vision.json` — `vision.enabled=true`, `source=viewer`, кадр раз в `everyNTicks` brain-тиков (`tickMs` по умолчанию 5000 ms). Последний кадр пишется в `logs\vision_frame.jpg` для отладки.

В уже запущенном боте (если source=file|viewer):

```text
!vision on
!vision off
```

Только из **локальной** консоли бота. Desktop/screen capture намеренно запрещён (безопасность).

**Стоимость:** каждый vision-тик шлёт JPEG в `claude-opus-5` — токенов заметно больше, чем у text-only. Для экономии подними `everyNTicks` или `tickMs`.

Browser viewer (`http://127.0.0.1:3007`) **не** отправляет изображение модели и работает отдельно от vision.

## Безопасность

- Paper слушает только `127.0.0.1:25565`.
- Viewer слушает только `127.0.0.1:3007`.
- Не меняйте `server-ip` и не публикуйте offline-сервер в интернет.
- Перед важным экспериментом копируйте `server\world`.
- API-вызовы расходуют токены; для длительных сессий используйте `listen` или увеличьте `tickMs`.
- В npm-аудите нет high/critical проблем; остаётся транзитивное moderate-предупреждение `uuid`, для которого у текущей цепочки Mineflayer нет готового исправления.

## Проверки

```powershell
cd D:\maincraft\agent
npm run check
npm run check-api
```

Логи интеграционных прогонов находятся в `D:\maincraft\logs` и исключены из git.

