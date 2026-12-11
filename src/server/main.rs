mod access;
mod auth;
mod catalog;
mod chat;
mod config;
mod connections;
mod conversations;
mod dictation;
mod engine;
mod environments;
mod folders;
mod git;
pub mod harness;
mod notify;
mod openai;
mod policy;
mod routines;
mod routing;
mod runtime;
mod search;
mod secrets;
mod skills;
mod triggers;
mod voice;
mod workspace;

use anyhow::{Context, Result, bail};
use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, Path, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use harness::{Harness, Launch, Lease, Protocol};
use rally_teams::{field, id, opt};
use serde_json::{Value, json};
use sqlx::{PgPool, Row};
use std::{io::Write, path::PathBuf, sync::Arc};
use tokio::sync::{Mutex, broadcast, watch};
use tower_http::services::{ServeDir, ServeFile};

#[tokio::main]
async fn main() -> Result<()> {
    harness::codex::start().await
}

#[derive(Clone)]
pub struct App {
    harness: Arc<harness::Installed>,
    secret_key: Arc<ring::aead::LessSafeKey>,
    db: PgPool,
    http: reqwest::Client,
    root: PathBuf,
    base: String,
    events: broadcast::Sender<String>,
    shutdown: watch::Receiver<bool>,
    git_http: reqwest::Client,
    git_grants: connections::Grants,
    git_lock: Arc<Mutex<()>>,
    skill_lock: Arc<Mutex<()>>,
    model: Option<model2vec_rs::model::StaticModel>,
    // The harness's model catalogue, kept warm by `runtime::catalogue`
    models: Arc<std::sync::RwLock<Value>>,
    calls: voice::Calls,
    host: Arc<Mutex<Option<Arc<runtime::Host>>>>,
    environments: environments::Registry,
}

#[derive(Clone)]
pub struct Actor {
    uid: String,
    name: String,
    owner: bool,
    admin: bool,
    run: Option<String>,
    routine: Option<String>,
    job: Option<String>,
    scope: Option<policy::Scope>,
    root_event: Option<i64>,
}

pub struct Error(anyhow::Error);
impl<E: Into<anyhow::Error>> From<E> for Error {
    fn from(e: E) -> Self {
        Self(e.into())
    }
}
impl IntoResponse for Error {
    fn into_response(self) -> Response {
        let msg = self.0.to_string();
        let status = match msg.as_str() {
            "Sign in required" => StatusCode::UNAUTHORIZED,
            _ if msg.starts_with("Access denied") => StatusCode::FORBIDDEN,
            "Not found" => StatusCode::NOT_FOUND,
            _ if self.0.downcast_ref::<sqlx::Error>().is_some() => StatusCode::CONFLICT,
            _ => StatusCode::BAD_REQUEST,
        };
        let message = if status == StatusCode::CONFLICT {
            eprintln!("Database request: {}", self.0);
            "The operation conflicts with existing data".to_string()
        } else {
            msg
        };
        (status, Json(json!({"error":message}))).into_response()
    }
}

pub type ApiResult = std::result::Result<Response, Error>;

/// Atomically replaces `path` with `bytes`, readable only by this user.
pub fn write_private(path: &std::path::Path, bytes: &[u8]) -> Result<()> {
    let parent = path.parent().context("Missing file parent")?;
    std::fs::create_dir_all(parent)?;
    let mut file = tempfile::NamedTempFile::new_in(parent)?;
    file.write_all(bytes)?;
    file.as_file().sync_all()?;
    file.persist(path)?;
    Ok(())
}

async fn rows(db: &PgPool, sql: &str, args: &[&str]) -> Result<Value> {
    let mut q = sqlx::query_scalar::<_, Value>(sql);
    for arg in args {
        q = q.bind(*arg);
    }
    Ok(Value::Array(q.fetch_all(db).await?))
}

async fn one(db: &PgPool, sql: &str, args: &[&str]) -> Result<Value> {
    let mut q = sqlx::query_scalar::<_, Value>(sql);
    for arg in args {
        q = q.bind(*arg);
    }
    q.fetch_optional(db)
        .await?
        .ok_or_else(|| anyhow::anyhow!("Not found"))
}

async fn execute(db: &PgPool, sql: &str, args: &[&str]) -> Result<()> {
    let mut q = sqlx::query(sql);
    for arg in args {
        q = q.bind(*arg);
    }
    q.execute(db).await?;
    Ok(())
}

fn admin(a: &Actor) -> Result<()> {
    if !(a.owner || a.admin)
        || (a.job.is_some() && a.scope.as_ref().is_none_or(|s| s.origin.is_empty()))
    {
        bail!("Access denied");
    }
    Ok(())
}

async fn mission(app: &App, a: &Actor, key: &str) -> Result<String> {
    let mid = key.trim_start_matches('#').split(':').next().unwrap_or("");
    let ok = sqlx::query_scalar::<_, bool>("SELECT can_read_context($1,$2,$3)")
        .bind(&a.uid)
        .bind(&a.run)
        .bind(mid)
        .fetch_one(&app.db)
        .await?;
    if !ok {
        bail!("Access denied");
    }
    Ok(mid.to_string())
}

async fn thread(app: &App, a: &Actor, data: &Value, write: bool) -> Result<Value> {
    let reference = data["thread"]
        .as_str()
        .or(data["mission"].as_str())
        .ok_or_else(|| anyhow::anyhow!("Missing thread or mission"))?;
    let raw = reference.trim_start_matches('#');
    let row = if raw.starts_with("th_") {
        one(
            &app.db,
            "SELECT to_jsonb(t)||jsonb_build_object('surface',m.kind,'private',m.private,'fixed_agent',m.agent) FROM threads t JOIN missions m ON m.id=t.mission WHERE t.id=$1",
            &[raw],
        )
        .await?
    } else if let Some((mid, title)) = raw.split_once(':') {
        one(&app.db,"SELECT to_jsonb(t)||jsonb_build_object('surface',m.kind,'private',m.private,'fixed_agent',m.agent) FROM threads t JOIN missions m ON m.id=t.mission WHERE mission=$1 AND lower(t.title)=lower($2) ORDER BY t.created LIMIT 1",&[mid,title]).await?
    } else {
        one(
            &app.db,
            "SELECT to_jsonb(t)||jsonb_build_object('surface',m.kind,'private',m.private,'fixed_agent',m.agent) FROM threads t JOIN missions m ON m.id=t.mission WHERE mission=$1 AND t.kind='main'",
            &[raw],
        )
        .await?
    };
    let thread_grant = if write { None } else { row["id"].as_str() };
    if !sqlx::query_scalar::<_, bool>("SELECT can_read_context($1,$2,$3,$4)")
        .bind(&a.uid)
        .bind(&a.run)
        .bind(field(&row, "mission")?)
        .bind(thread_grant)
        .fetch_one(&app.db)
        .await?
    {
        bail!("Access denied");
    }
    if write && row["surface"] != "mission" && row["creator"] != a.uid {
        bail!("Only the chat creator can contribute");
    }
    Ok(row)
}

async fn rpc(
    State(app): State<App>,
    Path(op): Path<String>,
    headers: HeaderMap,
    Json(mut data): Json<Value>,
) -> ApiResult {
    let a = auth::actor(&app, &headers).await?;
    policy::authorize(&app, &a, &op, &mut data).await?;
    let result = match op.as_str() {
        s if s.starts_with("access.") || s.starts_with("instructions.") => {
            policy::call(&app, &a, s, &data).await?
        }
        s if s.starts_with("routing.") => routing::call(&app, &a, s, &data).await?,
        s if s.starts_with("connection.") => connections::call(&app, &a, s, &data).await?,
        "models.list" => app.models.read().unwrap().clone(),
        "server.status" => {
            admin(&a)?;
            config::status()
        }
        "models.settings" => {
            admin(&a)?;
            let budget = data
                .get("loop_budget")
                .map(|b| {
                    b.as_i64()
                        .and_then(|n| i32::try_from(n).ok())
                        .filter(|n| *n > 0)
                        .ok_or_else(|| anyhow::anyhow!("Loop budget must be a positive integer"))
                })
                .transpose()?;
            let model = data
                .get("model")
                .map(|_| field(&data, "model"))
                .transpose()?;
            let row = if model.is_some() || budget.is_some() {
                sqlx::query("UPDATE model_settings SET small_model=coalesce($1,small_model),loop_budget=coalesce($2,loop_budget) RETURNING small_model,loop_budget")
                    .bind(model).bind(budget).fetch_one(&app.db).await?
            } else {
                sqlx::query("SELECT small_model,loop_budget FROM model_settings")
                    .fetch_one(&app.db)
                    .await?
            };
            json!({"model":row.get::<String,_>("small_model"),"loop_budget":row.get::<i32,_>("loop_budget"),"provider":app.harness.status()})
        }
        s if s.starts_with("secrets.") => secrets::call(&app, &a, s, &data).await?,
        s if s.starts_with("voice.") => voice::call(&app, &a, s, &data).await?,
        "resource.privacy" => access::privacy(&app, &a, &data).await?,
        "whoami" => {
            json!({"id":a.uid,"name":a.name,"owner":a.owner,"admin":a.admin,"run":a.run,"routine":a.routine})
        }
        "topic.list" | "topic.create" | "mission.list" | "mission.show" | "mission.create"
        | "mission.update" | "mission.fork" | "group.list" | "group.create" | "group.add"
        | "group.remove" | "member.list" | "member.add" | "member.remove" | "people.list"
        | "agent.list" | "agent.show" | "agent.create" | "agent.update" | "account.service"
        | "account.invite" | "token.create" | "token.list" | "token.revoke" => {
            catalog::call(&app, &a, &op, &data).await?
        }
        s if s.starts_with("status.") || s == "account.role" => {
            catalog::call(&app, &a, s, &data).await?
        }
        s if s.starts_with("skill.") => skills::call(&app, &a, s, &data).await?,
        s if s.starts_with("repo.") => git::call(&app, &a, s, &data).await?,
        s if s.starts_with("folder.") => folders::call(&app, &a, s, &data).await?,
        s if s.starts_with("hook.") => triggers::manage(&app, &a, s, &data).await?,
        s if s.starts_with("routine.") => routines::call(&app, &a, s, &data).await?,
        s if s.starts_with("inbox.") || s.starts_with("device.") => {
            notify::call(&app, &a, s, &data).await?
        }
        "search" => search::query(&app, &a, &data).await?,
        _ => chat::call(&app, &a, &op, &data).await?,
    };
    Ok((
        [(axum::http::header::CACHE_CONTROL, "no-store")],
        Json(result),
    )
        .into_response())
}

async fn live(State(app): State<App>, headers: HeaderMap) -> ApiResult {
    use axum::response::sse::{Event, KeepAlive, Sse};
    use tokio_stream::{StreamExt, wrappers::BroadcastStream};
    let a = auth::actor(&app, &headers).await?;
    if a.scope.is_some() || a.job.is_some() {
        return Err(anyhow::anyhow!("Access denied").into());
    }
    let mut stop = app.shutdown.clone();
    let stream = BroadcastStream::new(app.events.subscribe())
        .then(move |evt| {
            let app = app.clone();
            let a = a.clone();
            async move {
                let mid = evt.ok()?;
                mission(&app, &a, &mid).await.ok()?;
                Some(Ok::<_, std::convert::Infallible>(
                    Event::default().data(mid),
                ))
            }
        })
        .filter_map(|x| x);
    let stream = futures_util::StreamExt::take_until(stream, async move {
        let _ = stop.changed().await;
    });
    Ok(Sse::new(stream)
        .keep_alive(KeepAlive::default())
        .into_response())
}

pub async fn serve(harness: Arc<harness::Installed>) -> Result<()> {
    engine::check()?;
    let db = sqlx::postgres::PgPoolOptions::new()
        .max_connections(24)
        .connect(&std::env::var("DATABASE_URL")?)
        .await?;
    let mut coordination = db.acquire().await?;
    if !sqlx::query_scalar::<_, bool>("SELECT pg_try_advisory_lock(712737)")
        .fetch_one(&mut *coordination)
        .await?
    {
        bail!("Another Rally server is already running against this database");
    }
    let mut tx = db.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock(712734)")
        .execute(&mut *tx)
        .await?;
    sqlx::raw_sql(include_str!("schema.sql"))
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    let settings = config::get();
    let root = settings.data.clone();
    tokio::fs::create_dir_all(&root).await?;
    let (shutdown_tx, shutdown) = watch::channel(false);
    let model = std::env::var("RALLY_EMBEDDING_DIR")
        .ok()
        .map(|dir| model2vec_rs::model::StaticModel::from_pretrained(dir, None, Some(true), None))
        .transpose()?;
    let has_secrets: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM scoped_secrets UNION ALL SELECT 1 FROM git_connections UNION ALL SELECT 1 FROM voice_settings)",
    )
    .fetch_one(&db)
    .await?;
    write_private(
        &root.join("codex/runtime-config.toml"),
        harness.config.as_bytes(),
    )?;
    let app = App {
        secret_key: Arc::new(secrets::load_key(&root, has_secrets)?),
        harness,
        db,
        http: reqwest::Client::new(),
        root: root.canonicalize()?,
        base: settings.url.clone(),
        events: broadcast::channel(512).0,
        shutdown,
        git_grants: Default::default(),
        git_http: connections::client()?,
        git_lock: Default::default(),
        skill_lock: Default::default(),
        model,
        models: Arc::new(std::sync::RwLock::new(json!([]))),
        calls: Default::default(),
        host: Default::default(),
        environments: Default::default(),
    };
    voice::recover(&app).await?;
    folders::sync(&app).await?;
    let assets =
        PathBuf::from(std::env::var("RALLY_WEB_DIR").unwrap_or_else(|_| "web/dist".into()));
    let router = Router::new()
        .route("/health", get(|| async { "ok" }))
        .route("/auth/{op}", post(auth::endpoint))
        .route("/auth/oidc/start", get(auth::oidc_start))
        .route("/auth/oidc/callback", get(auth::oidc_callback))
        .route("/api/{op}", post(rpc))
        .route(
            "/api/dictation",
            post(dictation::transcribe).layer(DefaultBodyLimit::max(dictation::LIMIT)),
        )
        .route("/internal/codex/refresh", post(harness::codex::refresh))
        .route(
            "/internal/environments/{capability}",
            get(environments::connect),
        )
        .route(
            "/git/{scope}/{name}/{*operation}",
            get(connections::proxy).post(connections::proxy),
        )
        .route("/events", get(live))
        .route("/hooks/{id}", post(triggers::webhook))
        .fallback_service(
            ServeDir::new(&assets).fallback(ServeFile::new(assets.join("index.html"))),
        )
        .layer(DefaultBodyLimit::max(2 * 1024 * 1024))
        .with_state(app.clone());
    let address = &settings.listen;
    let listener = tokio::net::TcpListener::bind(address).await?;
    engine::build(&app).await?;
    let worker = tokio::spawn(runtime::supervise(app.clone()));
    let maintenance = tokio::spawn(routines::maintenance(app.clone()));
    let catalogue = tokio::spawn(runtime::catalogue(app.clone()));
    let watcher = tokio::spawn(config::watch(app.clone()));
    println!("Rally listening on {address}");
    axum::serve(listener, router)
        .with_graceful_shutdown(async move {
            let mut term =
                tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
                    .expect("signal handler");
            tokio::select! {_=term.recv()=>{},_=tokio::signal::ctrl_c()=>{}};
            let _ = shutdown_tx.send(true);
        })
        .await?;
    worker.await??;
    maintenance.await??;
    catalogue.await??;
    watcher.await??;
    Ok(())
}
