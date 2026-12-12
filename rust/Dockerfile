# Rust show-сервис Maincraft. Сборка из корня репозитория:
#   docker build -f rust/Dockerfile -t maincraft-show .
# Запуск — rust/docker-compose.yml (сеть хоста, слушает только 127.0.0.1:8792).
FROM rust:1-bookworm AS build
WORKDIR /src
COPY rust/Cargo.toml rust/Cargo.lock ./
COPY rust/show-service ./show-service
RUN cargo build --release --locked && strip target/release/maincraft-show

FROM debian:bookworm-slim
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
