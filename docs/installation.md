# Install a self-hosted server

## Rootless Podman Compose

Use a dedicated Linux user on AMD64 or ARM64 with rootless Podman, podman-compose, OpenSSL, and a systemd user session. Download `rally-compose.tar.gz` from the release you want. Its `compose.yml` selects the server version, and the server image selects the matching worker. [Rally releases](https://github.com/arctic-hen7/rally/releases)

```sh
tar -xzf rally-compose.tar.gz
cd rally
systemctl --user enable --now podman.socket
sh scripts/setup-compose.sh
podman-compose -p rally run --rm --no-deps server login
podman-compose -p rally up -d
```

Sign in with the Codex account shared by your hosted workers. For a custom provider, configure provider authentication below and skip the login command. First startup needs access to GHCR and the PostgreSQL image on Docker Hub. Podman reuses downloaded release images on subsequent starts.

The setup script writes a private `.env` holding the generated database password and bootstrap secret, along with the host paths and network Compose needs. It also creates `config/rally.toml` for Rally's settings and `config/codex.toml` for Codex. Edit them before login. Open `http://localhost:8787`, create the organisation owner using the bootstrap secret, then invite other local users through Settings. The server runs one instance against its database. Check readiness with `curl --fail http://localhost:8787/health`.

For access from other devices, point your HTTPS reverse proxy at the loopback listener. Set `url` in `config/rally.toml` to the public HTTPS origin. Forward the event stream at `/events` with response buffering disabled. HTTPS enables secure cookies, PWA installation and push. The development loopback origin also works for local testing.

## Configuration

`rally-server` reads its settings from a TOML file, `/etc/rally/rally.toml` unless you pass `--config PATH` or set `RALLY_CONFIG`. [examples/rally.toml](../examples/rally.toml) documents every setting and its default. Relative paths are relative to the file. Compose mounts the installation's `config` directory there.

Rally rereads the file every few seconds. Folders, the mounts and environment of agent work and the harness, the worker limit, harness recycling, OIDC and push settings apply to new runs and requests as soon as you save. Settings that shape the running server, such as `url`, `listen`, `data`, `[engine]`, the worker image and the harness's adapter, programs, configuration and login, keep their running values until the next restart. While one differs, administrators see a yellow badge beside **Settings** naming it. An invalid file leaves the previous settings in effect and shows its error in the same place. Restart with `podman-compose -p rally restart server`. Mount the directory rather than a single file: editors and `git pull` replace files by renaming them, which a single-file bind mount never sees. Codex reads `codex.toml` only at startup, so restart after editing it.

Secrets stay out of the file. The server reads these from its environment, which Compose fills from `.env`:

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | An existing PostgreSQL database. With an external database run `podman-compose -p rally up -d --no-deps server`. The database role needs permission to create and update tables in this database. The Compose file still requires its DB password variable for interpolation. |
| `RALLY_BOOTSTRAP_SECRET` | Code for creating the organisation owner. |
| `RALLY_OIDC_CLIENT_SECRET` | Secret of a confidential OIDC client. |
| `RALLY_VAPID_PRIVATE` | Private VAPID key for push notifications. |

`RALLY_OIDC_CLIENT_ID`, `RALLY_VAPID_PUBLIC` and `RALLY_VAPID_CONTACT` may also come from the environment, for operators who keep them beside the matching secrets. They take priority over `oidc.client_id`, `push.vapid_public` and `push.contact`, and apply only when the server starts.

Worker and provider secrets belong in dotenv files named by `runtime.env_file` and `harness.env_file`. Compose also reads these from `.env`:

| Variable | Purpose |
| --- | --- |
| `RALLY_HOST_DATA` | Absolute host data directory, mounted at `/var/lib/rally`. Setup copies it to `engine.data`, which must name the same directory as the Podman service sees it. |
| `RALLY_PODMAN_SOCKET` | Dedicated rootless socket mounted into the server. Access to it gives the server control of this user's containers and file mounts. Work containers receive only the configured mounts. |
| `RALLY_NETWORK` | Network shared by the server and workers, matching `engine.network`. Give each installation its own network, data path, database and Compose project name. Installations on the same host can reuse the published images. |
| `RALLY_LISTEN` | Host interface and port to publish, default `127.0.0.1:8787`. |

The release server image names its matching worker, so `runtime.image` and `runtime.mode` need no setting. To add system tools, see [Customise the worker](agents.md). Agent work and the harness each take bind mounts and environment, with `mounts`, `env` and `env_file` under `[runtime]` and `[harness]`. [Configure the shared environment](agents.md#configure-the-shared-environment) explains which containers receive each. Mount sources are paths as the Podman service sees them. `harness.adapter` selects the hosted harness (`codex` or `acp`) and `runtime.workers` the maximum simultaneous agent runs.

Host directories people can attach to their missions are configured as `[[folders]]`. [Host folders](folders.md)

The release server image includes the web app and the pinned embedding model. Workers need access to Rally and your configured model provider. The server needs network access to Git remotes. For a same-network forge, an organisation routing rule can explicitly select an HTTP destination. Users configure their forge accounts in Settings under **Git connections**. For a private CA, put its PEM bundle in the config directory and set `git.ca_file`, for example `ca_file = "forge-ca.pem"`. [Hosted Git configuration](git-connections.md#using-an-internal-http-forge)

## Codex configuration and login

`harness.config` names the Codex TOML every run uses, `config/codex.toml` in a Compose installation. Choose one provider identity for the installation with `harness.auth`.

| Method | Startup behaviour |
| --- | --- |
| Rally login | The default, `auth = "managed"`. Run the login command shown above. Rally runs Codex device login in a disposable worker container and saves the resulting file privately to `codex/auth.json` in the data directory. An interactive startup offers this login automatically when the file is missing. Unattended startup reports the missing login and exits. |
| Existing Codex login | Keep `auth = "managed"` and set `harness.credentials` to a path **visible to the server**. Rally reads and refreshes that file. In Compose, a file under `$RALLY_HOST_DATA/provider/auth.json` is visible at `/var/lib/rally/provider/auth.json`. The parent directory must be writable for atomic replacement. |
| Custom provider | Set `auth = "provider"`, select the provider in `codex.toml` and supply what it needs through `harness.env`, `harness.mounts` and `harness.env_file`, a dotenv file visible to the server. [Custom providers](agents.md#configure-the-shared-environment) |

For binary deployments, run `rally-server --config /path/to/rally.toml login` with the server's configuration. Explicit login always writes the Rally default. Use `login status` to check the selected source. Rally supplies each new Codex process with its configuration and the selected identity. Native ChatGPT sessions receive access tokens over the harness protocol. Rally coordinates refreshes centrally. A session's native history stays in its own writable directory under the data directory's `sessions`.

If the provider requires interactive reauthentication, Settings shows the error under **Models**. Connect to the host and repeat the login command for the Rally-managed identity, or renew the file named by `harness.credentials`. Keep login files and provider dotenv files outside the worker image.

## OIDC and push

Register `https://YOUR-RALLY/auth/oidc/callback` as an exact redirect URI at your identity provider. Set `issuer` and `client_id` under `[oidc]`, or the client ID as `RALLY_OIDC_CLIENT_ID`, and, for a confidential client, `RALLY_OIDC_CLIENT_SECRET` in the environment. A successful trusted-issuer login provisions a member keyed by issuer and subject, and records the email address when the provider marks it verified. Bootstrap the first owner using the setup screen. Add the new OIDC member to missions or groups, or grant access to all missions by choosing Admin for that account in Settings. The browser and CLI use the same provider registration.

Generate a P-256 VAPID pair with `bunx web-push generate-vapid-keys`. Set the public value as `push.vapid_public` and the private value as `RALLY_VAPID_PRIVATE`, and set `push.contact` to a reachable mailto address. Each device registers from Settings. Browsers use their own push service, so the server needs outbound HTTPS to that service.

## Binary deployment and data

On Linux, unpack the release, put both binaries alongside each other on PATH, and write a `rally.toml` with the public `url`, an absolute `data` directory, `engine.socket` (for example `unix:///run/user/1000/podman/podman.sock`), `engine.network`, and `engine.worker_url` reachable from worker containers. Set `runtime.build` to the unpacked `runtime`. Run `rally-server --config /path/to/rally.toml` with an existing `DATABASE_URL` and `RALLY_BOOTSTRAP_SECRET`, and `RALLY_WEB_DIR` set to the unpacked `web/dist`. Install Git and the Podman client on the server. Use `scripts/fetch-embeddings.sh /path/to/model` and set `RALLY_EMBEDDING_DIR` to that directory to enable local semantic search. Without that variable the server serves PostgreSQL lexical search.

For a consistent backup, gracefully stop the server, take a PostgreSQL dump including its schema, and copy the entire host data directory. Include `keys/secrets.key` from the data directory. The encrypted secrets in PostgreSQL require this key. Protect the backup, including the shared Codex login, and save the `config` directory and worker build context separately. The data directory includes unpushed work and the native session state required to resume work. Restore the database and matching directory together, correct the absolute mount paths, then start Rally. Back up Git remotes separately.

## Upgrade a Compose installation

Back up the database and data directory as described above. Extract the new release bundle to a temporary directory. Compare the new `compose.yml` with your installed copy, then replace the installed file, carrying across any custom mounts. Keep your installation directory, `.env`, `config` directory, data and Compose project name. From the installation directory run:

```sh
podman-compose -p rally pull server
podman-compose -p rally up -d --no-deps server
```

Startup applies the bundled schema and obtains the worker image selected by the new server. A graceful shutdown records interrupted mission runs for the next startup.

### Follow unreleased builds

Every commit to `main` that passes CI publishes AMD64 server and worker images tagged `edge` and with an exact build version, such as `v0.0.0-edge.812.g5e7f87d`. The newest ten builds stay available. Edge builds have no release bundle and carry no guarantees beyond CI. To follow them, set `RALLY_VERSION=edge` in `.env` and take `compose.yml` from `examples/` on `main`.

Each edge server applies its schema on startup, so back up as described above before every upgrade, then upgrade with the same commands. `podman-compose -p rally exec server rally-server --version` reports the running build. To return to an earlier build, restore the backup taken before the upgrade and set `RALLY_VERSION` to that build's version tag.

### Upgrading repositories to personal connections

Existing mission repositories appear as **Needs transfer** until a member chooses **Take over** with their own Git connection. The hosted checkout is preserved. For a legacy SSH URL, attach its HTTPS URL under a fresh checkout name and reconcile any local edits before retiring the old attachment. Remove any previously configured forge credentials from shared worker mounts or environment variables once you have moved those repositories to personal connections.
