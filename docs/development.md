# Develop and verify Rally

The Cargo workspace builds the `rally-cli` package at the repository root and the private `rally-server` package in `src/server/`. The web client is a Vite and React app in `web/`.

## Run from a checkout

Install stable Rust, Bun, just, Git, OpenSSL and rootless Podman with pasta on Linux. Rust builds need pkg-config and the OpenSSL and libcurl development packages. From the checkout, prepare the database, web dependencies, worker image and Codex login once.

```sh
just dev-setup
```

Start the backend and frontend in separate terminals.

```sh
just dev-backend
```

```sh
just dev-frontend
```

Open **http://127.0.0.1:5173** and use the code in `.rally-dev/bootstrap-secret` to create the first owner. Vite hot-reloads frontend edits. Restart `just dev-backend` when you want to rebuild Rust changes. Run CLI commands with `just dev-cli`, for example `just dev-cli whoami`. Rebuild the worker image with `just dev-image`.

PostgreSQL runs in the `rally-dev-db` Podman container on `127.0.0.1:5433` and persists in a volume of the same name. Stop it with `just db-stop`. The next `just dev-backend` starts it again. Override `RALLY_DEV_DB_CONTAINER` and `RALLY_DEV_DB_PORT` to run a separate database. The backend port defaults to `8788` and can be set with `RALLY_DEV_PORT` before `just dev-setup`. Setup writes the server's settings to `.rally-dev/rally.toml` and its Codex configuration to `.rally-dev/codex.toml`, and never replaces either, so edit the file directly to change the port afterwards. The development server reloads most edits as you save; see the [installation guide](installation.md) for the settings and for a custom provider.

## Exercise the packaged stack

The root `compose.yml` builds the server from source for testing the complete stack. The separate `examples/compose.yml` is the deployment template packaged with each release.

```sh
systemctl --user start podman.socket
sh scripts/setup-compose.sh
podman-compose -p rally build server
podman-compose -p rally run --rm --no-deps server login
podman-compose -p rally up -d --build
```

## Build and run the test suite

Install stable Rust, Bun, Git, OpenSSL, Python 3, a PostgreSQL client and a PostgreSQL instance where the test user may create databases. Linux builds use pkg-config, libssl and libcurl development packages.

```sh
cargo fmt --all --check
cargo test --locked
cargo build --locked --bins
(cd web && bun install --frozen-lockfile && bun x tsc --noEmit && bun run build && bun x playwright install chromium)
sh scripts/fetch-embeddings.sh "$PWD/.rally-test/embeddings"
export RALLY_EMBEDDING_DIR="$PWD/.rally-test/embeddings"
export RALLY_TEST_ADMIN_URL=postgres://postgres@localhost/postgres
RALLY_TEST_BROWSER=1 python3 tests/integration.py
```

Supply the appropriate credentials for your test database. The browser runner uses the same environment and cache as the Playwright install command. The server and CLI fixtures use a temporary home. With system Chromium, set `CHROMIUM_PATH` to the executable. Browser screenshots and failed traces are under `web/test-results/`. The integration suite creates a randomly named database and temporary workspace, runs the real binaries, then drops that database. It exercises signed OIDC, local membership, harness messages and recovery, Git divergence, two contributor identities on a disposable HTTPS forge, delegated push and takeover, silent routine dispatch, skill sync and reconnection, external hooks, search and cron/webhook routines. A deterministic protocol peer lets CI test dispatch and steering without provider credentials.

The production build outputs `web/dist`, which the Rust server serves directly. The server reads its settings from `rally.toml` and `DATABASE_URL`, `RALLY_BOOTSTRAP_SECRET` and optionally `RALLY_WEB_DIR` from its environment. `engine.kind = "local"` executes commands directly as the server's OS user, without isolating runs from each other. Only debug builds accept it, for the offline test fixtures; a release build refuses to start with it. The deployment uses rootless Podman.

## Exercise real worker containers

Run `RALLY_TEST_PODMAN=docker.io/library/alpine:latest cargo test -p rally-server podman` to check that Podman refuses writes to read-only folder mounts and accepts them in writable ones. Run `python3 tests/compose_setup.py` on a host with podman-compose and PyYAML to check fresh setup, the generated settings and their mounts, and repeat setup in a temporary checkout.

Use a disposable installation with a separate Compose project, socket owner or dedicated Podman user, data directory, credentials, network, published port and runtime image tag. Run the commands below from the repository root. Copy `tests/provider.toml` into a disposable config directory as `codex.toml`, beside a `rally.toml` written like the one `scripts/setup-compose.sh` creates, with `harness.auth = "provider"`. Supply the Compose variables, including `RALLY_HOST_CONFIG` naming that directory, as `test.env` and keep both out of version control. The provider override mounts an offline Responses API fixture into a separate container on the test network. It requires no model account.

```sh
podman-compose --env-file test.env -p rally_test -f compose.yml -f tests/compose-provider.yml up -d --build
export RALLY_URL=http://127.0.0.1:18879
export RALLY_TEST_WORKSPACES=/absolute/path/to/test-data/missions
export RALLY_TEST_EMAIL=operator@example.test
export RALLY_TEST_PASSWORD=your-disposable-password
python3 tests/hosted_smoke.py
```

Set `RALLY_LISTEN=127.0.0.1:18879` in the disposable config for the example port. Bootstrap the fixture's organisation owner first. The hosted smoke test dispatches two turns to a real Codex harness, runs a shell command inside its container and checks the resulting file on the host. Set `RALLY_TEST_GIT_ORIGIN` for the smoke test if you have started the disposable HTTPS forge from `tests/git_forge.py` on the test network and configured its CA on the server. The offline provider will also ask Codex to fetch and push the fixture repository. For the routine round trip, set `RALLY_TOKEN` to a token from this test organisation and run `python3 tests/compose_smoke.py`. The routine verifies the engine socket is absent in its container and uses the mounted CLI to post to the test mission. Shut down the specific Compose project with the same env file and file list.

## Test against real Codex

The suites above use scripted or offline model peers, so they can't catch a worker image that drops a binary Codex needs, a change in the Codex protocol, or instructions a real model misreads. Before changing the runtime image, the harness integration or the built-in skills, run the live suite on a machine with Podman and a Codex login:

```sh
cargo build --locked --bins
RALLY_TEST_ADMIN_URL=postgresql://rally:rally@127.0.0.1:5433/postgres python3 tests/live.py
```

It builds the worker image as `localhost/rally-runtime:live`, starts a server with a temporary database, and runs a few short, low-effort turns through Podman. The turns cover the model catalogue, developer instructions and their revision mid-conversation, native skill discovery, shell tools in each run's worker, a search across threads with the Rally CLI and continuity in the shared harness. They use the development server's login at `.rally-dev/codex/auth.json` (created by `just dev-setup`, see **Run from a checkout**) unless `RALLY_LIVE_AUTH` names another credential file. They also use the catalogue's default model unless `RALLY_LIVE_MODEL` is set. The suite isn't part of CI because it spends model usage and needs a real account.

## CI and releases

GitHub Actions runs the **Build, test and publish** workflow on every push and pull request. `scripts/build-plan.py` chooses a channel from the Git ref:

| Ref | Channel | Publishes |
| --- | --- | --- |
| `main` | Edge | Linux AMD64 server and worker images tagged `v0.0.0-edge.<commits>.g<hash>` and `edge` |
| `v*` tag | Release | AMD64 and ARM64 images, standalone CLI binaries, release archives, the deployment bundle and the `rally-cli` crate |
| Any other ref | None | Nothing |

Every ref runs the Rust and frontend builds and the PostgreSQL/Chromium integration suite. For a published channel, the plan writes the version into the Cargo manifest and lockfile, which every later job uses. Ordinary source builds use `0.0.0-dev`. Each platform compiles once. On Linux, the native binaries and web build replace the `bin` and `web` stages of the `Containerfile` through named build contexts, so the images run the same build as the release archive. Images are pushed by digest while the tests run and only receive tags once the tests and every build pass.

The worker image is published once per `runtime/` build context and architecture as `rally-runtime:tree-<hash>-<arch>`, and each server image names its worker that way. A commit that leaves `runtime/` unchanged reuses the published worker, so images derived from it keep their layer cache. The worker also receives the server's version and channel tags.

Superseded runs on other branches and pull requests are cancelled. On `main`, a running build finishes and the newest waiting commit builds next, so edge keeps up with rapid commits. Edge builds are never published to crates.io or GitHub Releases. To run them, see [Follow unreleased builds](installation.md#follow-unreleased-builds).

After tagging an edge build, `scripts/prune-images.py` deletes the server and worker image versions that no kept tag needs. It keeps every release and channel tag, the newest ten edge builds, the worker build contexts those use, and anything pushed within the last day, which covers builds still in progress. `tests/prune_images.py` covers these rules. If GHCR refuses a deletion, give this repository the Admin role under the package's **Manage Actions access** settings. To list what pruning would delete, run `python3 scripts/prune-images.py --dry-run` with `IMAGE=ghcr.io/arctic-hen7/rally` and a `GITHUB_TOKEN` that can read the packages.

A release produces a standalone `rally-cli-<tag>-<platform>` binary and SHA-256 checksum for each of Linux x86-64, Linux ARM64, Intel Mac and Apple Silicon. Each platform also has a release archive. Linux archives include the server, CLI, web app, worker context and docs. Stable releases also move the `latest` image tags. After the images and crates.io package are published, the workflow attaches the standalone binaries, archives, deployment bundle (`rally-compose.tar.gz`) and checksums to the GitHub release.

### Cut a release

Tag the commit you want to release and push the tag. The workflow tests the tagged commit before publishing anything. For example, to release `HEAD` as the fourth candidate:

```sh
just release v0.1.0-rc.4
```

The pushed tag supplies the release version, including the exact spelling of any prerelease suffix. Use a `v` followed by a SemVer version compatible with container tags, such as `v0.1.0` or `v0.1.0-rc.4`. The release requires no version-bump commit.

Actions uses the repository secret `CARGO_REGISTRY_TOKEN` to publish updates to `rally-cli` and the built-in repository token for GHCR. Prerelease bundles are on the versioned GitHub release page. If a job fails after publication, rerun the failed jobs on the same workflow run.

The deployment bundle pins the server image in `examples/compose.yml` to the exact tag. To use the template directly, put it in your installation directory alongside the setup script and example config in their bundled locations, and set `RALLY_VERSION` in `.env`.

To test Linux packaging on a workstation, run:

```sh
cargo build --locked --release --bins
(cd web && bun run build)
sh scripts/package-release.sh v0.0.0-dev linux-x86_64
(cd artifacts && sha256sum -c *.sha256)
```
