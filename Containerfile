FROM docker.io/oven/bun:1 AS web-build
WORKDIR /web
COPY web/package.json web/bun.lock ./
RUN bun install --frozen-lockfile
COPY web/ .
RUN bun run build

FROM docker.io/library/rust:1-trixie AS rust-build
WORKDIR /source
COPY Cargo.toml Cargo.lock ./
COPY src src
COPY runtime/skills runtime/skills
RUN cargo build --release --locked --bins

# CI replaces these two stages with its native build through named build contexts
FROM scratch AS web
COPY --from=web-build /web/dist /

FROM scratch AS bin
COPY --from=rust-build /source/target/release/rally /source/target/release/rally-server /

FROM docker.io/library/debian:trixie-slim
RUN apt-get update && apt-get install -y --no-install-recommends podman git openssh-client ca-certificates curl libssl3t64 && rm -rf /var/lib/apt/lists/*
COPY --from=bin /rally /rally-server /usr/local/bin/
COPY --from=web / /opt/rally/web
COPY scripts/fetch-embeddings.sh /opt/rally/
RUN sh /opt/rally/fetch-embeddings.sh /opt/rally/embeddings
ARG RALLY_RUNTIME_IMAGE=localhost/rally-runtime:local
ARG RALLY_RUNTIME_MODE=build
# Include the selected worker in Podman's layer cache key before persisting these defaults
RUN test -n "$RALLY_RUNTIME_IMAGE" && { [ "$RALLY_RUNTIME_MODE" = build ] || [ "$RALLY_RUNTIME_MODE" = pull ]; }
ENV RALLY_RUNTIME_IMAGE=$RALLY_RUNTIME_IMAGE RALLY_RUNTIME_MODE=$RALLY_RUNTIME_MODE
ENV RALLY_WEB_DIR=/opt/rally/web RALLY_EMBEDDING_DIR=/opt/rally/embeddings
ENTRYPOINT ["rally-server"]
