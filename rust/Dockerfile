# Rust show-сервис Maincraft. Сборка из корня репозитория:
#   docker build -f rust/Dockerfile -t maincraft-show .                       # без Директора, без Node (по умолчанию)
#   docker build -f rust/Dockerfile --target director -t maincraft-show .     # с Node для SHOW_DIRECTOR=1
# Запуск — rust/docker-compose.yml (сеть хоста, слушает только 127.0.0.1:8792).
FROM rust:1-bookworm AS build
WORKDIR /src
COPY rust/Cargo.toml rust/Cargo.lock ./
COPY rust/show-service ./show-service
# Остальные члены workspace (мост и паритет из M17) нужны cargo, чтобы прочитать workspace; собирается только сервис.
COPY rust/crates ./crates
# Необязательный CA для сборки за TLS-прокси: --secret id=extra_ca,src=ca.crt (на обычном сервере не нужен).
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=secret,id=extra_ca,required=false \
    if [ -s /run/secrets/extra_ca ]; then export CARGO_HTTP_CAINFO=/run/secrets/extra_ca; fi; \
    cargo build --release --locked -p maincraft-show && strip target/release/maincraft-show

# С Директором: тот же сервис + Node 22 для помощника rust/director-sidecar (код Директора из modules без изменений).
FROM node:22-bookworm-slim AS director
RUN useradd --system --no-create-home --uid 10790 maincraft
COPY --from=build /src/target/release/maincraft-show /usr/local/bin/maincraft-show
COPY modules /opt/maincraft-show/modules
COPY rust/director-sidecar /opt/maincraft-show/rust/director-sidecar
ENV SHOW_HTTP_HOST=127.0.0.1 \
    SHOW_HTTP_PORT=8792 \
    SHOW_STATIC_ROOT=/opt/maincraft-show/modules \
    SHOW_DIRECTOR_NODE=/usr/local/bin/node
USER maincraft
EXPOSE 8792
HEALTHCHECK --interval=30s --timeout=3s CMD ["/bin/bash", "-c", "exec 3<>/dev/tcp/127.0.0.1/${SHOW_HTTP_PORT} || exit 1"]
ENTRYPOINT ["/usr/local/bin/maincraft-show"]
CMD ["serve"]

# Без Директора (последняя стадия — по умолчанию): только сервис и статика.
FROM debian:bookworm-slim AS show
RUN useradd --system --no-create-home --uid 10790 maincraft
COPY --from=build /src/target/release/maincraft-show /usr/local/bin/maincraft-show
# оверлей OBS и его модули (тесты и node_modules сервис не отдаёт)
COPY modules /opt/maincraft-show/modules
ENV SHOW_HTTP_HOST=127.0.0.1 \
    SHOW_HTTP_PORT=8792 \
    SHOW_STATIC_ROOT=/opt/maincraft-show/modules
USER maincraft
EXPOSE 8792
HEALTHCHECK --interval=30s --timeout=3s CMD ["/bin/bash", "-c", "exec 3<>/dev/tcp/127.0.0.1/${SHOW_HTTP_PORT} || exit 1"]
ENTRYPOINT ["/usr/local/bin/maincraft-show"]
CMD ["serve"]
