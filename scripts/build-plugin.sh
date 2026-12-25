#!/usr/bin/env bash
# Сборка Paper-плагина MaincraftBridge одной командой, без ручных шагов и без репозитория PaperMC (R1.f):
#   - Gradle — обёрткой из репозитория (server-pack/paper-plugin/gradlew, Gradle 8.14.3 скачивается один раз);
#   - API Paper — из библиотек той же сборки Paper 1.21.1-133, что ставится на сервер: fetch-paper.mjs скачивает
#     её с fill-data.papermc.io, сверяет SHA-256 и раскладывает библиотеки (кеш — server-pack/.cache);
#   - сборка проходит тесты плагина (JUnit); jar воспроизводим — из тех же исходников тем же JDK тот же SHA-256.
# Рядом с jar пишется хеш исходников, из которых он собран: по нему --check отличает свежий jar от оставшегося
# от прошлой сборки. Скрипты установки (deploy-staging-linux.sh) зовут сборку сами, если jar нет или он устарел.
#
#   scripts/build-plugin.sh                # собрать с тестами, напечатать путь jar и SHA-256
#   scripts/build-plugin.sh --skip-tests   # только jar
#   scripts/build-plugin.sh --check        # jar собран из текущих исходников? да — путь и код 0, нет — причина, код 1
#   scripts/build-plugin.sh --jdk          # каким JDK пойдёт сборка: версия и каталог — код 0; нет JDK 21+ — причина, код 1
#
# Параметры:
#   --skip-tests   без тестов JUnit (быстрее; установка staging их не пропускает)
#   --offline      Gradle без сети: обёртка, JUnit и Paper уже скачаны
#   --check        ничего не собирать, только проверить jar
#   --jdk          ничего не собирать, только выбрать JDK
#
# Нужны JDK 21 (javac: apt install openjdk-21-jdk-headless) и Node.js 22+. Сеть нужна один раз: services.gradle.org
# (Gradle), repo.maven.apache.org (JUnit), fill-data.papermc.io (Paper), piston-data.mojang.com.
# Обрыв, тайм-аут, 429 или 5xx при скачивании зависимостей Gradle — до трёх повторов, и зависимости тогда ищутся
# сначала в зеркале Maven Central у Google: раннерам CI Central отвечает 429 (Too Many Requests) минутами подряд.
# Ошибка сборки или теста не повторяется.
# JDK один и для проверки версии, и для Gradle: JAVA_HOME, если там JDK 21+, иначе JDK того javac, что первый в PATH.
# Выбранный передаётся gradlew в JAVA_HOME. sudo сбрасывает окружение, и JAVA_HOME приходит из /etc/environment
# (pam_env): там бывает старый JDK, хотя в PATH JDK 21 (так в CI на раннере GitHub). Без выбора Gradle собирал бы
# старым JDK и падал: «release version 21 not supported».
#
# Код выхода: 0 — готово; 1 — сборка не удалась, (--check) jar нет либо он не из текущих исходников, (--jdk) нет
# JDK 21+; 2 — неверные параметры.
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
    --jdk) CHECK=jdk; shift ;;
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

# «Picked up JAVA_TOOL_OPTIONS…» JVM печатает тем же потоком раньше версии: берём строку «javac <версия>»
javac_version() { "$1" -version 2>&1 | awk '$1 == "javac" {print $2; exit}'; }
jdk21() { [[ "${1%%.*}" =~ ^[0-9]+$ ]] && [ "${1%%.*}" -ge 21 ]; }

# JDK для сборки: JDK_HOME и JDK_VER, код 0; JDK_NOTE — почему не JAVA_HOME (или почему JDK нет, тогда код 1)
JDK_HOME=""
JDK_VER=""
JDK_NOTE=""
pick_jdk() {
  local v javac home
  if [ -n "${JAVA_HOME:-}" ]; then
    if [ -x "$JAVA_HOME/bin/javac" ] && [ -x "$JAVA_HOME/bin/java" ]; then
      v=$(javac_version "$JAVA_HOME/bin/javac")
      if jdk21 "$v"; then
        JDK_HOME=$JAVA_HOME JDK_VER=$v
        return 0
      fi
      JDK_NOTE="JAVA_HOME=$JAVA_HOME — JDK ${v:-?}, нужен 21+"
    else
      JDK_NOTE="JAVA_HOME=$JAVA_HOME — не JDK (нет bin/javac или bin/java)"
    fi
  fi
  if ! javac=$(command -v javac); then
    JDK_NOTE="${JDK_NOTE:+$JDK_NOTE; }javac в PATH нет"
    return 1
  fi
  # /usr/bin/javac — ссылка через alternatives на <JDK>/bin/javac: каталог JDK — на два уровня выше
  javac=$(readlink -f "$javac")
  home=${javac%/*}
  home=${home%/*}
  v=$(javac_version "$javac")
  if ! jdk21 "$v"; then
    JDK_NOTE="${JDK_NOTE:+$JDK_NOTE; }javac в PATH ($javac) — JDK ${v:-?}"
    return 1
  fi
  if [ ! -x "$home/bin/java" ]; then
    JDK_NOTE="${JDK_NOTE:+$JDK_NOTE; }у javac в PATH ($javac) нет рядом bin/java: задайте JAVA_HOME каталогом JDK 21"
    return 1
  fi
  JDK_HOME=$home JDK_VER=$v
  if [ -n "$JDK_NOTE" ]; then JDK_NOTE="$JDK_NOTE: берём JDK из PATH"; fi
}

if [ "$CHECK" = 1 ]; then
  if check_jar; then exit 0; else exit 1; fi
fi
if [ "$CHECK" = jdk ]; then
  if pick_jdk; then
    echo "JDK $JDK_VER: $JDK_HOME${JDK_NOTE:+ ($JDK_NOTE)}"
    exit 0
  fi
  echo "нужен JDK 21+ (javac), например apt install openjdk-21-jdk-headless: $JDK_NOTE"
  exit 1
fi

pick_jdk || die "нужен JDK 21+ (javac), например apt install openjdk-21-jdk-headless: $JDK_NOTE"
command -v node > /dev/null 2>&1 || die "нужен Node.js 22+ (fetch-paper.mjs)"
[ "$(node -e 'console.log(process.versions.node.split(".")[0])')" -ge 22 ] || die "нужен Node.js 22+, сейчас $(node -v)"

SRC_SHA=$(sources_sha)
echo "== Paper 1.21.1-133: библиотеки API (fetch-paper.mjs, SHA-256 сверяется)"
PAPER_JSON=$(node "$ROOT/server-pack/scripts/fetch-paper.mjs")
LIBS=$(node -e 'let s = ""; process.stdin.on("data", (d) => (s += d)).on("end", () => process.stdout.write(JSON.parse(s).libraries));' <<< "$PAPER_JSON")
[ -d "$LIBS" ] || die "fetch-paper.mjs не разложил библиотеки Paper: $LIBS"
echo "   $LIBS"

echo "== MaincraftBridge $VERSION: gradlew $TASK (JDK $JDK_VER: $JDK_HOME)"
if [ -n "$JDK_NOTE" ]; then echo "   $JDK_NOTE"; fi
GRADLE_LOG=$(mktemp)
trap 'rm -f -- "$GRADLE_LOG"' EXIT
gradle() {
  (cd "$PLUGIN" && JAVA_HOME="$JDK_HOME" ./gradlew "$TASK" -PpaperLibs="$LIBS" --no-daemon --console=plain -q "${OFFLINE[@]}" "$@") 2>&1 | tee "$GRADLE_LOG"
}
network_failure() {
  grep -Eq 'status code (408|429|5[0-9][0-9])|HTTP response code: (429|5[0-9][0-9])|[Tt]imed out|Connection (reset|refused)|UnknownHostException|(Name|service) not known|Temporary failure in name resolution|terminated the handshake' "$GRADLE_LOG"
}
MIRROR=https://maven-central.storage-download.googleapis.com/maven2/
MIRROR_ARG=()
read -ra PAUSES <<< "${BUILD_PLUGIN_RETRY_PAUSES:-5 30 90}" # секунды; переменная — для тестов скрипта
for pause in "${PAUSES[@]}" last; do
  if gradle "${MIRROR_ARG[@]}"; then break; fi
  if [ "$pause" = last ] || ! network_failure; then die "сборка Gradle не удалась"; fi
  echo "   сеть подвела — повтор через $pause с, зависимости сначала из $MIRROR"
  MIRROR_ARG=("-PmavenMirror=$MIRROR")
  sleep "$pause"
done
[ -f "$JAR" ] || die "после сборки нет $JAR"
# прежние версии jar в build/libs не оставляем: установка берёт ровно один jar
find "$PLUGIN/build/libs" -maxdepth 1 -name 'MaincraftBridge-*.jar' ! -name "$(basename "$JAR")" -delete
printf '%s\n' "$SRC_SHA" > "$STAMP"
echo "jar:     $JAR"
echo "SHA-256: $(sha256sum "$JAR" | cut -d' ' -f1)"
