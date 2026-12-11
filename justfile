export RALLY_DEV_PORT := env("RALLY_DEV_PORT", "8788")
export RALLY_DATA := justfile_directory() / ".rally-dev"
# The server's configuration, which `just dev-setup` creates
export RALLY_CONFIG := RALLY_DATA / "rally.toml"
export RALLY_DEV_DB_CONTAINER := env("RALLY_DEV_DB_CONTAINER", "rally-dev-db")
export RALLY_DEV_DB_PORT := env("RALLY_DEV_DB_PORT", "5433")
export DATABASE_URL := "postgresql://rally:rally@127.0.0.1:" + RALLY_DEV_DB_PORT + "/rally_dev"
export RALLY_RUNTIME_IMAGE := "localhost/rally-runtime:dev"
export CARGO_TARGET_DIR := env("CARGO_TARGET_DIR", "target")

# Start the frontend with hot reloading
dev-frontend:
    cd web && bun run dev

# Build and run the server
dev-backend: _db
    RALLY_BOOTSTRAP_SECRET="$(cat "$RALLY_DATA/bootstrap-secret")" cargo run --locked --bin rally-server

# Run the CLI against the development server
[positional-arguments]
dev-cli *args:
    RALLY_URL="http://127.0.0.1:$RALLY_DEV_PORT" cargo run --bin rally -- "$@"

# Prepare the database, web dependencies and worker login
dev-setup: _db
    #!/usr/bin/env bash
    set -eu
    umask 077
    mkdir -p "$RALLY_DATA/codex"
    if [[ ! -e "$RALLY_DATA/codex.toml" ]]; then cp examples/codex.toml "$RALLY_DATA/codex.toml"; fi
    if [[ ! -e "$RALLY_CONFIG" ]]; then
        # Workers reach the server outside Podman through pasta's loopback forwarding
        cat > "$RALLY_CONFIG" <<TOML
    url = "http://127.0.0.1:5173"
    listen = "127.0.0.1:$RALLY_DEV_PORT"
    data = "."

    [engine]
    network = "pasta:-T,$RALLY_DEV_PORT"
    worker_url = "http://127.0.0.1:$RALLY_DEV_PORT"

    [runtime]
    image = "$RALLY_RUNTIME_IMAGE"
    mode = "existing"

    [harness]
    config = "codex.toml"
    TOML
    fi
    if [[ ! -s "$RALLY_DATA/bootstrap-secret" ]]; then openssl rand -hex 24 > "$RALLY_DATA/bootstrap-secret"; fi
    (cd web && bun install --frozen-lockfile)
    just dev-image
    # Build the server for Codex login
    cargo build --locked --bin rally-server
    if ! "$CARGO_TARGET_DIR/debug/rally-server" login status >/dev/null 2>&1; then
        "$CARGO_TARGET_DIR/debug/rally-server" login
    fi

# Rebuild the worker after editing its Containerfile
dev-image:
    podman build --tag "$RALLY_RUNTIME_IMAGE" --file runtime/Containerfile runtime

# Stop the development Postgres container
db-stop:
    podman stop "$RALLY_DEV_DB_CONTAINER"

# Tag HEAD as a release and push it, which publishes it once CI passes
[positional-arguments]
release tag:
    #!/usr/bin/env bash
    set -eu
    [[ $1 == v* ]] || { echo "Release tags begin with 'v', for example v0.1.0" >&2; exit 1; }
    git tag -a "$1" -m "Rally ${1#v}"
    git push origin "refs/tags/$1"

# Start the development Postgres container
_db:
    #!/usr/bin/env bash
    set -eu
    if podman container exists "$RALLY_DEV_DB_CONTAINER"; then
        podman start "$RALLY_DEV_DB_CONTAINER"
    else
        podman run -d --name "$RALLY_DEV_DB_CONTAINER" -p "127.0.0.1:$RALLY_DEV_DB_PORT:5432" \
            -v "$RALLY_DEV_DB_CONTAINER:/var/lib/postgresql/data" \
            -e POSTGRES_DB=rally_dev -e POSTGRES_USER=rally -e POSTGRES_PASSWORD=rally \
            docker.io/library/postgres:17-alpine
    fi
