# syntax=docker/dockerfile:1
# Paper 1.21.1-133 + плагин MaincraftBridge (docs/SERVER_PACK.md). Контекст сборки — каталог server-pack:
#   cd server-pack/docker && docker compose up -d --build
# Сборка Paper закреплена: та же, что на сервере владельца (server/version_history.json) и в интеграционном тесте
# (server-pack/scripts/paper-it.mjs). SHA-256 — из API PaperMC (fill.papermc.io), её же сверяет fetch-paper.mjs.
# Образ содержит сервер Mojang, пропатченный при сборке (paperclip скачивает его с piston-data.mojang.com): собирайте
# образ на своём сервере и не публикуйте в реестрах — распространять сервер Mojang нельзя, поэтому Paper и ставится
# через paperclip.

ARG PAPER_VERSION=1.21.1
ARG PAPER_BUILD=133
ARG PAPER_SHA256=39bd8c00b9e18de91dcabd3cc3dcfa5328685a53b7187a2f63280c22e2d287b9

# 1. Paper: скачать, сверить SHA-256, разложить библиотеки и пропатченный сервер (paperclip.patchonly: без запуска)
FROM eclipse-temurin:21-jdk AS paper
ARG PAPER_VERSION
ARG PAPER_BUILD
ARG PAPER_SHA256
WORKDIR /opt/paper
RUN set -eux; \
    command -v curl >/dev/null || { apt-get update; apt-get install -y --no-install-recommends curl ca-certificates; rm -rf /var/lib/apt/lists/*; }; \
    curl -fsSL --retry 3 -A "maincraft-server-pack/1.0" -o paper.jar \
      "https://fill-data.papermc.io/v1/objects/${PAPER_SHA256}/paper-${PAPER_VERSION}-${PAPER_BUILD}.jar"; \
    echo "${PAPER_SHA256}  paper.jar" | sha256sum -c -; \
    java -Dpaperclip.patchonly=true -jar paper.jar; \
    test -d libraries; \
    test -d versions

# 2. Плагин: собирается против API этой же сборки Paper; JUnit-тесты идут при сборке образа
FROM gradle:8.14.3-jdk21 AS plugin
WORKDIR /src
COPY paper-plugin/ ./
COPY --from=paper /opt/paper/libraries /opt/paper/libraries
RUN gradle build --no-daemon --console=plain -PpaperLibs=/opt/paper/libraries

# 3. Запуск: JRE без root; мир, настройки и архивы — в томе /data
FROM eclipse-temurin:21-jre
RUN set -eux; \
    groupadd --system --gid 25565 minecraft; \
    useradd --system --uid 25565 --gid minecraft --home-dir /data --shell /usr/sbin/nologin minecraft; \
    mkdir -p /data; \
    chown minecraft:minecraft /data
COPY --from=paper /opt/paper /opt/paper
COPY --from=plugin /src/build/libs/ /opt/maincraft/
COPY --chmod=755 docker/entrypoint.sh /opt/maincraft/entrypoint.sh
ENV PAPER_HOME=/opt/paper \
    DATA=/data \
    MEMORY=4G \
    BRIDGE_PORT=8765
USER minecraft
WORKDIR /data
VOLUME ["/data"]
# 8765 — мост (в compose не публикуется: к нему ходит Caddy по внутренней сети, MAINCRAFT_BRIDGE_HOST=0.0.0.0)
EXPOSE 25565 8765
HEALTHCHECK --interval=30s --timeout=10s --start-period=180s --retries=3 CMD ["/opt/maincraft/entrypoint.sh", "health"]
ENTRYPOINT ["/opt/maincraft/entrypoint.sh"]
CMD ["run"]
