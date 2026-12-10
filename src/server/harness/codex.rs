use super::*;
use crate::{openai, runtime, write_private};
use anyhow::Context;
use clap::{Parser, Subcommand};
use std::{collections::HashMap, fs, io::IsTerminal, sync::Mutex as StdMutex};
use tempfile::TempDir;

#[derive(Parser)]
#[command(name = "rally-server", version)]
struct Options {
    /// Operator-owned Codex TOML configuration.
    #[arg(long, env = "RALLY_CODEX_CONFIG")]
    codex_config: PathBuf,
    /// Use the given credential file as the installation identity.
    #[arg(long)]
    auth: Option<PathBuf>,
    /// Let the configured provider supply its own authentication.
    #[arg(long, env = "RALLY_BYPASS_AUTH")]
    bypass_auth: bool,
    #[command(subcommand)]
    action: Option<Action>,
}
#[derive(Subcommand)]
enum Action {
    Login {
        #[command(subcommand)]
        action: Option<LoginAction>,
    },
}
#[derive(Subcommand)]
enum LoginAction {
    Status,
}

pub struct Codex {
    pub config: String,
    source: Option<PathBuf>,
    env: Vec<(String, String)>,
    refresh: Mutex<()>,
    leases: StdMutex<HashMap<String, String>>,
    error: StdMutex<Option<String>>,
}
/// Forgets a lease's refresh ticket and credential cache once its process ends.
struct Release {
    codex: Arc<Codex>,
    ticket: String,
    cache: PathBuf,
}
impl Drop for Release {
    fn drop(&mut self) {
        self.codex.leases.lock().unwrap().remove(&self.ticket);
        let _ = fs::remove_file(&self.cache);
    }
}

fn read_auth(path: &Path) -> Result<Value> {
    let bytes =
        fs::read(path).with_context(|| format!("Read Codex credentials at {}", path.display()))?;
    let auth: Value = serde_json::from_slice(&bytes)
        .with_context(|| format!("Invalid Codex credential file {}", path.display()))?;
    if opt(&auth, "OPENAI_API_KEY").is_empty()
        && opt(&auth["tokens"], "access_token").is_empty()
        && opt(&auth, "personal_access_token").is_empty()
    {
        bail!("No Codex credentials found in {}", path.display());
    }
    Ok(auth)
}

async fn login(root: &Path, config: &str, dest: &Path) -> Result<()> {
    let stage = TempDir::new_in(root)?;
    write_private(&stage.path().join("config.toml"), config.as_bytes())?;
    let mut cmd = if engine::local() {
        let mut cmd = tokio::process::Command::new(var("RALLY_CODEX", "codex"));
        cmd.env("CODEX_HOME", stage.path());
        cmd
    } else {
        engine::prepare_image().await?;
        let mut cmd = engine::engine();
        let host =
            PathBuf::from(std::env::var("RALLY_HOST_DATA")?).join(stage.path().strip_prefix(root)?);
        cmd.args([
            "run",
            "--rm",
            "--interactive",
            "--cap-drop=all",
            "--security-opt=no-new-privileges",
            "--env",
            "CODEX_HOME=/login",
            "--volume",
            &format!("{}:/login:rw", host.display()),
            &engine::runtime_image(),
            "codex",
        ]);
        cmd
    };
    if !cmd
        .args([
            "-c",
            "cli_auth_credentials_store=\"file\"",
            "login",
            "--device-auth",
        ])
        .status()
        .await?
        .success()
    {
        bail!("Codex login did not complete");
    }
    let auth = read_auth(&stage.path().join("auth.json"))?;
    write_private(dest, &serde_json::to_vec(&auth)?)?;
    println!("Codex login saved to {}", dest.display());
    Ok(())
}

pub async fn start() -> Result<()> {
    let options = Options::parse();
    let config = fs::read_to_string(&options.codex_config)
        .with_context(|| format!("Read Codex config {}", options.codex_config.display()))?;
    config
        .parse::<toml::Table>()
        .context("Invalid Codex configuration")?;
    let root = PathBuf::from(var("RALLY_DATA", "./data"));
    fs::create_dir_all(&root)?;
    let root = root.canonicalize()?;
    let default = root.join("codex/auth.json");
    let supplied = options.auth.or_else(|| {
        std::env::var_os("RALLY_CODEX_AUTH")
            .filter(|p| !p.is_empty())
            .map(PathBuf::from)
    });
    let explicit = supplied.as_ref();
    let path = explicit.unwrap_or(&default);
    if let Some(Action::Login { action }) = options.action {
        if action.is_some() {
            if options.bypass_auth {
                println!("Provider-managed authentication");
            } else {
                read_auth(path)?;
                println!("Codex credentials present at {}", path.display());
            }
            return Ok(());
        }
        return login(&root, &config, &default).await;
    }
    let source = if options.bypass_auth {
        None
    } else {
        if explicit.is_none() && !default.exists() {
            if !std::io::stdin().is_terminal() {
                bail!(
                    "Missing Codex login. Run rally-server --codex-config PATH login, supply --auth PATH, or use --bypass-auth"
                );
            }
            login(&root, &config, &default).await?;
        }
        read_auth(path)?;
        Some(path.clone())
    };
    let env = match std::env::var_os("RALLY_CODEX_ENV_FILE").filter(|v| !v.is_empty()) {
        Some(path) => dotenvy::from_path_iter(path)?.collect::<std::result::Result<Vec<_>, _>>()?,
        None => vec![],
    };
    serve(Arc::new(Codex {
        config,
        source,
        env,
        refresh: Default::default(),
        leases: Default::default(),
        error: Default::default(),
    }))
    .await
}

impl Codex {
    fn adapter(&self) -> Protocol {
        if var("RALLY_ADAPTER", "codex") == "acp" {
            Protocol::Acp
        } else {
            Protocol::AppServer
        }
    }
    /// Reads ChatGPT tokens, refreshing them first when the access token digest is `stale`.
    async fn tokens(&self, app: &App, stale: Option<&str>) -> Result<Value> {
        let _guard = self.refresh.lock().await;
        let source = self.source.as_ref().context("Access denied")?;
        let mut auth = read_auth(source)?;
        let tokens = &auth["tokens"];
        if stale == Some(&rally_teams::digest(field(tokens, "access_token")?)) {
            let snapshot = auth.clone();
            let provenance = &tokens["oauth_provenance"];
            let issuer = provenance["issuer"]
                .as_str()
                .unwrap_or("https://auth.openai.com");
            let endpoint =
                url::Url::parse(&format!("{}/oauth/token", issuer.trim_end_matches('/')))?;
            if endpoint.scheme() != "https"
                && !(endpoint.scheme() == "http"
                    && matches!(
                        endpoint.host_str(),
                        Some("localhost" | "127.0.0.1" | "[::1]")
                    ))
            {
                bail!("Invalid credential issuer");
            }
            let client_id = provenance["client_id"]
                .as_str()
                .unwrap_or("app_EMoamEEZ73f0CkXaXp7hrann");
            let response = app
                .http
                .post(endpoint)
                .timeout(std::time::Duration::from_secs(30))
                .json(&json!({
                    "grant_type": "refresh_token",
                    "client_id": client_id,
                    "refresh_token": field(tokens, "refresh_token")?
                }))
                .send()
                .await?;
            if !response.status().is_success() {
                let message = if response.status().is_client_error() {
                    format!(
                        "Codex login requires attention at {}. Reauthenticate the installation.",
                        source.display()
                    )
                } else {
                    "Codex authentication service is unavailable".into()
                };
                *self.error.lock().unwrap() = Some(message.clone());
                return Err(anyhow::anyhow!(message));
            }
            let update: Value = response.json().await?;
            field(&update, "access_token")?;
            for key in ["access_token", "id_token", "refresh_token"] {
                if let Some(v) = update[key].as_str() {
                    auth["tokens"][key] = json!(v);
                }
            }
            auth["last_refresh"] = json!(chrono::Utc::now());
            let latest = read_auth(source)?;
            if latest == snapshot {
                write_private(source, &serde_json::to_vec(&auth)?)?;
            } else {
                auth = latest;
            }
        }
        *self.error.lock().unwrap() = None;
        Ok(auth["tokens"].clone())
    }
}

impl Harness for Codex {
    type Transcriber = CodexTranscriber;

    fn status(&self) -> Value {
        json!({"mode":if self.source.is_some(){"managed"}else{"provider"},"error":self.error.lock().unwrap().clone()})
    }
    fn prepare(self: &Arc<Self>, app: &App, home: &Path, protocol: Protocol) -> Result<Lease> {
        fs::create_dir_all(home)?;
        write_private(&home.join("config.toml"), self.config.as_bytes())?;
        let cache = home.join("auth.json");
        let ticket = rally_teams::secret();
        let mut env = self.env.clone();
        let mut login = None;
        if let Some(source) = &self.source {
            let mut auth = read_auth(source)?;
            if let Some(tokens) = auth["tokens"].as_object_mut() {
                let access = tokens
                    .get("access_token")
                    .and_then(Value::as_str)
                    .context("Missing access token")?;
                self.leases
                    .lock()
                    .unwrap()
                    .insert(ticket.clone(), rally_teams::digest(access));
                tokens.insert("refresh_token".into(), json!(ticket));
                env.push((
                    "CODEX_REFRESH_TOKEN_URL_OVERRIDE".into(),
                    format!(
                        "{}/internal/codex/refresh",
                        var("RALLY_WORKER_URL", &app.base)
                    ),
                ));
            }
            if protocol == Protocol::AppServer && auth["tokens"]["account_id"].is_string() {
                let mut native = native_tokens(&auth["tokens"])?;
                native["type"] = json!("chatgptAuthTokens");
                login = Some(native);
                if cache.try_exists()? {
                    fs::remove_file(&cache)?;
                }
            } else {
                write_private(&cache, &serde_json::to_vec(&auth)?)?;
            }
        } else if cache.try_exists()? {
            fs::remove_file(&cache)?;
        }
        Ok(Lease {
            env,
            login,
            ticket: ticket.clone(),
            _release: Box::new(Release {
                codex: self.clone(),
                ticket,
                cache,
            }),
        })
    }
    async fn refresh(&self, app: &App, ticket: &str) -> Result<Value> {
        native_tokens(&lease_tokens(app, ticket).await?)
    }
    fn session(&self) -> Launch {
        match self.adapter() {
            Protocol::Acp => Launch {
                program: var("RALLY_ACP", "codex-acp"),
                args: vec![],
                protocol: Protocol::Acp,
            },
            _ => Launch {
                program: var("RALLY_CODEX", "codex"),
                // The login's ChatGPT plugins and apps belong to its owner, not to Rally's agents.
                // Conversations stay subscribed between runs; a released prompt unloads at once.
                args: [
                    "app-server",
                    "--listen",
                    "stdio://",
                    "--disable",
                    "plugins",
                    "--disable",
                    "apps",
                    "--config",
                    "thread_unload_delay_secs=0",
                ]
                .map(String::from)
                .into(),
                protocol: Protocol::AppServer,
            },
        }
    }
    fn environment(&self) -> Option<Launch> {
        (self.adapter() == Protocol::AppServer).then(|| Launch {
            program: var("RALLY_CODEX", "codex"),
            args: ["exec-server", "--listen", "stdio"]
                .map(String::from)
                .into(),
            protocol: Protocol::AppServer,
        })
    }
    fn prompt(&self, model: &str, prompt: &str) -> Launch {
        let args = [
            "exec",
            "--ephemeral",
            "--skip-git-repo-check",
            "--sandbox",
            "read-only",
            "--model",
            model,
            prompt,
        ];
        Launch {
            program: var("RALLY_CODEX", "codex"),
            args: args.map(String::from).into(),
            protocol: Protocol::Output,
        }
    }
    async fn catalogue(self: &Arc<Self>, app: &App) -> Result<Option<Value>> {
        // ACP adapters choose models per session rather than through a catalogue
        if self.adapter() == Protocol::Acp {
            return Ok(None);
        }
        let host = runtime::host(app).await?;
        let mut models = Vec::new();
        let mut cursor = Value::Null;
        loop {
            let page = host.call("model/list", json!({"cursor": cursor})).await?;
            for m in page["data"].as_array().into_iter().flatten() {
                if m["hidden"] == true {
                    continue;
                }
                models.push(json!({
                    "id": m["model"],
                    "name": m["displayName"],
                    "description": m["description"],
                    "efforts": m["supportedReasoningEfforts"].as_array().into_iter().flatten()
                        .map(|e| json!({"id": e["reasoningEffort"], "description": e["description"]}))
                        .collect::<Vec<_>>(),
                    "effort": m["defaultReasoningEffort"],
                    "default": m["isDefault"],
                }));
            }
            cursor = page["nextCursor"].clone();
            if cursor.is_null() {
                break;
            }
        }
        Ok(Some(json!(models)))
    }
    fn transcriber(self: &Arc<Self>) -> Result<CodexTranscriber, Unsupported> {
        // TODO: Provider-managed credentials stay inside the harness, so Rally cannot reach them
        let source = self.source.as_ref().ok_or(Unsupported(
            "the configured provider manages its own credentials",
        ))?;
        let auth =
            read_auth(source).map_err(|_| Unsupported("the Codex credentials are unreadable"))?;
        let key = opt(&auth, "OPENAI_API_KEY");
        if !key.is_empty() {
            return Ok(CodexTranscriber::OpenAi(openai::Transcriber::new(
                openai::OpenAi::new(key),
            )));
        }
        if !opt(&auth["tokens"], "access_token").is_empty() {
            return Ok(CodexTranscriber::ChatGpt(ChatGpt(self.clone())));
        }
        // TODO: Personal access tokens, once we confirm what ChatGPT's dictation backend accepts
        Err(Unsupported(
            "Codex is signed in with a personal access token",
        ))
    }
}

/// Transcription through whichever service Codex's login reaches.
pub enum CodexTranscriber {
    OpenAi(openai::Transcriber),
    ChatGpt(ChatGpt),
}
impl Transcriber for CodexTranscriber {
    fn max_clip(&self) -> Duration {
        match self {
            Self::OpenAi(t) => t.max_clip(),
            Self::ChatGpt(t) => t.max_clip(),
        }
    }
    async fn transcribe(
        &self,
        app: &App,
        clip: Clip<'_>,
    ) -> std::result::Result<String, ServiceError> {
        match self {
            Self::OpenAi(t) => t.transcribe(app, clip).await,
            Self::ChatGpt(t) => t.transcribe(app, clip).await,
        }
    }
}

/// ChatGPT's dictation backend, authorised by Rally's managed ChatGPT login.
pub struct ChatGpt(Arc<Codex>);
impl Transcriber for ChatGpt {
    fn max_clip(&self) -> Duration {
        // The backend documents no limit, so stay well inside what its clients send
        Duration::from_secs(120)
    }
    async fn transcribe(
        &self,
        app: &App,
        clip: Clip<'_>,
    ) -> std::result::Result<String, ServiceError> {
        let (boundary, body) = openai::multipart(&[], clip.wav);
        let mut stale = None;
        loop {
            let tokens = self.0.tokens(app, stale.as_deref()).await?;
            let access = field(&tokens, "access_token")?;
            // Cloudflare in front of chatgpt.com turns away clients that don't look like a browser
            let request = app
                .http
                .post("https://chatgpt.com/backend-api/transcribe")
                .bearer_auth(access)
                .header("chatgpt-account-id", opt(&tokens, "account_id"))
                .header("User-Agent", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/149.0.0.0 Safari/537.36")
                .header("Origin", "https://chatgpt.com")
                .header("Referer", "https://chatgpt.com/")
                .header(
                    "Content-Type",
                    format!("multipart/form-data; boundary={boundary}"),
                )
                .body(body.clone());
            match openai::json(request).await {
                Err(ServiceError::Permanent(e))
                    if stale.is_none() && e.to_string().starts_with("401") =>
                {
                    stale = Some(rally_teams::digest(access));
                }
                // A recording without speech comes back without text
                result => return Ok(opt(&result?, "text").to_owned()),
            }
        }
    }
}

pub async fn refresh(State(app): State<App>, Json(input): Json<Value>) -> ApiResult {
    let result = lease_tokens(&app, field(&input, "refresh_token")?).await?;
    Ok((
        [(axum::http::header::CACHE_CONTROL, "no-store")],
        Json(result),
    )
        .into_response())
}
fn native_tokens(tokens: &Value) -> Result<Value> {
    Ok(
        json!({"accessToken":field(tokens,"access_token")?,"chatgptAccountId":field(tokens,"account_id")?}),
    )
}
/// Renews the tokens behind a worker's lease, keyed by the ticket that stands in for its refresh token.
async fn lease_tokens(app: &App, ticket: &str) -> Result<Value> {
    let codex = &app.harness;
    let old = codex
        .leases
        .lock()
        .unwrap()
        .get(ticket)
        .cloned()
        .context("Access denied")?;
    let mut reply = codex.tokens(app, Some(&old)).await?;
    reply["refresh_token"] = json!(ticket);
    codex.leases.lock().unwrap().insert(
        ticket.to_string(),
        rally_teams::digest(field(&reply, "access_token")?),
    );
    Ok(reply)
}
