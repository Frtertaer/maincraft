#!/usr/bin/env bash
# Сборка Paper-плагина MaincraftBridge одной командой, без ручных шагов и без репозитория PaperMC (R1.f):
#   - Gradle — обёрткой из репозитория (server-pack/paper-plugin/gradlew, Gradle 8.14.3 скачивается один раз);
#   - API Paper — из библиотек той же сборки Paper 1.21.1-133, что ставится на сервер: fetch-paper.mjs скачивает
#     её с fill.papermc.io, сверяет SHA-256 и раскладывает библиотеки (кеш — server-pack/.cache);
#   - сборка проходит тесты плагина (JUnit); jar воспроизводим — из тех же исходников тем же JDK тот же SHA-256.
# Рядом с jar пишется хеш исходников, из которых он собран: по нему --check отличает свежий jar от оставшегося
# от прошлой сборки. Скрипты установки (deploy-staging-linux.sh) зовут сборку сами, если jar нет или он устарел.
#
#   scripts/build-plugin.sh                # собрать с тестами, напечатать путь jar и SHA-256
#   scripts/build-plugin.sh --skip-tests   # только jar
#   scripts/build-plugin.sh --check        # jar собран из текущих исходников? да — путь и код 0, нет — причина, код 1
#
# Параметры:
#   --skip-tests   без тестов JUnit (быстрее; установка staging их не пропускает)
#   --offline      Gradle без сети: обёртка, JUnit и Paper уже скачаны
#   --check        ничего не собирать, только проверить jar
#
# Нужны JDK 21 (javac: apt install openjdk-21-jdk-headless) и Node.js 22+. Сеть нужна один раз: services.gradle.org
# (Gradle), repo.maven.apache.org (JUnit), fill.papermc.io и fill-data.papermc.io (Paper), piston-data.mojang.com.
#
# Код выхода: 0 — готово; 1 — сборка не удалась или (--check) jar нет либо он не из текущих исходников;
# 2 — неверные параметры.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PLUGIN="$ROOT/server-pack/paper-plugin"
CHECK=0
TASK=build
OFFLINE=()

usage() { sed -n '2,/^set -euo pipefail/p' "$0" | sed '$d' | sed 's/^# \{0,1\}//'; }
die() {
  printf 'build-plugin: %s\n' "$*" >&2
  exit 1
}
while [ $# -gt 0 ]; do
  case "$1" in
    --check) CHECK=1; shift ;;
    --skip-tests) TASK=assemble; shift ;;
    --offline) OFFLINE=(--offline); shift ;;
    -h | --help) usage; exit 0 ;;
    *) printf 'build-plugin: неизвестный параметр: %s (--help — список)\n' "$1" >&2; exit 2 ;;
  esac
done

VERSION=$(sed -n 's/^version = "\(.*\)"$/\1/p' "$PLUGIN/build.gradle.kts" | head -n 1)
[ -n "$VERSION" ] || die "нет строки version в $PLUGIN/build.gradle.kts"
JAR="$PLUGIN/build/libs/MaincraftBridge-$VERSION.jar"
STAMP="$PLUGIN/build/libs/.MaincraftBridge-$VERSION.jar.sources"
INPUTS=(build.gradle.kts settings.gradle.kts gradle/wrapper/gradle-wrapper.properties)

# хеш входов сборки: имена и содержимое исходников, скриптов Gradle и настроек обёртки
sources_sha() {
  (cd "$PLUGIN" && { find src -type f; printf '%s\n' "${INPUTS[@]}"; } | LC_ALL=C sort | xargs -d '\n' sha256sum) | sha256sum | cut -d' ' -f1
}

# jar собран из текущих исходников: путь — stdout, код 0; иначе причина — stdout, код 1
check_jar() {
  local newer
  if [ ! -f "$JAR" ]; then
    echo "плагин $VERSION не собран: нет server-pack/paper-plugin/build/libs/$(basename "$JAR")"
    return 1
  fi
  if [ -f "$STAMP" ]; then
    if [ "$(cat "$STAMP")" = "$(sources_sha)" ]; then
      echo "$JAR"
      return 0
    fi
    echo "$(basename "$JAR") собран из других исходников, чем сейчас в server-pack/paper-plugin"
    return 1
  fi
  # jar собран не этим скриптом (gradle build руками): свежесть — по времени файлов
  newer=$(cd "$PLUGIN" && find src "${INPUTS[@]}" -type f -newer "$JAR" -print -quit)
  if [ -n "$newer" ]; then
    echo "$(basename "$JAR") старше исходников: server-pack/paper-plugin/$newer новее"
    return 1
  fi
  echo "$JAR"
}

if [ "$CHECK" = 1 ]; then
  if check_jar; then exit 0; else exit 1; fi
fi

# версия javac: «Picked up JAVA_TOOL_OPTIONS…» JVM печатает тем же потоком раньше версии — берём строку «javac <версия>»
javac_version() { "$1" -version 2>&1 | awk '$1 == "javac" {print $2; exit}'; }
jdk_ok() { [[ "${1%%.*}" =~ ^[0-9]+$ ]] && [ "${1%%.*}" -ge 21 ]; }

# JDK для Gradle. gradlew берёт JAVA_HOME раньше PATH, а под sudo JAVA_HOME приходит из /etc/environment (pam_env)
# и может указывать на JDK старше, чем javac в PATH: на раннерах GitHub это JDK 17, и сборка падала с
# «release version 21 not supported», хотя проверка выше видела javac 21. Поэтому JAVA_HOME выбирается здесь: сначала
# заданный (если в нём JDK 21+), иначе JDK того javac, что в PATH. Gradle получает ровно проверенный JDK.
JAVA_PICKED=""
JAVAC_VER=""
if [ -n "${JAVA_HOME:-}" ] && [ -x "$JAVA_HOME/bin/javac" ]; then
  v=$(javac_version "$JAVA_HOME/bin/javac")
  if jdk_ok "$v"; then
    JAVA_PICKED=$JAVA_HOME
    JAVAC_VER=$v
  else
    printf 'build-plugin: JAVA_HOME=%s — JDK %s, нужен 21+; беру javac из PATH\n' "$JAVA_HOME" "${v:-?}" >&2
  fi
fi
if [ -z "$JAVA_PICKED" ]; then
  command -v javac > /dev/null 2>&1 || die "нужен JDK 21 (javac), например apt install openjdk-21-jdk-headless"
  JAVAC_VER=$(javac_version javac)
  jdk_ok "$JAVAC_VER" || die "нужен JDK 21+, сейчас javac ${JAVAC_VER:-?}"
  JAVA_PICKED=$(dirname "$(dirname "$(readlink -f "$(command -v javac)")")")
  [ -x "$JAVA_PICKED/bin/java" ] || die "у javac из PATH нет рядом java: $JAVA_PICKED/bin"
fi
export JAVA_HOME=$JAVA_PICKED
command -v node > /dev/null 2>&1 || die "нужен Node.js 22+ (fetch-paper.mjs)"
[ "$(node -e 'console.log(process.versions.node.split(".")[0])')" -ge 22 ] || die "нужен Node.js 22+, сейчас $(node -v)"

SRC_SHA=$(sources_sha)
echo "== Paper 1.21.1-133: библиотеки API (fetch-paper.mjs, SHA-256 сверяется)"
PAPER_JSON=$(node "$ROOT/server-pack/scripts/fetch-paper.mjs")
LIBS=$(node -e 'let s = ""; process.stdin.on("data", (d) => (s += d)).on("end", () => process.stdout.write(JSON.parse(s).libraries));' <<< "$PAPER_JSON")
[ -d "$LIBS" ] || die "fetch-paper.mjs не разложил библиотеки Paper: $LIBS"
echo "   $LIBS"

echo "== MaincraftBridge $VERSION: gradlew $TASK (JDK $JAVAC_VER, $JAVA_HOME)"
# без -q: в -q Gradle молчит и о том, какой тест JUnit упал (testLogging events failed).
# Сетевой сбой при скачивании зависимостей (Maven Central отвечает раннерам CI 429 Too Many Requests, обрыв, тайм-аут)
# — до трёх повторов с паузой 60, 120 и 240 с (кеш Gradle в CI для веток не сохраняется, и 429 держится минутами);
# провал сборки или тестов не повторяется. С второй попытки Gradle берёт зависимости сначала из зеркала Maven Central
# (BUILD_PLUGIN_MAVEN_MIRROR, по умолчанию зеркало Google; пустое значение — без зеркала): 429 от Central держался
# все четыре попытки (21.12, три прогона CI подряд), а нужен один jar аннотаций. Не нашлось в зеркале — Central.
MIRROR=${BUILD_PLUGIN_MAVEN_MIRROR-https://maven-central.storage-download.googleapis.com/maven2/}
GRADLE_LOG=$(mktemp)
trap 'rm -f -- "$GRADLE_LOG"' EXIT
for attempt in 1 2 3 4; do
  MIRROR_ARG=()
  [ "$attempt" -gt 1 ] && [ -n "$MIRROR" ] && MIRROR_ARG=("-PmavenMirror=$MIRROR")
  if (cd "$PLUGIN" && ./gradlew "$TASK" -PpaperLibs="$LIBS" "${MIRROR_ARG[@]}" --no-daemon --console=plain "${OFFLINE[@]}") 2>&1 | tee "$GRADLE_LOG"; then
    break
  fi
  if [ "$attempt" -lt 4 ] && grep -Eq 'status code (429|5[0-9][0-9])|Could not (GET|HEAD) |Connection reset|Read timed out|Connect timed out|Remote host terminated' "$GRADLE_LOG"; then
    pause=$(((1 << (attempt - 1)) * ${BUILD_PLUGIN_RETRY_PAUSE:-60}))
    printf 'build-plugin: сетевой сбой при скачивании зависимостей — повтор через %s с (%s из 4)%s\n' "$pause" "$((attempt + 1))" "${MIRROR:+, сначала зеркало $MIRROR}" >&2
    sleep "$pause"
    continue
  fi
  die "сборка Gradle не удалась"
done
[ -f "$JAR" ] || die "после сборки нет $JAR"
# прежние версии jar в build/libs не оставляем: установка берёт ровно один jar
find "$PLUGIN/build/libs" -maxdepth 1 -name 'MaincraftBridge-*.jar' ! -name "$(basename "$JAR")" -delete
printf '%s\n' "$SRC_SHA" > "$STAMP"
echo "jar:     $JAR"
echo "SHA-256: $(sha256sum "$JAR" | cut -d' ' -f1)"
