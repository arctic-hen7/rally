use super::*;
use super::{chat, engine, environments, git};
use anyhow::Context;
use rally_teams::{digest, secret};
use std::{
    collections::HashMap,
    path::Path,
    process::Stdio,
    sync::{
        Mutex as StdMutex, Weak,
        atomic::{AtomicBool, AtomicI64, AtomicUsize, Ordering},
    },
    time::{Duration, Instant},
};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    process::{Child, ChildStdin},
    sync::{mpsc, oneshot},
    task::{JoinHandle, JoinSet},
};

/// A running harness process and the line-delimited JSON-RPC channel to it.
///
/// A response reaches the caller that sent its request. Other messages reach the subscription
/// for the native thread or session they concern, or the catch-all subscription of a harness
/// that hosts a single conversation.
pub(super) struct Wire {
    app: App,
    input: Mutex<Option<ChildStdin>>,
    child: Mutex<Option<Child>>,
    next: AtomicI64,
    routes: Arc<StdMutex<Routes>>,
    lease: Lease,
    errors: Mutex<Option<JoinHandle<String>>>,
}

#[derive(Default)]
struct Routes {
    pending: HashMap<i64, Reply>,
    subscribers: HashMap<String, mpsc::UnboundedSender<Value>>,
    closed: bool,
}
impl Routes {
    fn subscriber(&self, key: &str) -> Option<mpsc::UnboundedSender<Value>> {
        self.subscribers
            .get(key)
            .or_else(|| self.subscribers.get(""))
            .cloned()
    }
}

enum Reply {
    Caller(oneshot::Sender<Value>),
    Route(String),
}

/// Messages about one native thread or session, until dropped.
pub(super) struct Subscription {
    routes: Arc<StdMutex<Routes>>,
    key: String,
    messages: mpsc::UnboundedReceiver<Value>,
}
impl Subscription {
    pub(super) async fn next(&mut self) -> Result<Value> {
        self.messages.recv().await.context("Harness disconnected")
    }
}
impl Drop for Subscription {
    fn drop(&mut self) {
        self.routes.lock().unwrap().subscribers.remove(&self.key);
    }
}

impl Wire {
    /// Starts `launch` for `worker`, with credentials prepared in the worker's harness home.
    pub(super) fn start(app: &App, worker: &engine::Worker, launch: Launch) -> Result<Arc<Self>> {
        let home = worker.home.context("Missing harness home")?;
        let lease = app.harness.prepare(app, home, launch.protocol)?;
        let env = [worker.env, &lease.env].concat();
        let args: Vec<&str> = launch.args.iter().map(String::as_str).collect();
        let worker = engine::Worker {
            env: &env,
            ..worker.clone()
        };
        let mut child = engine::command(app, &worker, &launch.program, &args)?
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true)
            .spawn()?;
        let stderr = child.stderr.take().unwrap();
        let errors = tokio::spawn(async move {
            let mut tail = String::new();
            let mut lines = BufReader::new(stderr).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                if !line.is_empty() {
                    tail = line.chars().take(640).collect();
                }
            }
            tail
        });
        let lines = BufReader::new(child.stdout.take().unwrap()).lines();
        let wire = Arc::new(Self {
            app: app.clone(),
            input: Mutex::new(child.stdin.take()),
            child: Mutex::new(Some(child)),
            next: AtomicI64::new(0),
            routes: Default::default(),
            lease,
            errors: Mutex::new(Some(errors)),
        });
        tokio::spawn(Self::read(
            Arc::downgrade(&wire),
            wire.routes.clone(),
            lines,
        ));
        Ok(wire)
    }
    /// Delivers the harness's messages until it disconnects.
    async fn read(
        wire: Weak<Self>,
        routes: Arc<StdMutex<Routes>>,
        mut lines: tokio::io::Lines<BufReader<tokio::process::ChildStdout>>,
    ) {
        while let Ok(Some(line)) = lines.next_line().await {
            let Ok(v) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            if v["method"] == "account/chatgptAuthTokens/refresh" {
                if let Some(wire) = wire.upgrade() {
                    tokio::spawn(async move { wire.refresh(&v).await });
                }
                continue;
            }
            let destination = {
                let mut routes = routes.lock().unwrap();
                if v.get("method").is_some() {
                    let p = &v["params"];
                    let key = p["threadId"].as_str().or(p["sessionId"].as_str());
                    routes.subscriber(key.unwrap_or(""))
                } else {
                    match v["id"].as_i64().and_then(|id| routes.pending.remove(&id)) {
                        Some(Reply::Caller(caller)) => {
                            let _ = caller.send(v);
                            continue;
                        }
                        Some(Reply::Route(key)) => routes.subscriber(&key),
                        None => None,
                    }
                }
            };
            match destination {
                Some(subscriber) => {
                    let _ = subscriber.send(v);
                }
                None if v.get("method").is_some() && v.get("id").is_some() => {
                    if let Some(wire) = wire.upgrade() {
                        let _ = wire.send(json!({"jsonrpc":"2.0","id":v["id"],"error":{"code":-32601,"message":"Unsupported Rally client request"}})).await;
                    }
                }
                None => {}
            }
        }
        let mut routes = routes.lock().unwrap();
        routes.closed = true;
        routes.pending.clear();
        routes.subscribers.clear();
    }
    pub(super) fn alive(&self) -> bool {
        !self.routes.lock().unwrap().closed
    }
    /// Receives messages about `key`, or every unrouted message when `key` is empty.
    pub(super) fn subscribe(&self, key: &str) -> Subscription {
        let (sender, messages) = mpsc::unbounded_channel();
        self.routes
            .lock()
            .unwrap()
            .subscribers
            .insert(key.to_owned(), sender);
        Subscription {
            routes: self.routes.clone(),
            key: key.to_owned(),
            messages,
        }
    }
    /// Stops the process and returns the last line it wrote to stderr.
    pub(super) async fn finish(&self, name: Option<&str>) -> String {
        self.input.lock().await.take();
        if let Some(child) = self.child.lock().await.take() {
            engine::finish(child, name).await;
        }
        match self.errors.lock().await.take() {
            Some(errors) => errors.await.unwrap_or_default(),
            None => String::new(),
        }
    }
    pub(super) async fn send(&self, data: Value) -> Result<()> {
        let mut line = serde_json::to_vec(&data)?;
        line.push(b'\n');
        let mut input = self.input.lock().await;
        let input = input.as_mut().context("Harness disconnected")?;
        input.write_all(&line).await?;
        input.flush().await?;
        Ok(())
    }
    async fn dispatch(&self, method: &str, params: Value, reply: Reply) -> Result<i64> {
        let id = self.next.fetch_add(1, Ordering::Relaxed) + 1;
        {
            let mut routes = self.routes.lock().unwrap();
            if routes.closed {
                bail!("Harness disconnected");
            }
            routes.pending.insert(id, reply);
        }
        self.send(json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}))
            .await?;
        Ok(id)
    }
    /// Sends a request whose response reaches the subscription for `route`.
    pub(super) async fn request(&self, method: &str, params: Value, route: &str) -> Result<i64> {
        self.dispatch(method, params, Reply::Route(route.to_owned()))
            .await
    }
    pub(super) async fn call(&self, method: &str, params: Value) -> Result<Value> {
        let (caller, reply) = oneshot::channel();
        self.dispatch(method, params, Reply::Caller(caller)).await?;
        let v = tokio::time::timeout(Duration::from_secs(75), reply)
            .await?
            .context("Harness disconnected")?;
        if let Some(e) = v.get("error") {
            bail!("Harness {method}: {e}");
        }
        Ok(v["result"].clone())
    }
    /// Renews the credentials held by the lease when the harness asks for them.
    async fn refresh(&self, message: &Value) {
        let reply = match self
            .app
            .harness
            .refresh(&self.app, &self.lease.ticket)
            .await
        {
            Ok(result) => json!({"id":message["id"],"result":result}),
            Err(e) => json!({"id":message["id"],"error":{"code":-32000,"message":e.to_string()}}),
        };
        if let Err(e) = self.send(reply).await {
            eprintln!("Harness credential refresh: {e:#}");
        }
    }
    /// Opens an app-server conversation, logging in when the lease carries credentials.
    pub(super) async fn initialize(&self) -> Result<()> {
        self.call("initialize",json!({"clientInfo":{"name":"rally","version":env!("CARGO_PKG_VERSION")},"capabilities":{"experimentalApi":true}})).await?;
        self.send(json!({"method":"initialized"})).await?;
        if let Some(login) = self.lease.login.clone() {
            self.call("account/login/start", login).await?;
        }
        Ok(())
    }
}

/// The installation's harness process, shared by every conversation and attached to each run's
/// environment in turn.
pub(super) struct Host {
    wire: Arc<Wire>,
    /// Native threads loaded in the harness, which stay loaded between runs.
    threads: StdMutex<std::collections::HashSet<String>>,
    /// Runs and prompts served. Each leaves an environment or thread that only a restart releases.
    served: AtomicUsize,
    /// Set when Rally restarts the harness, so the runs it cuts short resume.
    retired: AtomicBool,
    /// The harness settings it started with. Once they change, Rally restarts it like a worn one.
    provision: engine::Provision,
}

/// A run's native thread, ready for its turn.
struct Opened {
    native: String,
    forked: bool,
    /// The developer instructions the thread carries, if known.
    instructions: Option<String>,
    /// The final reply of an interrupted turn that had already completed.
    done: Option<String>,
}

const HOST: &str = "rally-harness";
/// The shared harness works apart from every run's agent work.
const HOST_ROLES: &[engine::Role] = &[engine::Role::Harness];
/// A harness without a separate environment runs inside the run's own worker.
const INSIDE_ROLES: &[engine::Role] = &[engine::Role::Agent, engine::Role::Harness];

/// The shared harness, started on first use and again whenever it has exited.
pub(super) async fn host(app: &App) -> Result<Arc<Host>> {
    let mut current = app.host.lock().await;
    if let Some(host) = current.as_ref().filter(|h| h.wire.alive()) {
        return Ok(host.clone());
    }
    if let Some(old) = current.take() {
        let tail = old.wire.finish(Some(HOST)).await;
        eprintln!(
            "{:#}",
            explained(anyhow::anyhow!("The shared harness exited"), tail)
        );
    }
    let home = shared_home(app);
    tokio::fs::create_dir_all(&home).await?;
    // Its own HOME keeps user-level skills and configuration out of every conversation
    let env = [(
        "HOME".to_owned(),
        engine::inside(&home, "/session").display().to_string(),
    )];
    let provision = engine::Provision::of(HOST_ROLES)?;
    let worker = engine::Worker {
        home: Some(&home),
        env: &env,
        name: Some(HOST),
        roles: HOST_ROLES,
        ..Default::default()
    };
    let wire = Wire::start(app, &worker, app.harness.session())?;
    if let Err(e) = wire.initialize().await {
        return Err(explained(e, wire.finish(Some(HOST)).await));
    }
    let host = Arc::new(Host {
        wire,
        threads: Default::default(),
        served: Default::default(),
        retired: Default::default(),
        provision,
    });
    *current = Some(host.clone());
    Ok(host)
}

/// Restarts the shared harness to shed what it accumulates, preferring a moment nothing uses it.
/// It restarts once idle after `harness.recycle` uses. Once it has served twice that, new runs
/// wait up to `harness.drain` for in-flight ones, then it restarts anyway and they resume.
#[derive(Default)]
struct Recycling {
    draining: Option<Instant>,
}

impl Recycling {
    /// Restarts a worn harness if it can, and returns whether new runs should wait meanwhile.
    async fn check(&mut self, app: &App) -> bool {
        // A drain lasts only while each check continues it
        let since = self.draining.take();
        let settings = config::get();
        let (after, drain) = (
            settings.harness.recycle,
            Duration::from_secs(settings.harness.drain),
        );
        let mut current = app.host.lock().await;
        let Some(host) = current.as_ref() else {
            return false;
        };
        let served = host.served.load(Ordering::Relaxed);
        // Every user holds a clone, taken under this lock, so the slot's own reference means idle
        let idle = Arc::strong_count(host) == 1;
        // Changed settings apply before new runs start, so they wait as for an overdue restart
        let changed = engine::Provision::of(HOST_ROLES).is_ok_and(|p| p != host.provision);
        if !changed && (served < after || !idle && served < 2 * after) {
            return false;
        }
        if !idle {
            let since = since.unwrap_or_else(Instant::now);
            if since.elapsed() < drain {
                self.draining = Some(since);
                return true;
            }
        }
        let host = current.take().unwrap();
        host.retired.store(true, Ordering::Relaxed);
        if changed {
            eprintln!("Restarting the shared harness to apply its changed settings");
        } else {
            eprintln!("Restarting the shared harness after {served} runs and prompts");
        }
        // The lock stays held until it exits, so two processes never share its home
        host.wire.finish(Some(HOST)).await;
        false
    }
}

/// A run cut short by a harness restart, which resumes once the harness is back.
#[derive(Debug)]
struct Interrupted;

impl std::fmt::Display for Interrupted {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        f.write_str("The harness restarted during this run")
    }
}

impl std::error::Error for Interrupted {}

fn shared_home(app: &App) -> PathBuf {
    app.root.join("codex/home")
}

/// Where the shared harness sees a path in its home.
fn visible(app: &App, path: &Path) -> Result<String> {
    let home = shared_home(app);
    let relative = path.strip_prefix(&home)?;
    Ok(engine::inside(&home, "/session")
        .join(relative)
        .display()
        .to_string())
}

/// The harness home holding a session's native history.
pub(super) fn home(app: &App, session: &str) -> PathBuf {
    match app.harness.environment() {
        Some(_) => shared_home(app),
        None => app.root.join("sessions").join(session),
    }
}

/// Locates a session's rollout, recorded relative to its harness home. A shared harness adopts
/// rollouts that earlier versions kept in a home for each session.
pub(super) async fn rollout(app: &App, session: &str, relative: &str) -> Result<PathBuf> {
    let path = home(app, session).join(relative);
    let own = app.root.join("sessions").join(session).join(relative);
    if !tokio::fs::try_exists(&path).await? && tokio::fs::try_exists(&own).await? {
        tokio::fs::create_dir_all(path.parent().context("Missing rollout directory")?).await?;
        tokio::fs::copy(&own, &path).await?;
    }
    Ok(path)
}

impl Host {
    pub(super) async fn call(&self, method: &str, params: Value) -> Result<Value> {
        self.wire.call(method, params).await
    }
    /// Opens a run's native thread in its environment, loading it if the harness hasn't.
    async fn open(
        &self,
        app: &App,
        r: &Value,
        resuming: bool,
        environment: &environments::Registration,
        cwd: &str,
    ) -> Result<Opened> {
        let session = field(r, "session")?;
        let instructions = opt(r, "instructions");
        let native = r["native"].as_str();
        let mut carried = r["thread_instructions"].as_str().map(str::to_owned);
        self.served.fetch_add(1, Ordering::Relaxed);
        self.call(
            "environment/add",
            json!({"environmentId":environment.id,"execServerUrl":environment.url}),
        )
        .await?;
        if let Some(native) = native
            && self.threads.lock().unwrap().contains(native)
        {
            return Ok(Opened {
                native: native.into(),
                forked: false,
                instructions: carried,
                done: None,
            });
        }
        let sandbox = if engine::local() {
            "workspace-write"
        } else {
            "danger-full-access"
        };
        let mut params = json!({"cwd":cwd,"model":field(r, "model")?,"approvalPolicy":"never","sandbox":sandbox});
        // Resuming and forking keep a thread's developer instructions, so only a new one takes them
        let fork = match (native, r["fork_path"].as_str()) {
            (None, Some(snapshot)) => {
                let mut fork = params.clone();
                fork["threadId"] = json!("");
                fork["path"] = json!(visible(app, &rollout(app, session, snapshot).await?)?);
                fork["excludeTurns"] = json!(true);
                self.call("thread/fork", fork)
                    .await
                    .inspect_err(|e| eprintln!("Native session fork unavailable: {e}"))
                    .ok()
            }
            _ => None,
        };
        let forked = fork.is_some();
        let start = if let Some(native) = native {
            params["threadId"] = json!(native);
            params["excludeTurns"] = json!(!resuming);
            if let Some(relative) = r["rollout"].as_str() {
                params["path"] = json!(visible(app, &rollout(app, session, relative).await?)?);
            }
            self.call("thread/resume", params).await?
        } else if let Some(reply) = fork {
            carried = None;
            reply
        } else {
            params["environments"] = json!([{"environmentId":environment.id,"cwd":cwd}]);
            params["developerInstructions"] = json!(instructions);
            carried = Some(instructions.into());
            self.call("thread/start", params).await?
        };
        if let Some(path) = start["thread"]["path"].as_str()
            && let Ok(relative) = Path::new(path).strip_prefix(visible(app, &shared_home(app))?)
            && relative.starts_with("sessions")
        {
            execute(
                &app.db,
                "UPDATE sessions SET rollout=$2 WHERE id=$1",
                &[session, &relative.to_string_lossy()],
            )
            .await?;
        }
        let native = field(&start["thread"], "id")?.to_string();
        self.threads.lock().unwrap().insert(native.clone());
        let done = resuming
            .then(|| {
                start["thread"]["turns"]
                    .as_array()?
                    .iter()
                    .find(|t| t["id"] == r["native_turn"] && t["status"] == "completed")
            })
            .flatten()
            .map(|old| {
                old["items"]
                    .as_array()
                    .and_then(|items| items.iter().rev().find(|i| i["type"] == "agentMessage"))
                    .map(|i| opt(i, "text").to_owned())
                    .unwrap_or_default()
            });
        Ok(Opened {
            native,
            forked,
            instructions: carried,
            done,
        })
    }
    /// Answers one prompt on `model` in a throwaway thread without tools.
    async fn ask(&self, model: &str, prompt: &str) -> Result<String> {
        self.served.fetch_add(1, Ordering::Relaxed);
        let start = self
            .call(
                "thread/start",
                json!({"model":model,"ephemeral":true,"environments":[],"approvalPolicy":"never","sandbox":"read-only"}),
            )
            .await?;
        let thread = field(&start["thread"], "id")?.to_owned();
        let mut events = self.wire.subscribe(&thread);
        let answered = tokio::time::timeout(Duration::from_secs(120), async {
            self.call(
                "turn/start",
                json!({"threadId":thread,"input":[{"type":"text","text":prompt}]}),
            )
            .await?;
            let mut answer = String::new();
            loop {
                let v = events.next().await?;
                let p = &v["params"];
                match opt(&v, "method") {
                    "item/completed" if p["item"]["type"] == "agentMessage" => {
                        answer = opt(&p["item"], "text").to_owned();
                    }
                    "turn/completed" if p["turn"]["status"] == "completed" => {
                        return Ok(answer.trim().to_owned());
                    }
                    "turn/completed" => bail!("Harness turn ended: {}", p["turn"]["error"]),
                    _ => {}
                }
            }
        })
        .await;
        let _ = self
            .call("thread/unsubscribe", json!({"threadId":thread}))
            .await;
        answered?
    }
}

pub async fn summary(app: &App, root: &Path, prompt: &str) -> Result<String> {
    let mid = root
        .file_name()
        .and_then(|s| s.to_str())
        .context("Missing mission directory")?;
    let secrets = super::secrets::environment(app, mid, None).await?;
    small_model(app, root, prompt, secrets).await
}

pub async fn small_model(
    app: &App,
    root: &Path,
    prompt: &str,
    variables: Vec<(String, String)>,
) -> Result<String> {
    let model: String = sqlx::query_scalar("SELECT small_model FROM model_settings")
        .fetch_one(&app.db)
        .await?;
    if app.harness.environment().is_some() {
        return host(app).await?.ask(&model, prompt).await;
    }
    let home = tempfile::TempDir::new_in(&app.root)?;
    let launch = app.harness.prompt(&model, prompt);
    let lease = app.harness.prepare(app, home.path(), launch.protocol)?;
    let mut env = variables;
    env.extend(lease.env.clone());
    let args: Vec<&str> = launch.args.iter().map(String::as_str).collect();
    let worker = engine::Worker {
        workspace: Some(root),
        home: Some(home.path()),
        env: &env,
        roles: INSIDE_ROLES,
        ..Default::default()
    };
    engine::output(engine::command(app, &worker, &launch.program, &args)?).await
}

/// Refresh the harness's model catalogue now and then, so pickers read a warm cache
pub async fn catalogue(app: App) -> Result<()> {
    let mut shutdown = app.shutdown.clone();
    loop {
        tokio::select! {
            listed = app.harness.catalogue(&app) => match listed {
                Ok(Some(models)) => *app.models.write().unwrap() = models,
                Ok(None) => return Ok(()),
                Err(e) => eprintln!("Could not refresh the model catalogue: {e:#}"),
            },
            _ = shutdown.changed() => return Ok(()),
        }
        tokio::select! {
            _ = tokio::time::sleep(Duration::from_secs(30 * 60)) => {}
            _ = shutdown.changed() => return Ok(()),
        }
    }
}

pub async fn supervise(app: App) -> Result<()> {
    execute(
        &app.db,
        "UPDATE runs SET status='interrupted',token_digest=NULL WHERE status='working'",
        &[],
    )
    .await?;
    execute(
        &app.db,
        "UPDATE runs SET status='stopped',token_digest=NULL WHERE status='stopping'",
        &[],
    )
    .await?;
    execute(
        &app.db,
        "UPDATE runs SET status='queued' WHERE status='continuing'",
        &[],
    )
    .await?;
    let mut tasks = JoinSet::new();
    let mut stop = app.shutdown.clone();
    // Queue changes notify on commit; the slow tick only covers a lost listener connection
    let mut changes = sqlx::postgres::PgListener::connect_with(&app.db).await?;
    changes.listen("rally_runs").await?;
    let mut fallback = tokio::time::interval(Duration::from_secs(2));
    let mut recycling = Recycling::default();
    loop {
        tokio::select! {
            _=stop.changed()=>break,
            woken=changes.recv()=>if let Err(e)=woken{eprintln!("Run queue listener: {e}");},
            _=fallback.tick()=>{}
            Some(result)=tasks.join_next(),if !tasks.is_empty()=>{if let Err(e)=result{eprintln!("Worker failed: {e}");}}
        }
        sqlx::query("WITH ready AS (SELECT DISTINCT ON (session) id,session FROM runs w WHERE status='waiting' AND NOT EXISTS(SELECT 1 FROM runs active WHERE active.session=w.session AND active.status IN ('queued','working','interrupted','stopping','continuing')) ORDER BY session,created,id) UPDATE runs r SET status='queued' FROM ready WHERE r.id=ready.id").execute(&app.db).await?;
        // New runs stay queued while a worn harness drains, and start in the restarted one
        let draining = recycling.check(&app).await;
        while !draining && tasks.len() < config::get().runtime.workers {
            let token = secret();
            let row=sqlx::query("WITH picked AS (SELECT id,status FROM runs WHERE status IN ('queued','interrupted') ORDER BY created LIMIT 1 FOR UPDATE SKIP LOCKED) UPDATE runs r SET status='working',instructions=(SELECT a.instructions FROM agents a JOIN sessions s ON s.agent=a.id WHERE s.id=r.session),token_digest=$1,started=coalesce(started,now()),updated=now() FROM picked p WHERE r.id=p.id RETURNING r.id,p.status").bind(digest(&token)).fetch_optional(&app.db).await?;
            let Some(row) = row else { break };
            let app = app.clone();
            let rid: String = row.get("id");
            let resume = row.get::<String, _>("status") == "interrupted";
            tasks.spawn(async move{
                let outcome=drive(&app,&rid,&token,resume).await;
                let _ = execute(&app.db, "UPDATE runs SET status='queued' WHERE id=$1 AND status='continuing'", &[&rid]).await;
                let interrupted=*app.shutdown.borrow()||outcome.as_ref().is_err_and(|e|e.is::<Interrupted>());
                if interrupted{let _=execute(&app.db,"UPDATE runs SET status='interrupted',token_digest=NULL WHERE id=$1 AND status='working'",&[&rid]).await;}
                else if let Err(e)=outcome{eprintln!("Run {rid}: {e:#}");let _=chat::finish(&app,&rid,"failed",&e.to_string()).await;}
                forget(&app,&rid).await;
            });
        }
    }
    while tasks.join_next().await.is_some() {}
    Ok(())
}

async fn drive(app: &App, rid: &str, token: &str, resuming: bool) -> Result<()> {
    let r=one(&app.db,"SELECT to_jsonb(r)||jsonb_build_object('native',s.native,'rollout',s.rollout,'thread_instructions',s.instructions,'thread',s.thread,'agent',s.agent,'mission',t.mission,'fork_path',s.fork_path,'surface',m.kind) FROM runs r JOIN sessions s ON s.id=r.session JOIN threads t ON t.id=s.thread JOIN missions m ON m.id=t.mission WHERE r.id=$1",&[rid]).await?;
    let mid = field(&r, "mission")?;
    let admitted: bool = sqlx::query_scalar(
        "SELECT can_chat($1,$2) AND EXISTS(SELECT 1 FROM members WHERE mission=$3 AND principal=$4)",
    ).bind(field(&r, "dispatcher")?).bind(field(&r, "thread")?).bind(mid).bind(field(&r, "agent")?).fetch_one(&app.db).await?;
    if !admitted {
        bail!("The dispatcher or agent no longer has access to this conversation");
    }
    let root = git::workspace(app, mid);
    tokio::fs::create_dir_all(&root).await?;
    let repos = git::sync_before_run(app, mid, rid).await?;
    if let Some(broken) = repos
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["status"]["state"] == "error" && r["status"]["head"].is_null())
    {
        bail!(
            "Repository {} could not be prepared: {}",
            broken["name"],
            broken["status"]["error"]
        );
    }
    let context = app.root.join("contexts").join(rid);
    tokio::fs::create_dir_all(&context).await?;
    // Harnesses discover skills in the workspace and load one only when its description fits the
    // task. The run's set is fixed when it starts, so an interrupted run keeps it.
    let skills = context.join("skills");
    if !tokio::fs::try_exists(&skills).await? {
        let bundle = super::skills::bundle(app, mid, field(&r, "agent")?).await?;
        let staged = context.join(id("skills"));
        rally_teams::materialize_skills(&staged, &bundle)?;
        tokio::fs::rename(staged, &skills).await?;
    }
    let mut env = super::secrets::environment(app, mid, Some(field(&r, "agent")?)).await?;
    let git = connections::Lease::new(
        app,
        connections::Scope::Run {
            mission: mid.into(),
            run: rid.into(),
        },
    );
    env.extend(routing::worker_env(app, &git, &repos).await?);
    env.extend([
        ("RALLY_URL".into(), config::get().worker_url().into()),
        ("RALLY_TOKEN".into(), token.into()),
        ("RALLY_MISSION".into(), mid.into()),
        ("RALLY_THREAD".into(), field(&r, "thread")?.into()),
        ("RALLY_RUN".into(), rid.into()),
    ]);
    let mut mounts = vec![
        engine::Mount::data(context.clone(), "/rally/context"),
        engine::Mount::data(skills, "/workspace/.agents/skills"),
    ];
    mounts.extend(workspace::mounts(app, mid).await?);
    let launch = app.harness.session();
    let protocol = launch.protocol;
    let mut shutdown = app.shutdown.clone();
    let finished = match app.harness.environment() {
        // The shared harness works in this run's own environment, which ends with the run
        Some(tools) => {
            let host = host(app).await?;
            let environment = environments::register(app, rid, tools, root.clone(), mounts, env);
            let attached = Some((host.as_ref(), &environment));
            let result = tokio::select! {
                r=conversation(app,&r,resuming,protocol,&host.wire,attached,&root,&context)=>r.map(Some),
                _=shutdown.changed()=>Ok(None)
            };
            result.map_err(|e| match host.retired.load(Ordering::Relaxed) {
                true => Interrupted.into(),
                false => e,
            })?
        }
        None => {
            let home = app.root.join("sessions").join(field(&r, "session")?);
            tokio::fs::create_dir_all(&home).await?;
            let name = format!("rally-{rid}");
            let worker = engine::Worker {
                workspace: Some(&root),
                home: Some(&home),
                mounts,
                env: &env,
                name: Some(&name),
                roles: INSIDE_ROLES,
            };
            let w = Wire::start(app, &worker, launch)?;
            let result = tokio::select! {
                r=conversation(app,&r,resuming,protocol,&w,None,&root,&context)=>r.map(Some),
                _=shutdown.changed()=>Ok(None)
            };
            let tail = w.finish(Some(&name)).await;
            result.map_err(|e| explained(e, tail))?
        }
    };
    if let Some((status, body)) = finished {
        chat::finish(app, rid, status, &body).await?;
    }
    Ok(())
}

/// Adds the last line a stopped harness wrote to stderr to `error`.
fn explained(error: anyhow::Error, tail: String) -> anyhow::Error {
    if tail.is_empty() {
        error
    } else {
        anyhow::anyhow!("{error:#} ({tail})")
    }
}

/// Removes a finished run's context, which only that run's environment mounts.
async fn forget(app: &App, rid: &str) {
    let finished = sqlx::query_scalar::<_, bool>(
        "SELECT status IN ('done','failed','stopped') FROM runs WHERE id=$1",
    )
    .bind(rid)
    .fetch_one(&app.db)
    .await;
    if finished.unwrap_or(false) {
        let _ = tokio::fs::remove_dir_all(app.root.join("contexts").join(rid)).await;
    }
}

fn acp_option<'a>(options: &'a Value, category: &str) -> Option<&'a Value> {
    options
        .as_array()?
        .iter()
        .find(|option| option["category"] == category)
}

async fn configure_acp_model(
    wire: &Wire,
    session: &str,
    mut settings: Value,
    model: &str,
    effort: &str,
) -> Result<()> {
    let mut variant_applies_effort = false;
    if let Some(option) = acp_option(&settings["configOptions"], "model") {
        if option["currentValue"] != model {
            let updated = wire
                .call(
                    "session/set_config_option",
                    json!({"sessionId":session,"configId":option["id"],"value":model}),
                )
                .await?;
            if updated["configOptions"].is_array() {
                settings["configOptions"] = updated["configOptions"].clone();
            }
        }
    } else {
        let models = &settings["models"];
        let current = opt(models, "currentModelId");
        let variant = format!("{model}[{effort}]");
        let mut ids = models["availableModels"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|entry| entry["modelId"].as_str());
        variant_applies_effort = current == variant || ids.clone().any(|id| id == variant);
        let target = if variant_applies_effort {
            &variant
        } else if current.split('[').next() == Some(model) {
            current
        } else {
            ids.find(|id| *id == model || id.split('[').next() == Some(model))
                .unwrap_or(model)
        };
        if current != target {
            wire.call(
                "session/set_model",
                json!({"sessionId":session,"modelId":target}),
            )
            .await?;
        }
    }
    if let Some(option) = acp_option(&settings["configOptions"], "thought_level") {
        if option["currentValue"] != effort {
            wire.call(
                "session/set_config_option",
                json!({"sessionId":session,"configId":option["id"],"value":effort}),
            )
            .await?;
        }
    } else if !variant_applies_effort && effort != "medium" {
        bail!("ACP adapter does not advertise reasoning effort {effort} for model {model}");
    }
    Ok(())
}

async fn conversation(
    app: &App,
    r: &Value,
    resuming: bool,
    protocol: Protocol,
    w: &Wire,
    attached: Option<(&Host, &environments::Registration)>,
    root: &Path,
    context: &Path,
) -> Result<(&'static str, String)> {
    let rid = field(r, "id")?;
    let session = field(r, "session")?;
    let mid = field(r, "mission")?;
    let model = field(r, "model")?;
    let effort = field(r, "effort")?;
    let cwd = engine::inside(root, "/workspace")
        .to_string_lossy()
        .into_owned();
    let files = engine::inside(context, "/rally/context")
        .display()
        .to_string();
    // The agent's own instructions; Rally's guidance reaches it as skills
    let instructions = opt(r, "instructions");
    let native = r["native"].as_str();
    let native_id;
    let mut forked = false;
    // Developer instructions are fixed when a native thread starts; later revisions follow as
    // trusted application context, which Codex records as developer messages
    let mut revised = false;
    let acp = protocol == Protocol::Acp;
    if acp {
        let init=w.call("initialize",json!({"protocolVersion":1,"clientCapabilities":{"elicitation":{"form":{}}},"clientInfo":{"name":"rally","version":env!("CARGO_PKG_VERSION")}})).await?;
        let params = json!({"cwd":cwd,"mcpServers":[],"systemPrompt":{"mode":"append","content":[{"type":"text","text":instructions}]}});
        let result = if let Some(native) = native {
            if init["agentCapabilities"]["loadSession"] != true {
                bail!("ACP adapter cannot load a persisted session");
            }
            let mut p = params;
            p["sessionId"] = json!(native);
            w.call("session/load", p).await?
        } else {
            w.call("session/new", params).await?
        };
        native_id = native
            .or(result["sessionId"].as_str())
            .context("ACP omitted the session ID")?
            .to_string();
        if !engine::local()
            && result["modes"]["availableModes"]
                .as_array()
                .is_some_and(|modes| modes.iter().any(|m| m["id"] == "agent-full-access"))
        {
            w.call(
                "session/set_mode",
                json!({"sessionId": native_id, "modeId": "agent-full-access"}),
            )
            .await?;
        }
        configure_acp_model(w, &native_id, result, model, effort).await?;
    } else {
        let (host, environment) =
            attached.context("Codex app-server runs in the shared harness")?;
        let opened = host.open(app, r, resuming, environment, &cwd).await?;
        if let Some(last) = opened.done {
            return Ok(("done", last));
        }
        native_id = opened.native;
        forked = opened.forked;
        revised = opened.instructions.as_deref() != Some(instructions);
    }
    // A shared harness routes messages by native thread; a dedicated one sends them all here
    let route = if attached.is_some() {
        native_id.clone()
    } else {
        String::new()
    };
    sqlx::query("UPDATE sessions SET native=$2,through_id=CASE WHEN $3 THEN greatest(through_id,fork_through) ELSE through_id END WHERE id=$1").bind(session).bind(&native_id).bind(forked).execute(&app.db).await?;
    let trigger = r["next_input"]
        .as_i64()
        .or(r["trigger"].as_i64())
        .context("Missing addressing message")?;
    let addressed = sqlx::query("SELECT author,body,links,native_reply FROM messages WHERE id=$1")
        .bind(trigger)
        .fetch_one(&app.db)
        .await?;
    let unseen=sqlx::query("SELECT m.id,m.author,m.body FROM messages m JOIN sessions s ON s.thread=m.thread WHERE s.id=$1 AND NOT m.silent AND m.source!='event' AND m.id>s.through_id AND m.id<$2 AND NOT(m.id=ANY(s.delivered)) ORDER BY m.id").bind(session).bind(trigger).fetch_all(&app.db).await?;
    let mut history = String::new();
    let mut delivered = vec![trigger];
    for m in unseen {
        history += &format!(
            "\n### {}\n{}\n",
            m.get::<String, _>("author"),
            m.get::<String, _>("body")
        );
        delivered.push(m.get("id"));
    }
    if history.chars().count() > 100000 {
        tokio::fs::write(context.join("history.md"), history).await?;
        history = format!("Read preceding thread history from {files}/history.md.");
    }
    let was_delivered: bool =
        sqlx::query_scalar("SELECT $2<=through_id OR $2=ANY(delivered) FROM sessions WHERE id=$1")
            .bind(session)
            .bind(trigger)
            .fetch_one(&app.db)
            .await?;
    let prompt = if resuming && was_delivered {
        "We got interrupted, continue".to_string()
    } else {
        // ACP adapters may only accept instructions as part of the session prompt
        let prefix = if acp && !instructions.is_empty() {
            format!("{instructions}\n\n")
        } else {
            String::new()
        };
        format!(
            "{prefix}{history}\n\n### Addressed by {}\n{}\nReferences: {}",
            addressed.get::<String, _>("author"),
            input_text(&addressed),
            addressed.get::<Value, _>("links")
        )
    };
    let mut events = w.subscribe(&route);
    let turn;
    let mut prompt_id = 0;
    if acp {
        prompt_id = w
            .request(
                "session/prompt",
                json!({"sessionId":native_id,"prompt":[{"type":"text","text":prompt}]}),
                &route,
            )
            .await?;
        turn = String::new();
    } else {
        let result = w
            .call(
                "turn/start",
                json!({
                    "threadId":native_id,
                    "model":model,
                    "effort":effort,
                    "environments":attached.map(|(_, e)| json!([{"environmentId":e.id,"cwd":cwd}])),
                    "additionalContext":revised.then(|| json!({"rally_instructions":{"kind":"application","value":instructions}})),
                    "input":[{"type":"text","text":prompt}]
                }),
            )
            .await?;
        turn = field(&result["turn"], "id")?.to_string();
    }
    let mut tx = app.db.begin().await?;
    sqlx::query("UPDATE sessions SET through_id=greatest(through_id,$3),delivered=ARRAY(SELECT DISTINCT n FROM unnest(delivered || $2::bigint[]) n WHERE n>greatest(through_id,$3)) WHERE id=$1")
        .bind(session).bind(delivered).bind(trigger).execute(&mut *tx).await?;
    sqlx::query("UPDATE run_inputs SET sent=true WHERE run=$1 AND message=$2")
        .bind(rid)
        .bind(trigger)
        .execute(&mut *tx)
        .await?;
    sqlx::query("UPDATE runs SET native_turn=$2 WHERE id=$1")
        .bind(rid)
        .bind(&turn)
        .execute(&mut *tx)
        .await?;
    sqlx::query("UPDATE sessions SET instructions=$2 WHERE id=$1")
        .bind(session)
        .bind(instructions)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    let mut partial = if resuming {
        opt(r, "partial").to_string()
    } else {
        String::new()
    };
    let mut final_text = String::new();
    let mut tick = tokio::time::interval(Duration::from_millis(180));
    let mut dirty = false;
    let mut completed_steers = std::collections::HashSet::new();
    let mut steering = std::collections::HashMap::<i64, i64>::new();
    loop {
        tokio::select! {
            msg=events.next()=>{
                let v=msg?;let p=&v["params"];
                if let Some(request)=v["id"].as_i64().and_then(|i|steering.remove(&i)){
                    if let Some(e)=v.get("error"){
                        // The native turn may already have ended. Finish delivers the pending input on the next turn
                        eprintln!("Harness declined steering for {rid}: {e}");
                        completed_steers.insert(request);
                        continue;
                    }
                    sqlx::query("UPDATE run_inputs SET sent=true WHERE message=$1 AND run=$2").bind(request).bind(rid).execute(&app.db).await?;
                    sqlx::query("UPDATE sessions SET delivered=array_append(delivered,$2) WHERE id=$1").bind(session).bind(request).execute(&app.db).await?;
                }
                if acp && v["id"]==prompt_id && v.get("method").is_none(){
                    if let Some(e)=v.get("error"){bail!("ACP prompt failed: {e}");}
                    final_text=partial.clone();break;
                }
                let quiet=partial.is_empty();
                match opt(&v,"method"){
                    "item/agentMessage/delta"=>{partial.push_str(opt(p,"delta"));dirty=true;}
                    "thread/compacted"|"item/completed" if v["method"]=="thread/compacted" || p["item"]["type"]=="contextCompaction"=>{
                        chat::record_work(app,rid,"Context compacted",&format!("compaction:{turn}"),"event").await?;
                    }
                    "item/completed" if p["item"]["type"]=="agentMessage"=>{
                        let item=&p["item"];let text=opt(item,"text");
                        if !text.is_empty(){chat::record_work(app,rid,text,opt(item,"id"),"agent").await?;final_text=text.into();partial.push('\n');dirty=true;}
                        if item["questions"].is_array(){question(app,rid,Value::Null,item["questions"].clone(),false,opt(item,"id")).await?;}
                    }
                    "session/update" if p["update"]["sessionUpdate"]=="agent_message_chunk"=>{partial.push_str(opt(&p["update"]["content"],"text"));dirty=true;}
                    "turn/completed"=>{if p["turn"]["status"]!="completed"{bail!("Harness turn ended: {}",p["turn"]["error"]);}break;}
                    "item/tool/requestUserInput"|"elicitation/create"=>{
                        question(app,rid,v["id"].clone(),p.clone(),p["isBlocking"].as_bool().unwrap_or(true),"").await?;
                    }
                    "session/request_permission"=>{
                        let allow=p["options"].as_array().and_then(|v|v.iter().find(|o|opt(o,"kind").starts_with("allow"))).and_then(|o|o.get("optionId"));
                        let outcome=allow.map(|id|json!({"outcome":"selected","optionId":id})).unwrap_or(json!({"outcome":"cancelled"}));
                        w.send(json!({"jsonrpc":"2.0","id":v["id"],"result":{"outcome":outcome}})).await?;
                    }
                    _ if v.get("method").is_some() && v.get("id").is_some()=>{w.send(json!({"jsonrpc":"2.0","id":v["id"],"error":{"code":-32601,"message":"Unsupported Rally client request"}})).await?;}
                    _=>{}
                }
                // Show the reply as soon as it starts rather than on the next tick
                if quiet && !partial.is_empty(){publish(app,rid,mid,&partial).await?;dirty=false;}
            }
            _=tick.tick()=>{
                if dirty{
                    publish(app,rid,mid,&partial).await?;dirty=false;
                }
                let state:String=sqlx::query_scalar("SELECT status FROM runs WHERE id=$1").bind(rid).fetch_one(&app.db).await?;
                if state=="stopping"{protocol.interrupt(w,&route,&native_id,&turn).await;return Ok(("stopped", String::new()));}
                for input in sqlx::query("SELECT m.id,m.author,m.body,m.native_reply FROM run_inputs i JOIN messages m ON m.id=i.message WHERE i.run=$1 AND NOT i.sent ORDER BY i.id").bind(rid).fetch_all(&app.db).await?{
                    let id:i64=input.get("id");if completed_steers.contains(&id) || steering.values().any(|v|*v==id){continue;}
                    let text=format!("{} steers: {}",input.get::<String,_>("author"),input_text(&input));
                    let key=protocol.steer(w,&route,&native_id,&turn,&text).await?;
                    steering.insert(key,id);
                }
                for q in sqlx::query("SELECT id,request,answer FROM questions WHERE run=$1 AND answer IS NOT NULL AND NOT sent").bind(rid).fetch_all(&app.db).await?{
                    let request:Value=q.get("request");let answer:Value=q.get("answer");
                    if request.is_null(){protocol.steer(w,&route,&native_id,&turn,&format!("Answer to the queued question: {answer}")).await?;}
                    else {let result=protocol.answer(answer);
                        w.send(json!({"jsonrpc":"2.0","id":request,"result":result})).await?;}
                    execute(&app.db,"UPDATE questions SET sent=true WHERE id=$1",&[q.get("id")]).await?;
                }
            }
        }
    }
    execute(
        &app.db,
        "UPDATE runs SET partial=$2 WHERE id=$1",
        &[rid, &partial],
    )
    .await?;
    if acp {
        chat::record_work(app, rid, &final_text, &format!("acp:{trigger}"), "agent").await?;
    }
    if final_text.is_empty() {
        final_text = partial.trim().to_owned();
    }
    Ok(("done", final_text))
}

/// Saves a run's streamed reply and tells watchers of its mission.
async fn publish(app: &App, rid: &str, mid: &str, partial: &str) -> Result<()> {
    execute(
        &app.db,
        "UPDATE runs SET partial=$2,updated=now() WHERE id=$1",
        &[rid, partial],
    )
    .await?;
    let _ = app.events.send(mid.into());
    Ok(())
}

fn input_text(message: &sqlx::postgres::PgRow) -> String {
    let body: String = message.get("body");
    match message.get::<Option<Value>, _>("native_reply") {
        Some(replies) => format!(
            "{body}\n<send_user_message_question_reply>{replies}</send_user_message_question_reply>"
        ),
        None => body,
    }
}

impl Protocol {
    /// Adds input to the turn in progress, answered on `route`.
    async fn steer(
        self,
        w: &Wire,
        route: &str,
        native: &str,
        turn: &str,
        text: &str,
    ) -> Result<i64> {
        if self == Protocol::Acp {
            w.request("_session/steering",json!({"sessionId":native,"prompt":[{"type":"text","text":text}],"_meta":{"steering":{"idleBehavior":"promptRequired"}}}),route).await
        } else {
            w.request(
                "turn/steer",
                json!({"threadId":native,"expectedTurnId":turn,"input":[{"type":"text","text":text}]}),
                route,
            )
            .await
        }
    }
    /// Stops the turn in progress; a shared harness otherwise keeps working on it.
    async fn interrupt(self, w: &Wire, route: &str, native: &str, turn: &str) {
        let sent = if self == Protocol::Acp {
            w.send(json!({"jsonrpc":"2.0","method":"session/cancel","params":{"sessionId":native}}))
                .await
        } else {
            w.request(
                "turn/interrupt",
                json!({"threadId":native,"turnId":turn}),
                route,
            )
            .await
            .map(drop)
        };
        if let Err(e) = sent {
            eprintln!("Harness interrupt for {native}: {e:#}");
        }
    }
    /// The reply to a harness request for user input.
    fn answer(self, answer: Value) -> Value {
        if self == Protocol::Acp {
            json!({"action":"accept","content":answer})
        } else {
            json!({"answers":answer})
        }
    }
}
async fn question(
    app: &App,
    rid: &str,
    request: Value,
    prompt: Value,
    blocking: bool,
    key: &str,
) -> Result<()> {
    let mut tx = app.db.begin().await?;
    let qid = format!(
        "{rid}-{}",
        if key.is_empty() {
            request.to_string()
        } else {
            key.to_string()
        }
    );
    let wrote=sqlx::query("INSERT INTO questions(id,run,request,prompt,blocking) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING").bind(&qid).bind(rid).bind(request).bind(&prompt).bind(blocking).execute(&mut *tx).await?.rows_affected();
    if wrote > 0 {
        sqlx::query("INSERT INTO messages(thread,author,actor,source,body,origin_key) SELECT r.working_thread,a.name,a.id,'agent',$2,$3 FROM runs r JOIN sessions s ON s.id=r.session JOIN agents a ON a.id=s.agent WHERE r.id=$1 AND r.working_thread IS NOT NULL ON CONFLICT DO NOTHING")
            .bind(rid).bind(chat::question_text(&prompt)).bind(format!("question:{qid}")).execute(&mut *tx).await?;
        let r=sqlx::query("SELECT r.dispatcher,s.thread FROM runs r JOIN sessions s ON s.id=r.session WHERE r.id=$1").bind(rid).fetch_one(&mut *tx).await?;
        chat::notify(
            &mut tx,
            r.get("dispatcher"),
            r.get("thread"),
            None,
            Some(rid),
            "question",
            "Your agent has a question",
        )
        .await?;
    }
    tx.commit().await?;
    Ok(())
}
