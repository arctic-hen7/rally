use super::*;
use std::path::Path;
use tokio::process::Command;

/// Whether workers run as host processes rather than containers. That isolates nothing, so only
/// development builds, which the test fixtures use, honour it.
pub fn local() -> bool {
    cfg!(debug_assertions) && requested_local()
}

fn requested_local() -> bool {
    config::get().engine.kind == config::EngineKind::Local
}

/// Refuses to start a release build that was asked to run workers without containers.
pub fn check() -> Result<()> {
    if requested_local() && !local() {
        bail!("engine.kind = \"local\" is only available in development builds");
    }
    Ok(())
}

pub fn engine() -> Command {
    let mut cmd = Command::new("podman");
    if let Some(socket) = &config::get().engine.socket {
        cmd.args(["--remote", "--url", socket]);
    }
    cmd
}

fn installation_label() -> String {
    format!(
        "io.framesurge.rally.installation={}",
        rally_teams::digest(&config::get().engine_data().to_string_lossy())
    )
}

pub async fn build(app: &App) -> Result<()> {
    if local() {
        let tools = app.root.join("tools");
        tokio::fs::create_dir_all(&tools).await?;
        let helper = tools.join("git-remote-rallygit");
        if !helper.exists() {
            tokio::fs::symlink(std::env::current_exe()?.with_file_name("rally"), helper).await?;
        }
        return Ok(());
    }
    // The database lock ensures previous workers from this installation are orphaned
    let mut owned = engine();
    owned.args([
        "ps",
        "--all",
        "--quiet",
        "--filter",
        &format!("label={}", installation_label()),
    ]);
    for id in output(owned).await?.lines() {
        let mut remove = engine();
        remove.args(["rm", "--force", "--ignore", id]);
        output(remove).await?;
    }
    let tools = app.root.join("tools");
    tokio::fs::create_dir_all(&tools).await?;
    let cli = std::env::current_exe()?.with_file_name("rally");
    tokio::fs::copy(cli, tools.join("rally.new")).await?;
    tokio::fs::rename(tools.join("rally.new"), tools.join("rally")).await?;
    prepare_image().await
}

pub fn runtime_image() -> String {
    config::get().runtime.image.clone()
}

pub async fn prepare_image() -> Result<()> {
    use config::RuntimeMode::*;
    let settings = config::get();
    let (image, mode) = (&settings.runtime.image, settings.runtime.mode);
    let mut cmd = engine();
    match mode {
        Existing | Pull => {
            let cached = engine().args(["image", "exists", image]).status().await?;
            match cached.code() {
                Some(0) => return Ok(()),
                Some(1) if mode == Existing => bail!("Runtime image {image} is missing locally"),
                Some(1) => {
                    cmd.args(["pull", image]);
                }
                _ => bail!("Could not inspect Rally runtime image {image}: {cached}"),
            }
        }
        Build => {
            let context = &settings.runtime.build;
            cmd.args(["build", "--tag", image, "--file"])
                .arg(context.join("Containerfile"))
                .arg(context);
        }
    }
    if !cmd.status().await?.success() {
        bail!("Failed to prepare Rally runtime image {image} ({mode:?})");
    }
    Ok(())
}

/// A directory a worker sees at `target`.
#[derive(Clone, Debug)]
pub struct Mount {
    pub source: Source,
    pub target: String,
    pub writable: bool,
}
#[derive(Clone, Debug)]
pub enum Source {
    /// A path in the data directory.
    Data(PathBuf),
    /// A directory within a configured folder, checked as the worker starts.
    Folder { root: PathBuf, path: PathBuf },
}
impl Mount {
    /// A read-only view of a path in the data directory.
    pub fn data(path: PathBuf, target: &str) -> Self {
        Self {
            source: Source::Data(path),
            target: target.into(),
            writable: false,
        }
    }
    /// The Podman bind specification, given where the engine sees data directory paths.
    fn volume(&self, data: impl Fn(&Path) -> Result<String>) -> Result<String> {
        let source = match &self.source {
            Source::Data(path) => data(path)?,
            // Folders have the same path in the server and the engine
            Source::Folder { .. } => self.resolve()?.to_string_lossy().into_owned(),
        };
        let mode = if self.writable { "rw" } else { "ro" };
        Ok(format!("{source}:{}:{mode}", self.target))
    }
    /// Where the source is, as the server sees it.
    fn resolve(&self) -> Result<PathBuf> {
        match &self.source {
            Source::Data(path) => Ok(path.clone()),
            Source::Folder { root, path } => super::folders::resolve(root, path),
        }
    }
}

/// The part a worker plays. Each role brings the operator's mounts and environment for it:
/// `[runtime]` for agent work and `[harness]` for the harness. A harness that runs inside the
/// agent's own worker plays both.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Role {
    /// Agent runs, routines and Git operations in their workspaces.
    Agent,
    /// The harness process, which holds the model credentials.
    Harness,
}

/// The operator's mounts and environment for a worker's roles, as configured when it starts.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Provision {
    /// Podman bind specifications, with sources as the engine sees them.
    pub mounts: Vec<String>,
    /// Later entries take precedence, so harness settings override agent ones.
    pub env: Vec<(String, String)>,
}
impl Provision {
    pub fn of(roles: &[Role]) -> Result<Self> {
        Self::resolve(&config::get(), roles)
    }
    /// Collects each role's settings from `settings`, reading its env file now.
    fn resolve(settings: &config::Config, roles: &[Role]) -> Result<Self> {
        let mut provision = Self::default();
        for role in roles {
            let (mounts, env, env_file) = match role {
                Role::Agent => {
                    let r = &settings.runtime;
                    (&r.mounts, &r.env, &r.env_file)
                }
                Role::Harness => {
                    let h = &settings.harness;
                    (&h.mounts, &h.env, &h.env_file)
                }
            };
            for mount in mounts {
                if !provision.mounts.contains(mount) {
                    provision.mounts.push(mount.clone());
                }
            }
            provision.env.extend(env.clone());
            if let Some(path) = env_file {
                for entry in dotenvy::from_path_iter(path)
                    .with_context(|| format!("Read environment file {}", path.display()))?
                {
                    provision.env.push(entry?);
                }
            }
        }
        Ok(provision)
    }
}

/// Where a worker process runs and what it can see.
#[derive(Clone, Default)]
pub struct Worker<'a> {
    /// Mounted read-write at `/workspace`, with the Rally CLI alongside.
    pub workspace: Option<&'a Path>,
    /// The harness's home, mounted at `/session`.
    pub home: Option<&'a Path>,
    pub mounts: Vec<Mount>,
    /// Environment for this process, overriding the operator's.
    pub env: &'a [(String, String)],
    pub name: Option<&'a str>,
    /// What the worker does, which decides the operator's mounts and environment it receives.
    pub roles: &'a [Role],
}

/// The path a worker sees for `path`, which the engine mounts at `mount`.
pub fn inside(path: &Path, mount: &str) -> PathBuf {
    if local() { path.into() } else { mount.into() }
}

pub fn command(app: &App, worker: &Worker, program: &str, args: &[&str]) -> Result<Command> {
    let provision = Provision::of(worker.roles)?;
    let env = provision.env.iter().chain(worker.env);
    if local() {
        let mut c = Command::new(program);
        c.args(args).envs(env.cloned());
        if let Some(workspace) = worker.workspace {
            c.current_dir(workspace);
            // Processes share the host's filesystem, so mounts into the workspace become links
            for mount in &worker.mounts {
                if let Some(relative) = mount.target.strip_prefix("/workspace/") {
                    let link = workspace.join(relative);
                    std::fs::create_dir_all(link.parent().context("Missing mount parent")?)?;
                    let _ = std::fs::remove_file(&link);
                    std::os::unix::fs::symlink(mount.resolve()?, link)?;
                }
            }
        }
        if let Some(home) = worker.home {
            c.env("CODEX_HOME", home);
        }
        return Ok(c);
    }
    let settings = config::get();
    let host_root = settings.engine_data();
    let host_path = |p: &Path| -> Result<String> {
        let rel = p.strip_prefix(&app.root)?;
        Ok(host_root.join(rel).to_string_lossy().into_owned())
    };
    let mut c = engine();
    c.args([
        "run",
        "--rm",
        "--interactive",
        "--cap-drop=all",
        "--security-opt=no-new-privileges",
        "--label",
        "io.framesurge.rally.managed=true",
        "--label",
        &installation_label(),
        "--network",
        &settings.engine.network,
    ]);
    if let Some(workspace) = worker.workspace {
        c.args([
            "--workdir",
            "/workspace",
            "--volume",
            &format!("{}:/workspace:rw", host_path(workspace)?),
            "--volume",
            &format!(
                "{}:/usr/local/bin/rally:ro",
                host_root.join("tools/rally").display()
            ),
            "--volume",
            &format!(
                "{}:/usr/local/bin/git-remote-rallygit:ro",
                host_root.join("tools/rally").display()
            ),
        ]);
    }
    if let Some(name) = worker.name {
        c.args(["--name", name]);
    }
    if let Some(home) = worker.home {
        c.args([
            "--volume",
            &format!("{}:/session:rw", host_path(home)?),
            "--env",
            "CODEX_HOME=/session",
            "--volume",
            &format!(
                "{}:/session/config.toml:ro",
                host_root.join("codex/runtime-config.toml").display()
            ),
        ]);
    }
    for mount in &provision.mounts {
        c.args(["--volume", mount]);
    }
    for mount in &worker.mounts {
        c.args(["--volume", &mount.volume(&host_path)?]);
    }
    pass_env(&mut c, env);
    c.arg(runtime_image()).arg(program).args(args);
    Ok(c)
}

/// Passes `env` to the container. Values travel through the Podman client's environment, which
/// keeps secrets off its command line. Variables the client reads for itself would reconfigure
/// it, so their values, which are paths and targets rather than secrets, go on the command line.
fn pass_env<'a>(c: &mut Command, env: impl IntoIterator<Item = &'a (String, String)>) {
    let client_reads = |key: &str| {
        matches!(
            key,
            "HOME" | "PATH" | "TMPDIR" | "CONTAINER_HOST" | "CONTAINER_CONNECTION"
        ) || key.starts_with("XDG_")
            || key.starts_with("CONTAINERS_")
    };
    for (key, value) in env {
        if client_reads(key) {
            c.arg("--env").arg(format!("{key}={value}"));
        } else {
            c.env(key, value).args(["--env", key]);
        }
    }
}

pub async fn output(mut cmd: Command) -> Result<String> {
    cmd.kill_on_drop(true);
    let out = tokio::time::timeout(std::time::Duration::from_secs(120), cmd.output()).await??;
    if !out.status.success() {
        bail!(
            "{}",
            String::from_utf8_lossy(&out.stderr)
                .chars()
                .take(1600)
                .collect::<String>()
                .trim()
        );
    }
    Ok(String::from_utf8_lossy(&out.stdout).trim_end().to_string())
}

pub async fn stop(name: &str) {
    if !local() {
        let _ = engine().args(["stop", "--time", "10", name]).output().await;
    }
}

/// Waits for a worker whose input has closed, stopping its container if it lingers.
pub async fn finish(mut child: tokio::process::Child, name: Option<&str>) {
    if let Some(name) = name {
        stop(name).await;
    }
    if tokio::time::timeout(std::time::Duration::from_secs(3), child.wait())
        .await
        .is_err()
    {
        let _ = child.kill().await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_engine_client_keeps_its_own_environment() {
        let env = [
            ("HOME", "/session"),
            ("XDG_CONFIG_HOME", "/session/.config"),
            ("CONTAINER_HOST", "unix:///agent.sock"),
            ("PROVIDER_TOKEN", "secret"),
        ]
        .map(|(k, v)| (k.to_owned(), v.to_owned()));
        let mut c = Command::new("podman");
        pass_env(&mut c, &env);
        let c = c.as_std();
        let args: Vec<_> = c.get_args().map(|a| a.to_str().unwrap()).collect();
        assert_eq!(
            args,
            [
                "--env",
                "HOME=/session",
                "--env",
                "XDG_CONFIG_HOME=/session/.config",
                "--env",
                "CONTAINER_HOST=unix:///agent.sock",
                "--env",
                "PROVIDER_TOKEN"
            ]
        );
        let set: Vec<_> = c
            .get_envs()
            .map(|(k, v)| (k.to_str().unwrap(), v.and_then(|v| v.to_str())))
            .collect();
        assert_eq!(set, [("PROVIDER_TOKEN", Some("secret"))]);
    }

    #[test]
    fn each_role_receives_its_own_settings() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(
            dir.path().join("provider.env"),
            "PROVIDER_TOKEN=secret\nSHARED=harness\n",
        )
        .unwrap();
        let settings = config::Config::parse(
            r#"
            [runtime]
            mounts = ["/srv/tools:/opt/tools:ro", "/srv/ca:/etc/ca:ro"]
            env = { SHARED = "agent", ONLY_AGENT = "1" }
            [harness]
            mounts = ["/srv/provider:/usr/local/bin/provider:ro", "/srv/ca:/etc/ca:ro"]
            env_file = "provider.env"
            "#,
            dir.path(),
        )
        .unwrap();
        let resolve = |roles| Provision::resolve(&settings, roles).unwrap();
        let pair = |k: &str, v: &str| (k.to_owned(), v.to_owned());
        let agent = resolve(&[Role::Agent]);
        assert_eq!(
            agent.mounts,
            ["/srv/tools:/opt/tools:ro", "/srv/ca:/etc/ca:ro"]
        );
        assert_eq!(
            agent.env,
            [pair("ONLY_AGENT", "1"), pair("SHARED", "agent")]
        );
        let harness = resolve(&[Role::Harness]);
        assert_eq!(
            harness.mounts,
            [
                "/srv/provider:/usr/local/bin/provider:ro",
                "/srv/ca:/etc/ca:ro"
            ]
        );
        assert_eq!(
            harness.env,
            [pair("PROVIDER_TOKEN", "secret"), pair("SHARED", "harness")]
        );
        // A harness inside the agent's worker gets both, with its own values last
        let both = resolve(&[Role::Agent, Role::Harness]);
        assert_eq!(
            both.mounts,
            [
                "/srv/tools:/opt/tools:ro",
                "/srv/ca:/etc/ca:ro",
                "/srv/provider:/usr/local/bin/provider:ro"
            ]
        );
        assert_eq!(both.env.last(), Some(&pair("SHARED", "harness")));
        assert_eq!(resolve(&[]), Provision::default());
        std::fs::remove_file(dir.path().join("provider.env")).unwrap();
        assert!(Provision::resolve(&settings, &[Role::Harness]).is_err());
        assert!(Provision::resolve(&settings, &[Role::Agent]).is_ok());
    }

    fn folder(root: &Path, path: &str, writable: bool) -> Mount {
        Mount {
            source: Source::Folder {
                root: root.into(),
                path: path.into(),
            },
            target: "/workspace/notes".into(),
            writable,
        }
    }

    #[test]
    fn folder_mounts_stay_inside_their_folder() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("notes");
        std::fs::create_dir_all(root.join("projects/rally")).unwrap();
        std::os::unix::fs::symlink(dir.path(), root.join("escape")).unwrap();
        let none = |_: &Path| -> Result<String> { unreachable!() };
        let shown = root.join("projects/rally").display().to_string();
        assert_eq!(
            folder(&root, "projects/rally", true).volume(none).unwrap(),
            format!("{shown}:/workspace/notes:rw")
        );
        assert!(
            folder(&root, "projects/rally", false)
                .volume(none)
                .unwrap()
                .ends_with(":ro")
        );
        for path in ["escape", "escape/notes", "../notes", "/etc", "absent"] {
            assert!(folder(&root, path, false).volume(none).is_err(), "{path}");
        }
    }

    /// Runs real containers when RALLY_TEST_PODMAN names an image with a shell, such as
    /// docker.io/library/alpine:latest, and Podman is available.
    #[test]
    fn podman_honours_the_write_mode() {
        let Ok(image) = std::env::var("RALLY_TEST_PODMAN") else {
            return;
        };
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("notes");
        std::fs::create_dir_all(&root).unwrap();
        let none = |_: &Path| -> Result<String> { unreachable!() };
        let write = |writable: bool| {
            std::process::Command::new("podman")
                .args([
                    "run",
                    "--rm",
                    "--cap-drop=all",
                    "--security-opt=no-new-privileges",
                ])
                .args([
                    "--volume",
                    &folder(&root, "", writable).volume(none).unwrap(),
                ])
                .args([
                    image.as_str(),
                    "sh",
                    "-c",
                    "echo written > /workspace/notes/probe",
                ])
                .status()
                .unwrap()
                .success()
        };
        assert!(!write(false) && !root.join("probe").exists());
        assert!(write(true));
        assert_eq!(
            std::fs::read_to_string(root.join("probe")).unwrap(),
            "written\n"
        );
    }
}
