//! The operator's configuration file. Everything except secrets lives here; secrets stay in the
//! environment. Rally rereads the file while it runs: settings it consults as it works apply
//! at once, and the rest keep their running values until a restart, which Settings reports.

use super::*;
use serde::Deserialize;
use std::{
    collections::BTreeMap,
    path::Path,
    sync::{Mutex as StdMutex, OnceLock, RwLock},
    time::Duration,
};

#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(deny_unknown_fields, default)]
pub struct Config {
    /// Public browser and CLI origin.
    pub url: String,
    /// Address the server binds.
    pub listen: String,
    /// The server's data directory.
    pub data: PathBuf,
    pub engine: Engine,
    pub runtime: Runtime,
    pub harness: Harness,
    pub git: Git,
    pub oidc: Option<Oidc>,
    pub push: Push,
    pub folders: Vec<Folder>,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum EngineKind {
    #[default]
    Podman,
    /// Runs workers as host processes, which isolates nothing. Only development builds accept it.
    Local,
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(deny_unknown_fields, default)]
pub struct Engine {
    pub kind: EngineKind,
    /// Podman service URL. Without one, Rally runs the local `podman` CLI.
    pub socket: Option<String>,
    /// The data directory as the engine resolves bind mounts. Defaults to `data`.
    pub data: Option<PathBuf>,
    pub network: String,
    /// How workers reach the server. Defaults to `url`.
    pub worker_url: Option<String>,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum RuntimeMode {
    #[default]
    Build,
    Pull,
    Existing,
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(deny_unknown_fields, default)]
pub struct Runtime {
    /// Worker image. Published server images name their matching worker.
    pub image: String,
    pub mode: RuntimeMode,
    /// Build context for `build` mode.
    pub build: PathBuf,
    /// Maximum simultaneous agent runs.
    pub workers: usize,
    /// Podman bind specifications for agent work, with sources as the engine sees them.
    pub mounts: Vec<String>,
    pub env: BTreeMap<String, String>,
    /// Agent work's environment holding secrets, in dotenv format.
    pub env_file: Option<PathBuf>,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Adapter {
    #[default]
    Codex,
    Acp,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Auth {
    /// Rally holds a Codex login and lends its tokens to runs.
    #[default]
    Managed,
    /// The configured model provider authenticates on its own.
    Provider,
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(deny_unknown_fields, default)]
pub struct Harness {
    /// Codex TOML configuration shared by every run.
    pub config: PathBuf,
    pub adapter: Adapter,
    pub auth: Auth,
    /// A managed login's credential file. Defaults to the one `rally-server login` saves.
    pub credentials: Option<PathBuf>,
    /// Podman bind specifications for the harness, with sources as the engine sees them.
    pub mounts: Vec<String>,
    pub env: BTreeMap<String, String>,
    /// The harness's environment holding secrets, such as the provider's, in dotenv format.
    pub env_file: Option<PathBuf>,
    pub program: String,
    pub acp_program: String,
    /// Runs and prompts the shared process serves before it restarts.
    pub recycle: usize,
    /// Seconds a worn harness waits for in-flight runs before restarting anyway.
    pub drain: u64,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(deny_unknown_fields, default)]
pub struct Git {
    /// PEM bundle trusted for hosted Git, beyond the system roots.
    pub ca_file: Option<PathBuf>,
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Oidc {
    pub issuer: String,
    /// Also settable as RALLY_OIDC_CLIENT_ID, which takes priority.
    #[serde(default)]
    pub client_id: String,
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(deny_unknown_fields, default)]
pub struct Push {
    /// Also settable as RALLY_VAPID_PUBLIC, which takes priority.
    pub vapid_public: Option<String>,
    /// Also settable as RALLY_VAPID_CONTACT, which takes priority.
    pub contact: String,
    /// Push services devices may subscribe through.
    pub hosts: Vec<String>,
}

/// A host directory people can attach to their missions.
#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Folder {
    pub name: String,
    /// Absolute path, the same for the server and the engine.
    pub path: PathBuf,
    /// Email of the account that owns and shares the folder.
    pub owner: String,
    /// Whether attachments may mount the folder writable.
    #[serde(default)]
    pub writable: bool,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            url: "http://localhost:8787".into(),
            listen: "127.0.0.1:8787".into(),
            data: "data".into(),
            engine: Default::default(),
            runtime: Default::default(),
            harness: Default::default(),
            git: Default::default(),
            oidc: None,
            push: Default::default(),
            folders: vec![],
        }
    }
}
impl Default for Engine {
    fn default() -> Self {
        Self {
            kind: EngineKind::Podman,
            socket: None,
            data: None,
            network: "rally_default".into(),
            worker_url: None,
        }
    }
}
impl Default for Runtime {
    fn default() -> Self {
        // Published server images name their matching worker in their environment
        let image = std::env::var("RALLY_RUNTIME_IMAGE");
        Self {
            image: image
                .clone()
                .unwrap_or_else(|_| "localhost/rally-runtime:local".into()),
            mode: match std::env::var("RALLY_RUNTIME_MODE").as_deref() {
                Ok("pull") => RuntimeMode::Pull,
                Ok("existing") => RuntimeMode::Existing,
                _ => RuntimeMode::Build,
            },
            build: "/opt/rally/runtime".into(),
            workers: 4,
            mounts: vec![],
            env: BTreeMap::new(),
            env_file: None,
        }
    }
}
impl Default for Harness {
    fn default() -> Self {
        Self {
            config: "codex.toml".into(),
            adapter: Adapter::Codex,
            auth: Auth::Managed,
            credentials: None,
            mounts: vec![],
            env: BTreeMap::new(),
            env_file: None,
            program: "codex".into(),
            acp_program: "codex-acp".into(),
            recycle: 100,
            drain: 120,
        }
    }
}
impl Default for Push {
    fn default() -> Self {
        Self {
            vapid_public: None,
            contact: "mailto:admin@localhost".into(),
            hosts: [
                "fcm.googleapis.com",
                "updates.push.services.mozilla.com",
                "web.push.apple.com",
            ]
            .map(String::from)
            .into(),
        }
    }
}

impl Config {
    /// Parses `text`, resolving relative server paths against `dir`.
    pub fn parse(text: &str, dir: &Path) -> Result<Self> {
        let mut c: Config = toml::from_str(text)?;
        let resolve = |p: &mut PathBuf| {
            if p.is_relative() {
                *p = dir.join(&*p);
            }
            // Components drop interior `.` segments, so `data = "."` names the directory itself
            *p = p.components().collect();
        };
        resolve(&mut c.data);
        resolve(&mut c.runtime.build);
        resolve(&mut c.harness.config);
        for p in [
            &mut c.runtime.env_file,
            &mut c.harness.credentials,
            &mut c.harness.env_file,
            &mut c.git.ca_file,
        ]
        .into_iter()
        .flatten()
        {
            resolve(p);
        }
        c.url = c.url.trim_end_matches('/').into();
        if c.engine.data.as_ref().is_some_and(|p| p.is_relative()) {
            bail!("engine.data must be an absolute path as the engine sees it");
        }
        if c.runtime.workers == 0 || c.harness.recycle == 0 {
            bail!("runtime.workers and harness.recycle must be positive");
        }
        let mut names = std::collections::HashSet::new();
        for f in &c.folders {
            rally_teams::slug(&f.name).with_context(|| format!("Folder name {}", f.name))?;
            if !names.insert(&f.name) {
                bail!("Folder {} is configured twice", f.name);
            }
            if !f.path.is_absolute() {
                bail!("Folder {} needs an absolute path", f.name);
            }
            if !f.owner.contains('@') {
                bail!("Folder {} needs its owner's email", f.name);
            }
        }
        Ok(c)
    }
    /// Applies the public identifiers an operator may keep beside their secrets in the
    /// environment, which takes priority over the file.
    fn overlay(&mut self, lookup: impl Fn(&str) -> Option<String>) -> Result<()> {
        let lookup = |key| lookup(key).filter(|v| !v.is_empty());
        if let Some(oidc) = &mut self.oidc {
            if let Some(id) = lookup("RALLY_OIDC_CLIENT_ID") {
                oidc.client_id = id;
            }
            if oidc.client_id.is_empty() {
                bail!("Set oidc.client_id or RALLY_OIDC_CLIENT_ID");
            }
        }
        if let Some(key) = lookup("RALLY_VAPID_PUBLIC") {
            self.push.vapid_public = Some(key);
        }
        if let Some(contact) = lookup("RALLY_VAPID_CONTACT") {
            self.push.contact = contact;
        }
        Ok(())
    }
    /// Where workers reach the server.
    pub fn worker_url(&self) -> &str {
        self.engine
            .worker_url
            .as_deref()
            .unwrap_or(&self.url)
            .trim_end_matches('/')
    }
    /// The data directory as the engine sees it.
    pub fn engine_data(&self) -> &Path {
        self.engine.data.as_deref().unwrap_or(&self.data)
    }
    /// Keeps settings Rally applies only at startup from `running`, naming each that differs.
    fn pin(&mut self, running: &Config) -> Vec<&'static str> {
        let mut changed = vec![];
        macro_rules! pin {
            ($($($field:ident).+),+) => {$(
                if self.$($field).+ != running.$($field).+ {
                    changed.push(stringify!($($field).+));
                    self.$($field).+ = running.$($field).+.clone();
                }
            )+};
        }
        pin!(
            url,
            listen,
            data,
            engine,
            runtime.image,
            runtime.mode,
            runtime.build,
            harness.config,
            harness.adapter,
            harness.auth,
            harness.credentials,
            harness.program,
            harness.acp_program,
            git
        );
        changed
    }
}

struct Loaded {
    path: PathBuf,
    current: RwLock<Arc<Config>>,
    status: StdMutex<Status>,
}
#[derive(Default)]
struct Status {
    digest: String,
    restart: Vec<&'static str>,
    error: Option<String>,
}
static LOADED: OnceLock<Loaded> = OnceLock::new();

fn read(path: &Path) -> Result<(String, Config)> {
    let text = std::fs::read_to_string(path)
        .with_context(|| format!("Read Rally configuration {}", path.display()))?;
    let dir = path.parent().context("Missing configuration directory")?;
    let config = Config::parse(&text, dir)
        .and_then(|mut c| c.overlay(|key| std::env::var(key).ok()).map(|_| c))
        .with_context(|| format!("Invalid Rally configuration {}", path.display()))?;
    Ok((rally_teams::digest(&text), config))
}

/// Loads the configuration file the server runs with.
pub fn init(path: &Path) -> Result<()> {
    let path = std::path::absolute(path)?;
    let (digest, config) = read(&path)?;
    let loaded = Loaded {
        path,
        current: RwLock::new(Arc::new(config)),
        status: StdMutex::new(Status {
            digest,
            ..Default::default()
        }),
    };
    if LOADED.set(loaded).is_err() {
        bail!("Rally's configuration is already loaded");
    }
    Ok(())
}

/// The configuration in effect.
pub fn get() -> Arc<Config> {
    LOADED
        .get()
        .expect("Rally's configuration is loaded at startup")
        .current
        .read()
        .unwrap()
        .clone()
}

/// Applies an edited file, returning whether anything Rally uses changed.
fn reload() -> Result<bool> {
    let loaded = LOADED.get().context("Configuration not loaded")?;
    let text = std::fs::read_to_string(&loaded.path).unwrap_or_default();
    if loaded.status.lock().unwrap().digest == rally_teams::digest(&text) {
        return Ok(false);
    }
    let outcome = read(&loaded.path);
    let mut status = loaded.status.lock().unwrap();
    status.digest = rally_teams::digest(&text);
    let (_, mut next) = match outcome {
        Ok(read) => read,
        Err(e) => {
            status.error = Some(format!("{e:#}"));
            return Err(e);
        }
    };
    let mut current = loaded.current.write().unwrap();
    status.restart = next.pin(&current);
    status.error = None;
    let changed = **current != next;
    *current = Arc::new(next);
    Ok(changed)
}

/// Watches the configuration file, applying edits and syncing configured folders.
pub async fn watch(app: App) -> Result<()> {
    let mut stop = app.shutdown.clone();
    loop {
        match reload() {
            Ok(true) => {
                println!("Applied the edited Rally configuration");
                if let Err(e) = folders::sync(&app).await {
                    eprintln!("Folders: {e:#}");
                }
            }
            Ok(false) => {}
            Err(e) => eprintln!("Kept the previous Rally configuration: {e:#}"),
        }
        tokio::select! {
            _ = tokio::time::sleep(Duration::from_secs(3)) => {}
            _ = stop.changed() => return Ok(()),
        }
    }
}

/// What administrators see about the running configuration.
pub fn status() -> Value {
    let loaded = LOADED.get().expect("Configuration loaded");
    let status = loaded.status.lock().unwrap();
    json!({"path":loaded.path,"restart":status.restart,"error":status.error})
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_paths_against_the_file_and_rejects_typos() {
        let dir = Path::new("/etc/rally");
        let c = Config::parse(
            r#"
            data = "/var/lib/rally"
            [harness]
            config = "codex.toml"
            env_file = "/run/secrets/provider.env"
            [[folders]]
            name = "notes"
            path = "/srv/rally-mounts/notes"
            owner = "sam@example.org"
            writable = true
            "#,
            dir,
        )
        .unwrap();
        assert_eq!(c.harness.config, dir.join("codex.toml"));
        assert_eq!(
            c.harness.env_file.as_deref(),
            Some(Path::new("/run/secrets/provider.env"))
        );
        assert_eq!(c.engine_data(), Path::new("/var/lib/rally"));
        assert!(c.folders[0].writable);
        assert!(Config::parse("[runtime]\nimages = 'x'", dir).is_err());
        for folder in [
            "name='a'\npath='relative'\nowner='a@b'",
            "name='../x'\npath='/x'\nowner='a@b'",
            "name='a'\npath='/x'\nowner='nobody'",
        ] {
            assert!(Config::parse(&format!("[[folders]]\n{folder}"), dir).is_err());
        }
    }

    #[test]
    fn the_example_documents_the_defaults() {
        let dir = Path::new("/etc/rally");
        let example = Config::parse(include_str!("../../examples/rally.toml"), dir).unwrap();
        assert_eq!(example, Config::parse("", dir).unwrap());
    }

    #[test]
    fn the_environment_supplies_public_identifiers_first() {
        let dir = Path::new("/etc/rally");
        let text = "[oidc]\nissuer = 'https://id.test'\nclient_id = 'file'\n[push]\ncontact = 'mailto:file@test'";
        let env = |key: &str| match key {
            "RALLY_OIDC_CLIENT_ID" => Some("environment".to_string()),
            "RALLY_VAPID_PUBLIC" => Some("BKey".into()),
            "RALLY_VAPID_CONTACT" => Some(String::new()),
            _ => None,
        };
        let mut c = Config::parse(text, dir).unwrap();
        c.overlay(env).unwrap();
        assert_eq!(c.oidc.unwrap().client_id, "environment");
        assert_eq!(c.push.vapid_public.as_deref(), Some("BKey"));
        assert_eq!(c.push.contact, "mailto:file@test");
        let mut missing = Config::parse("[oidc]\nissuer = 'https://id.test'", dir).unwrap();
        assert!(missing.overlay(|_| None).is_err());
        assert!(missing.overlay(env).is_ok());
    }

    #[test]
    fn startup_settings_wait_for_a_restart() {
        let dir = Path::new("/etc/rally");
        let running = Config::parse("url = 'https://a.test'\n[runtime]\nworkers = 2", dir).unwrap();
        let mut next = Config::parse(
            "url = 'https://b.test'\n[engine]\nnetwork = 'other'\n[runtime]\nworkers = 6\n\
             [harness]\nmounts = ['/a:/b:ro']\nenv_file = 'provider.env'",
            dir,
        )
        .unwrap();
        assert_eq!(next.pin(&running), ["url", "engine"]);
        assert_eq!(next.url, "https://a.test");
        assert_eq!(next.engine.network, "rally_default");
        assert_eq!(next.runtime.workers, 6);
        assert_eq!(next.harness.mounts, ["/a:/b:ro"]);
    }
}
