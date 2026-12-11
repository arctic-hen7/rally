#!/bin/sh
# Prepares an installation directory: secrets in .env, settings in config/. Run it again to
# restore anything missing; it never replaces existing files.
set -eu
umask 077
if [ ! -f examples/rally.toml ] || [ ! -f examples/codex.toml ]; then
    echo "Run this script from the Rally directory containing examples/rally.toml." >&2
    exit 1
fi
root=$(pwd -P)
if [ ! -f .env ]; then
    socket=${RALLY_PODMAN_SOCKET:-${XDG_RUNTIME_DIR:-/run/user/$(id -u)}/podman/podman.sock}
    (set -C; cat >.env <<ENV
RALLY_DB_PASSWORD=$(openssl rand -hex 24)
RALLY_BOOTSTRAP_SECRET=$(openssl rand -hex 24)
RALLY_HOST_DATA=$root/.rally-data
RALLY_PODMAN_SOCKET=$socket
RALLY_NETWORK=rally_default
ENV
    )
    echo "Created .env. The first owner signs up using RALLY_BOOTSTRAP_SECRET from it."
fi
setting() {
    sed -n "s/^[[:space:]]*$1=//p" .env | tail -n 1
}
data=$(setting RALLY_HOST_DATA)
network=$(setting RALLY_NETWORK)
if [ -z "$data" ]; then
    echo "Set RALLY_HOST_DATA in .env to the absolute host data directory." >&2
    exit 1
fi
mkdir -p "$data" config
if [ ! -e config/codex.toml ]; then
    cp examples/codex.toml config/codex.toml
fi
if [ ! -e config/rally.toml ]; then
    (set -C; cat >config/rally.toml <<TOML
# Settings for this installation. examples/rally.toml documents every option. Rally applies
# most edits as you save; Settings shows when a change needs a restart.
url = "http://localhost:8787"

# Wired by compose.yml. Keep these unless you change it.
listen = "0.0.0.0:8787"
data = "/var/lib/rally"

[engine]
socket = "unix:///run/rally/podman.sock"
data = "$data"
network = "${network:-rally_default}"
worker_url = "http://server:8787"

[harness]
config = "codex.toml"
TOML
    )
    echo "Created config/rally.toml and config/codex.toml. Edit them to configure Rally and Codex."
fi
