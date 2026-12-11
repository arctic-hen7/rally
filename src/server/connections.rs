use super::*;
use anyhow::Context;
use axum::{body::Body, extract::Request, http::Method};
use std::{collections::HashMap, sync::Mutex as StdMutex, time::Duration};
use url::Url;

pub fn origin(remote: &str) -> Result<String> {
    let url = Url::parse(remote).context("Enter an HTTP or HTTPS Git URL")?;
    if !matches!(url.scheme(), "http" | "https")
        || url.host().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || remote.contains('\\')
        || remote.chars().any(char::is_control)
    {
        bail!("Use an HTTP or HTTPS Git URL without embedded credentials");
    }
    Ok(url.origin().ascii_serialization())
}

pub fn client() -> Result<reqwest::Client> {
    let mut builder = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(300));
    if let Some(path) = &config::get().git.ca_file {
        for cert in reqwest::Certificate::from_pem_bundle(&std::fs::read(path)?)? {
            builder = builder.add_root_certificate(cert);
        }
    }
    Ok(builder.build()?)
}

pub async fn validate<'e>(
    db: impl sqlx::PgExecutor<'e>,
    owner: &str,
    remote: &str,
    connection: Option<&str>,
) -> Result<()> {
    let host = origin(remote)?;
    if Url::parse(remote)?.path().trim_matches('/').is_empty() {
        bail!("Enter a repository URL including its path");
    }
    if let Some(cid) = connection {
        let selected = sqlx::query_scalar::<_,String>(
            "SELECT id FROM git_connections WHERE id=$1 AND owner_id=$2 AND origin=$3 FOR KEY SHARE",
        ).bind(cid).bind(owner).bind(host).fetch_optional(db).await?;
        if selected.is_none() {
            bail!("Choose one of your Git connections for the destination origin");
        }
    }
    Ok(())
}

#[derive(Clone)]
pub enum Scope {
    Mission(String),
    Run {
        mission: String,
        run: String,
    },
    Job(String),
    Source {
        remote: String,
        upstream: String,
        owner: String,
        connection: Option<String>,
    },
}
pub type Grants = Arc<StdMutex<HashMap<String, Scope>>>;

pub struct Lease {
    grants: Grants,
    digest: String,
    token: String,
    pub base: String,
}

impl Drop for Lease {
    fn drop(&mut self) {
        self.grants.lock().unwrap().remove(&self.digest);
    }
}
impl Lease {
    pub fn new(app: &App, scope: Scope) -> Self {
        let key = match &scope {
            Scope::Mission(id) | Scope::Job(id) => id.as_str(),
            Scope::Run { mission, .. } => mission.as_str(),
            Scope::Source { .. } => "source",
        };
        let base = format!("{}/git/{key}", config::get().worker_url());
        let token = rally_teams::secret();
        let digest = rally_teams::digest(&token);
        app.git_grants.lock().unwrap().insert(digest.clone(), scope);
        Self {
            grants: app.git_grants.clone(),
            digest,
            token,
            base,
        }
    }
    pub fn env(&self) -> Vec<(String, String)> {
        self.git_env(Vec::new())
    }

    pub fn git_env(&self, extra: Vec<(String, String)>) -> Vec<(String, String)> {
        let mut config = vec![
            (
                format!("http.{}/.extraHeader", self.base),
                format!("Authorization: Bearer {}", self.token),
            ),
            ("http.followRedirects".to_owned(), "false".to_owned()),
        ];
        config.extend(extra);
        let mut env = vec![
            ("GIT_TERMINAL_PROMPT".to_owned(), "0".to_owned()),
            ("GIT_CONFIG_COUNT".to_owned(), config.len().to_string()),
        ];
        for (i, (key, value)) in config.into_iter().enumerate() {
            env.push((format!("GIT_CONFIG_KEY_{i}"), key));
            env.push((format!("GIT_CONFIG_VALUE_{i}"), value));
        }
        env
    }
    pub fn url(&self, name: &str) -> String {
        format!("{}/{name}", self.base)
    }
}

pub fn source(
    app: &App,
    remote: &str,
    upstream: &str,
    owner: &str,
    connection: Option<&str>,
) -> Lease {
    Lease::new(
        app,
        Scope::Source {
            remote: remote.into(),
            upstream: upstream.into(),
            owner: owner.into(),
            connection: connection.map(str::to_owned),
        },
    )
}

pub async fn probe(
    app: &App,
    owner: &str,
    remote: &str,
    upstream: &str,
    connection: Option<&str>,
    reference: &str,
) -> Result<()> {
    validate(&app.db, owner, upstream, connection).await?;
    let lease = source(app, remote, upstream, owner, connection);
    let mut cmd = tokio::process::Command::new("git");
    cmd.current_dir(&app.root)
        .envs(lease.env())
        .arg("ls-remote");
    if !reference.is_empty() {
        cmd.arg("--exit-code");
    }
    cmd.args(["--", &lease.url("repo")]);
    if !reference.is_empty() {
        cmd.arg(reference);
    }
    engine::output(cmd).await.map_err(|e| {
        eprintln!("Git access check for {remote} via {upstream} at {reference:?}: {e:#}");
        anyhow::anyhow!("Could not read this repository and ref using the selected Git access")
    })?;
    Ok(())
}

pub async fn proxy(
    State(app): State<App>,
    Path((key, name, operation)): Path<(String, String, String)>,
    req: Request,
) -> ApiResult {
    let result = forward(&app, &key, &name, &operation, req).await;
    if let Err(e) = &result {
        eprintln!("Git proxy {key}/{name}/{operation}: {e:#}");
    }
    Ok(result?)
}
async fn forward(
    app: &App,
    key: &str,
    name: &str,
    operation: &str,
    req: Request,
) -> Result<Response> {
    let token = req
        .headers()
        .get("authorization")
        .and_then(|h| h.to_str().ok())
        .and_then(|s| s.strip_prefix("Bearer "))
        .unwrap_or("");
    let scope = app
        .git_grants
        .lock()
        .unwrap()
        .get(&rally_teams::digest(token))
        .cloned()
        .context("Access denied")?;
    let (routed, operation) = if name == "@routes" {
        let (path, op) = operation.split_once('/').context("Invalid Git route")?;
        (Some(routing::requested(path)?), op)
    } else {
        (None, operation)
    };
    let query = req.uri().query();
    let service = match (req.method(), operation, query) {
        (&Method::GET, "info/refs", Some("service=git-upload-pack"))
        | (&Method::POST, "git-upload-pack", None) => "git-upload-pack",
        (&Method::GET, "info/refs", Some("service=git-receive-pack"))
        | (&Method::POST, "git-receive-pack", None) => "git-receive-pack",
        _ => bail!("Invalid Git operation"),
    };
    let requesting_run = match &scope {
        Scope::Run { run, .. } => Some(run.clone()),
        _ => None,
    };
    let scope = if let Scope::Run { mission, run } = scope {
        let active:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM runs r JOIN sessions s ON s.id=r.session JOIN threads t ON t.id=s.thread JOIN members m ON m.mission=t.mission AND m.principal=s.agent WHERE r.id=$1 AND t.mission=$2 AND r.status='working')").bind(run).bind(&mission).fetch_one(&app.db).await?;
        if !active {
            bail!("Access denied");
        }
        Scope::Mission(mission)
    } else {
        scope
    };
    let (source, remote, owner, connection) = match scope {
        Scope::Mission(mid) if key == mid => {
            let candidates=sqlx::query("SELECT name,remote,coalesce(upstream,remote) AS target,contributor,connection,read_only,(NOT needs_transfer AND can_read(contributor,mission)) AS active FROM repo_details WHERE mission=$1 AND ($2='@routes' OR name=$2) ORDER BY name")
                .bind(&mid).bind(name).fetch_all(&app.db).await?;
            let rows: Vec<_> = candidates
                .iter()
                .filter(|row| {
                    routed.as_ref().is_none_or(|url| {
                        routing::identity(url) == routing::identity(row.get("target"))
                    })
                })
                .collect();
            if rows.is_empty()
                && service == "git-upload-pack"
                && let Some(url) = &routed
            {
                routing::request(app, &mid, url, requesting_run.as_deref()).await?;
                bail!("Git read access requested for {url}");
            }
            let active: Vec<_> = rows
                .into_iter()
                .filter(|r| {
                    r.get::<bool, _>("active")
                        && (service == "git-upload-pack" || !r.get::<bool, _>("read_only"))
                })
                .collect();
            let row = active.first().context("Access denied")?;
            let owner: String = row.get("contributor");
            let connection: Option<String> = row.get("connection");
            if active
                .iter()
                .any(|other| other.get::<Option<String>, _>("connection") != connection)
            {
                bail!(
                    "Multiple Git connections for this repository. Use its named workspace origin"
                );
            }
            (
                row.get::<String, _>("remote"),
                row.get::<String, _>("target"),
                owner,
                connection,
            )
        }
        Scope::Job(id) if key == id => {
            let candidates=sqlx::query("SELECT j.owner_id,repo FROM jobs j JOIN routines r ON r.id=j.routine AND r.owner_id=j.owner_id CROSS JOIN LATERAL jsonb_array_elements(j.definition->'repos') repo WHERE j.id=$1 AND j.status='working' AND ($2='@routes' OR repo->>'name'=$2) AND r.repos @> jsonb_build_array(repo) AND NOT coalesce((repo->>'needs_connection')::boolean,false)")
                .bind(id).bind(name).fetch_all(&app.db).await?;
            let mut grants = Vec::new();
            for row in candidates {
                let repo: Value = row.get("repo");
                let source = field(&repo, "remote")?;
                let remote = repo["upstream"].as_str().unwrap_or(source);
                if routed
                    .as_ref()
                    .is_none_or(|url| routing::identity(url) == routing::identity(remote))
                {
                    grants.push((
                        source.to_owned(),
                        remote.to_owned(),
                        row.get::<String, _>("owner_id"),
                        repo["connection"]
                            .as_str()
                            .filter(|s| !s.is_empty())
                            .map(str::to_owned),
                    ));
                }
            }
            let grant = grants.first().context("Access denied")?;
            if grants.iter().any(|g| g.3 != grant.3) {
                bail!(
                    "Multiple Git connections for this repository. Use its named workspace origin"
                );
            }
            grant.clone()
        }
        Scope::Source {
            remote,
            upstream,
            owner,
            connection,
        } if key == "source" && name == "repo" && service == "git-upload-pack" => {
            (remote, upstream, owner, connection)
        }
        _ => bail!("Access denied"),
    };
    if routing::resolve(&app.db, &source).await? != remote {
        bail!("Hosted Git destination changed. Reconnect this repository before using it");
    }
    let host = origin(&remote)?;
    if connection.is_none() && service == "git-receive-pack" {
        bail!("Anonymous Git access is read-only");
    }
    let mut url = Url::parse(&remote)?;
    url.path_segments_mut()
        .map_err(|_| anyhow::anyhow!("Invalid Git URL"))?
        .pop_if_empty()
        .extend(operation.split('/'));
    url.set_query(query);
    let target = url.to_string();
    let mut request = app.git_http.request(req.method().clone(), url);
    if let Some(id) = connection {
        let row=sqlx::query("SELECT username,ciphertext FROM git_connections WHERE id=$1 AND owner_id=$2 AND origin=$3")
            .bind(&id).bind(owner).bind(host).fetch_optional(&app.db).await?.context("Access denied")?;
        let password = secrets::decrypt(
            app,
            &id,
            "git-token",
            &mut row.get::<Vec<u8>, _>("ciphertext"),
        )?;
        request = request.basic_auth(row.get::<String, _>("username"), Some(password));
    }
    for header in [
        "git-protocol",
        "content-type",
        "content-encoding",
        "content-length",
    ] {
        if let Some(v) = req.headers().get(header) {
            request = request.header(header, v);
        }
    }
    if req.method() == Method::POST {
        request = request.body(reqwest::Body::wrap_stream(
            req.into_body().into_data_stream(),
        ));
    }
    let result = request
        .send()
        .await
        .with_context(|| format!("Requesting {target}"))
        .context("Git upstream unavailable")?;
    if result.status().is_redirection() {
        let location = result
            .headers()
            .get("location")
            .and_then(|h| h.to_str().ok())
            .unwrap_or("");
        return Err(anyhow::anyhow!("{target} redirected to {location:?}")
            .context("Git upstream redirects are disabled"));
    }
    if !result.status().is_success() {
        let upstream = result.status();
        let detail: String = result
            .text()
            .await
            .unwrap_or_default()
            .chars()
            .take(400)
            .collect();
        eprintln!(
            "Git upstream {target} returned {upstream}: {}",
            detail.trim()
        );
        let status = if upstream.as_u16() == 401 {
            axum::http::StatusCode::FORBIDDEN
        } else {
            upstream
        };
        return Ok((status, "Git upstream declined the request").into_response());
    }
    let kind = if operation == "info/refs" {
        "advertisement"
    } else {
        "result"
    };
    let content = format!("application/x-{service}-{kind}");
    let received = result
        .headers()
        .get("content-type")
        .and_then(|h| h.to_str().ok());
    if received != Some(&content) {
        return Err(
            anyhow::anyhow!("{target} answered with content type {received:?}")
                .context("Upstream did not return a Git smart HTTP response"),
        );
    }
    Ok(Response::builder()
        .header("content-type", content)
        .header("cache-control", "no-store")
        .body(Body::from_stream(result.bytes_stream()))?)
}

pub async fn call(app: &App, a: &Actor, op: &str, d: &Value) -> Result<Value> {
    if a.run.is_some() || a.routine.is_some() {
        bail!("Access denied");
    }
    if op == "connection.list" {
        return rows(&app.db,"SELECT jsonb_build_object('id',id,'name',name,'origin',origin,'username',username) FROM git_connections WHERE owner_id=$1 ORDER BY name",&[&a.uid]).await;
    }
    if op == "connection.create" {
        let host = field(d, "host")?;
        let host = if host.contains("://") {
            host.into()
        } else {
            format!("https://{host}")
        };
        let canonical = origin(&host)?;
        if Url::parse(&host)?.path() != "/" {
            bail!("Enter the forge host without a repository path");
        }
        let cid = id("gc");
        let encrypted = secrets::encrypt(app, &cid, "git-token", field(d, "token")?)?;
        sqlx::query("INSERT INTO git_connections VALUES($1,$2,$3,$4,$5,$6)")
            .bind(&cid)
            .bind(&a.uid)
            .bind(field(d, "name")?)
            .bind(canonical)
            .bind(field(d, "username")?)
            .bind(encrypted)
            .execute(&app.db)
            .await?;
        return Ok(json!({"id":cid}));
    }
    let cid = field(d, "connection")?;
    let mut tx = app.db.begin().await?;
    sqlx::query("SELECT id FROM git_connections WHERE id=$1 AND owner_id=$2 FOR UPDATE")
        .bind(cid)
        .bind(&a.uid)
        .fetch_optional(&mut *tx)
        .await?
        .context("Access denied")?;
    match op {
        "connection.usage" => {
            let uses:Vec<Value>=sqlx::query_scalar("SELECT jsonb_build_object('type','mission','target',mission,'name',CASE WHEN read_only THEN remote ELSE name END) FROM repos WHERE connection=$1 UNION ALL SELECT jsonb_build_object('type','skill','target',id,'name',name) FROM skills WHERE connection=$1 UNION ALL SELECT jsonb_build_object('type','routine','target',id,'name',name) FROM routines WHERE repos @> jsonb_build_array(jsonb_build_object('connection',$1::text))").bind(cid).fetch_all(&mut *tx).await?;
            return Ok(json!(uses));
        }
        "connection.update" => {
            let encrypted = secrets::encrypt(app, cid, "git-token", field(d, "token")?)?;
            sqlx::query("UPDATE git_connections SET ciphertext=$2 WHERE id=$1")
                .bind(cid)
                .bind(encrypted)
                .execute(&mut *tx)
                .await?;
            sqlx::query("UPDATE skills SET git_paused=false WHERE connection=$1")
                .bind(cid)
                .execute(&mut *tx)
                .await?;
        }
        "connection.remove" => {
            if d["confirm"] != true {
                bail!("Confirm disconnection of all uses of this Git connection");
            }
            sqlx::query("WITH paused AS (UPDATE repos SET connection=NULL WHERE connection=$1 RETURNING mission,name) UPDATE workspace_entries e SET needs_transfer=true FROM paused WHERE e.mission=paused.mission AND e.name=paused.name")
                .bind(cid)
                .execute(&mut *tx)
                .await?;
            sqlx::query("UPDATE skills SET git_paused=true,connection=NULL,sync_error='Sync paused: Git connection removed' WHERE connection=$1").bind(cid).execute(&mut *tx).await?;
            sqlx::query("UPDATE routines SET enabled=false,repos=(SELECT jsonb_agg(CASE WHEN item->>'connection'=$1 THEN (item-'connection') || jsonb_build_object('needs_connection',true) ELSE item END) FROM jsonb_array_elements(repos) item) WHERE repos @> jsonb_build_array(jsonb_build_object('connection',$1::text))").bind(cid).execute(&mut *tx).await?;
            sqlx::query("DELETE FROM git_connections WHERE id=$1")
                .bind(cid)
                .execute(&mut *tx)
                .await?;
        }
        _ => bail!("Unknown connection operation"),
    }
    tx.commit().await?;
    Ok(json!({"id":cid}))
}

pub async fn selected(
    app: &App,
    actor: &Actor,
    remote: &str,
    upstream: &str,
    requested: Option<&str>,
) -> Result<Option<String>> {
    if let Some(job) = &actor.job {
        let choices: Vec<Option<String>> = sqlx::query_scalar(
            "SELECT DISTINCT nullif(repo->>'connection','') FROM jobs j
             JOIN routines r ON j.routine=r.id AND j.owner_id=r.owner_id
             CROSS JOIN LATERAL jsonb_array_elements(j.definition->'repos') repo
             WHERE j.id=$1 AND j.status='working' AND r.owner_id=$2 AND repo->>'remote'=$3 AND coalesce(repo->>'upstream',repo->>'remote')=$4
             AND r.repos @> jsonb_build_array(repo) AND NOT coalesce((repo->>'needs_connection')::boolean,false)"
        ).bind(job).bind(&actor.uid).bind(remote).bind(upstream).fetch_all(&app.db).await?;
        if let [only] = choices.as_slice()
            && requested.is_none()
        {
            return Ok(only.clone());
        }
        if requested.is_none() || !choices.iter().any(|c| c.as_deref() == requested) {
            bail!("Choose a repository and connection declared in this routine workspace");
        }
    }
    Ok(requested.map(str::to_owned))
}
