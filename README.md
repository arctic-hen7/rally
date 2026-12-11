# Rally

Rally is a self-hosted workspace for humans and agents. A mission groups a discrete task, its Git branches, and the conversations that explain the work. Start a new task, search for an earlier decision, and bring the original discussion into a fresh agent session.

The Rust server stores mission state in PostgreSQL. The React PWA, Rust CLI, external session hooks, hosted agents, and scheduled or webhook-driven routines all use the same API.

## Get started

The easiest way to get started is to deploy Rally on Zenith: fully managed, with no setup.

[![Deploy with Zenith](https://cdn.zenith.hosting/buttons/deploy-with-zenith.svg)](https://zenith.hosting/host/rally)

## Start a server

Use a Linux AMD64 or ARM64 host with rootless Podman, podman-compose, OpenSSL and a systemd user session. Download `rally-compose.tar.gz` from your chosen release on [GitHub Releases](https://github.com/arctic-hen7/rally/releases).

```sh
tar -xzf rally-compose.tar.gz
cd rally
systemctl --user enable --now podman.socket
sh scripts/setup-compose.sh
podman-compose -p rally run --rm --no-deps server login
podman-compose -p rally up -d
```

Follow the Codex device-login prompt. Open **http://localhost:8787** and use `RALLY_BOOTSTRAP_SECRET` from the generated `.env` to create your owner account. The bundle selects matching server and worker images. Setup creates Rally's settings in `config/rally.toml` and your editable Codex configuration in `config/codex.toml`.

The deployment template lives in [examples/compose.yml](examples/compose.yml). For a custom model provider, HTTPS access, updates, or unreleased edge builds from `main`, see the [installation guide](docs/installation.md). Contributors can build and test unreleased changes with the [source checkout](docs/development.md).

## Use the CLI

Download the standalone `rally-cli-<tag>-<platform>` binary and its `.sha256` file from the same GitHub release. Builds are available for Linux and macOS on x86-64 and ARM64. Verify the download and install it as `rally` on your PATH using the [CLI installation instructions](docs/cli.md#install-the-cli).

```sh
rally login --url http://localhost:8787 --email you@example.org
rally config set --key directory --value "$HOME/rally"
eval "$(rally shell-init bash)"
rally open '#dev-1'
rally search 'why did we choose this approach?'
```

- [Personal Git connections and repository handover](docs/git-connections.md)
- [Installation, credentials, backups, and upgrades](docs/installation.md)
- [Missions, Git recovery, access, and notifications](docs/missions.md)
- [CLI, local workspaces, external sessions, and exports](docs/cli.md)
- [Agents, skills, containers, and routines](docs/agents.md)
- [Development and integration tests](docs/development.md)

## Development

To develop Rally, make sure you have [`just`] installed, then run:

```sh
just dev-setup

# To run backend (manually reload):
just dev-backend

# To run frontend (auto hot reloads):
just dev-frontend
```

Note that `just dev-setup` will build the Rally runtime image (heavy) and will request a Codex login to power the underlying agent harness. This is used within the Rally runtime to run agents as called through Rally while you develop, not for anything else.

Running the backend will start a Postgres container, you can stop this (without losing data) with `just db-stop`.

## License

Rally is dual-licensed under the [MIT licence](LICENSE-MIT) or [Apache Licence 2.0](LICENSE-APACHE), at your option.
