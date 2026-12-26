#!/usr/bin/env bash
# Демо ИИ-Директора одной командой (M10): изолированный Paper 1.21.1 + плагин MaincraftBridge + show-сервис
# с Директором и подписями над мобами (дебаг-метки: вид · действие · контрмера · ★ немезида) + бот-стример.
# Сервер во временном каталоге на 127.0.0.1 и случайных портах: боевой сервер (25565) и его миры не трогаются.
#
#   scripts/demo-director.sh --accept-eula                            # лес, Директор сам решает темп, бот-стример
#   scripts/demo-director.sh --accept-eula --scene cave --mobs 24     # пещера, стресс: держать 24 моба
#   scripts/demo-director.sh --accept-eula --no-bot --streamer Nick   # стримера играет человек (клиент 1.21.1)
#   scripts/demo-director.sh --accept-eula --duration 120             # 2 минуты и выход (проверка)
#   scripts/demo-director.sh --accept-eula --lines                    # печатать каждую реплику моба
#
# --accept-eula — согласие с Minecraft EULA (https://aka.ms/MinecraftEULA): без него сервер не запускается.
# Печатает адрес сервера (зашедшие — зрители), ссылку оверлея для OBS и раз в 5 с строку состояния.
# Нужны: Node.js 22+, Java 21+, собранный плагин (docs/SERVER_PACK.md), для бота — Mineflayer из agent/node_modules
# (cd agent && npm ci; код agent/ не меняется). Paper 1.21.1-133 при первом запуске скачивается с fill-data.papermc.io.
# Реплики мобов по умолчанию детерминированные; с LLM — переменные show-сервиса (docs/WEB_API.md), например:
#   CE_LLM_PROVIDER=anthropic CE_LLM_MODEL=<модель> OPUS_API_KEY=<ключ> scripts/demo-director.sh --accept-eula
# Медленной модели (ответ дольше 1.5 с) нужны SHOW_LLM_TIMEOUT_MS и SHOW_LLM_DEADLINE_MS больше (docs/WEB_API.md).
# Код выхода: 0 — Директор отработал, 1 — нет, 2 — не хватает Node.js, Java, плагина или Mineflayer.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

die() {
  echo "demo-director: $*" >&2
  exit 2
}

command -v node >/dev/null 2>&1 || die "нужен Node.js 22+ (https://nodejs.org)"
node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 22 ? 0 : 1)' || die "нужен Node.js 22+, сейчас $(node -v)"
command -v java >/dev/null 2>&1 || die "нужна Java 21+ (например, apt install openjdk-21-jre-headless)"
JAVA_MAJOR="$(java -version 2>&1 | sed -n 's/.*version "\([0-9]*\).*/\1/p' | head -1)"
[ -n "$JAVA_MAJOR" ] && [ "$JAVA_MAJOR" -ge 21 ] || die "нужна Java 21+, сейчас: $(java -version 2>&1 | head -1)"
ls "$ROOT"/server-pack/paper-plugin/build/libs/MaincraftBridge-*.jar >/dev/null 2>&1 \
  || die "нет собранного плагина в server-pack/paper-plugin/build/libs (сборка: docs/SERVER_PACK.md, «Сборка плагина»)"
case " $* " in
  *" --no-bot "*) ;;
  *)
    node -e 'require("node:module").createRequire(process.argv[1]).resolve("mineflayer")' "$ROOT/agent/package.json" >/dev/null 2>&1 \
      || die "для бота-стримера нужен Mineflayer: cd agent && npm ci (или --no-bot и свой клиент)"
    ;;
esac
exec node "$ROOT/server-pack/scripts/demo-director.mjs" "$@"
