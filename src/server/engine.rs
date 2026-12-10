use super::*;
use std::path::Path;
use tokio::process::Command;

/// Whether workers run as host processes rather than containers. That isolates nothing, so only
/// development builds, which the test fixtures use, honour it.
pub fn local() -> bool {
    cfg!(debug_assertions) && requested_local()
}

fn requested_local() -> bool {
    var("RALLY_ENGINE", "podman") == "local"
}

/// Refuses to start a release build that was asked to run workers without containers.
pub fn check() -> Result<()> {
    if requested_local() && !local() {
        bail!("RALLY_ENGINE=local is only available in development builds");
    }
    Ok(())
}

pub fn engine() -> Command {
    let mut cmd = Command::new(var("RALLY_PODMAN", "podman"));
    if let Ok(socket) = std::env::var("RALLY_PODMAN_URL") {
        cmd.args(["--remote", "--url", &socket]);
    }
    cmd
}

fn installation_label() -> Result<String> {
    let host_data = std::env::var("RALLY_HOST_DATA")?;
    Ok(format!(
        "io.framesurge.rally.installation={}",
        rally_teams::digest(&host_data)
    ))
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
        &format!("label={}", installation_label()?),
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
    var("RALLY_RUNTIME_IMAGE", "localhost/rally-runtime:local")
}

pub async fn prepare_image() -> Result<()> {
    let image = runtime_image();
    let mode = var("RALLY_RUNTIME_MODE", "build");
    let mut cmd = engine();
    match mode.as_str() {
        "existing" | "pull" => {
            let cached = engine().args(["image", "exists", &image]).status().await?;
            match cached.code() {
                Some(0) => return Ok(()),
                Some(1) if mode == "existing" => bail!("Runtime image {image} is missing locally"),
                Some(1) => {
                    cmd.args(["pull", &image]);
                }
                _ => bail!("Could not inspect Rally runtime image {image}: {cached}"),
            }
        }
        "build" => {
            let context = var("RALLY_BUILD_DIR", "runtime");
            cmd.args([
                "build",
                "--tag",
                &image,
                "--file",
                &format!("{context}/Containerfile"),
                &context,
            ]);
        }
        _ => bail!("RALLY_RUNTIME_MODE must be build, pull or existing"),
    }
    if !cmd.status().await?.success() {
        bail!("Failed to {mode} Rally runtime image {image}");
    }
    Ok(())
}

/// Where a worker process runs and what it can see.
#[derive(Clone, Default)]
pub struct Worker<'a> {
    /// Mounted read-write at `/workspace`, with the Rally CLI and operator mounts alongside.
    pub workspace: Option<&'a Path>,
    /// The harness's home, mounted at `/session`.
    pub home: Option<&'a Path>,
    /// Extra read-only mounts as host paths and the paths the process sees them at.
    pub mounts: Vec<(PathBuf, &'static str)>,
    pub env: &'a [(String, String)],
    pub name: Option<&'a str>,
}

/// The path a worker sees for `path`, which the engine mounts at `mount`.
pub fn inside(path: &Path, mount: &str) -> PathBuf {
    if local() { path.into() } else { mount.into() }
}

pub fn command(app: &App, worker: &Worker, program: &str, args: &[&str]) -> Result<Command> {
    if local() {
        let mut c = Command::new(program);
        c.args(args).envs(worker.env.iter().cloned());
        if let Some(workspace) = worker.workspace {
            c.current_dir(workspace);
            // Processes share the host's filesystem, so mounts into the workspace become links
            for (source, mount) in &worker.mounts {
                if let Some(relative) = mount.strip_prefix("/workspace/") {
                    let link = workspace.join(relative);
                    std::fs::create_dir_all(link.parent().context("Missing mount parent")?)?;
                    let _ = std::fs::remove_file(&link);
                    std::os::unix::fs::symlink(source, link)?;
                }
            }
        }
        if let Some(home) = worker.home {
            c.env("CODEX_HOME", home);
        }
        return Ok(c);
    }
    let host_root = PathBuf::from(std::env::var("RALLY_HOST_DATA")?);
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
        &installation_label()?,
        "--network",
        &var("RALLY_NETWORK", "rally_default"),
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
        let mounts: Vec<String> = serde_json::from_str(&var("RALLY_RUNTIME_MOUNTS", "[]"))?;
        for mount in mounts {
            c.args(["--volume", &mount]);
        }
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
    for (source, mount) in &worker.mounts {
        c.args(["--volume", &format!("{}:{mount}:ro", host_path(source)?)]);
    }
    for (key, value) in worker.env {
        c.env(key, value).args(["--env", key]);
    }
    c.arg(runtime_image()).arg(program).args(args);
    Ok(c)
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
