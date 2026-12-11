//! Execution environments that a shared harness reaches through Rally.
//!
//! A run registers how its tools run: its workspace, mounts and environment. The harness connects
//! to the registration's URL, which starts that run's worker and relays the WebSocket to the
//! worker's standard streams. Ending the registration stops the worker, so each run keeps its own
//! process and credentials while the harness serves every conversation.

use super::*;
use axum::extract::Request;
use futures_util::{SinkExt, StreamExt};
use std::{collections::HashMap, process::Stdio, sync::Mutex as StdMutex};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio_tungstenite::{
    WebSocketStream,
    tungstenite::{Message, handshake::derive_accept_key, protocol::Role},
};

/// Registered environments by the digest of their URL's capability.
pub type Registry = Arc<StdMutex<HashMap<String, Arc<Environment>>>>;

/// How a run's tools execute.
pub struct Environment {
    pub launch: Launch,
    pub workspace: PathBuf,
    pub mounts: Vec<engine::Mount>,
    pub env: Vec<(String, String)>,
    pub name: String,
    /// Bumped for each connection so an older one hands over, and maxed when the run ends.
    generation: watch::Sender<u64>,
}

/// A registered environment, withdrawn and stopped when dropped.
pub struct Registration {
    registry: Registry,
    digest: String,
    environment: Arc<Environment>,
    /// Identifies the environment to the harness.
    pub id: String,
    /// Where the harness connects, carrying the capability in its path.
    pub url: String,
}
impl Drop for Registration {
    fn drop(&mut self) {
        self.registry.lock().unwrap().remove(&self.digest);
        self.environment.generation.send_replace(u64::MAX);
    }
}

pub fn register(
    app: &App,
    run: &str,
    launch: Launch,
    workspace: PathBuf,
    mounts: Vec<engine::Mount>,
    env: Vec<(String, String)>,
) -> Registration {
    let capability = rally_teams::secret();
    let digest = rally_teams::digest(&capability);
    let environment = Arc::new(Environment {
        launch,
        workspace,
        mounts,
        env,
        name: format!("rally-{run}"),
        generation: watch::channel(0).0,
    });
    app.environments
        .lock()
        .unwrap()
        .insert(digest.clone(), environment.clone());
    // Plain WebSockets suffice: the capability travels only between Rally and its harness
    let base = config::get().worker_url().replacen("http", "ws", 1);
    Registration {
        registry: app.environments.clone(),
        id: format!("{run}:{}", &digest[..8]),
        url: format!(
            "{}/internal/environments/{capability}",
            base.trim_end_matches('/')
        ),
        digest,
        environment,
    }
}

/// Accepts the harness's WebSocket for a registered environment.
pub async fn connect(
    State(app): State<App>,
    Path(capability): Path<String>,
    mut request: Request,
) -> Response {
    let environment = app
        .environments
        .lock()
        .unwrap()
        .get(&rally_teams::digest(&capability))
        .cloned();
    let Some(environment) = environment else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let Some(key) = request.headers().get("sec-websocket-key").cloned() else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    let upgrade = hyper::upgrade::on(&mut request);
    tokio::spawn(async move {
        match upgrade.await {
            Ok(upgraded) => {
                let io = hyper_util::rt::TokioIo::new(upgraded);
                let socket = WebSocketStream::from_raw_socket(io, Role::Server, None).await;
                if let Err(e) = relay(&app, &environment, socket).await {
                    eprintln!("Environment {}: {e:#}", environment.name);
                }
            }
            Err(e) => eprintln!("Environment {}: {e}", environment.name),
        }
    });
    Response::builder()
        .status(StatusCode::SWITCHING_PROTOCOLS)
        .header("connection", "upgrade")
        .header("upgrade", "websocket")
        .header("sec-websocket-accept", derive_accept_key(key.as_bytes()))
        .body(axum::body::Body::empty())
        .unwrap()
}

/// Starts the environment's worker and relays messages until either side ends or the run does.
async fn relay<S>(app: &App, environment: &Environment, socket: WebSocketStream<S>) -> Result<()>
where
    S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin,
{
    let mut ended = environment.generation.subscribe();
    environment
        .generation
        .send_modify(|g| *g = g.saturating_add(1));
    let generation = *ended.borrow_and_update();
    if generation == u64::MAX {
        return Ok(());
    }
    let worker = engine::Worker {
        workspace: Some(&environment.workspace),
        mounts: environment.mounts.clone(),
        env: &environment.env,
        name: Some(&environment.name),
        roles: &[engine::Role::Agent],
        ..Default::default()
    };
    let args: Vec<&str> = environment.launch.args.iter().map(String::as_str).collect();
    let mut child = engine::command(app, &worker, &environment.launch.program, &args)?
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()?;
    let mut input = child.stdin.take().context("Missing worker input")?;
    let mut output = BufReader::new(child.stdout.take().context("Missing worker output")?).lines();
    let (mut sink, mut stream) = socket.split();
    let outcome: Result<()> = async {
        loop {
            tokio::select! {
                message = stream.next() => match message {
                    Some(Ok(Message::Text(text))) => input.write_all(format!("{}\n", text.as_str().trim_end()).as_bytes()).await?,
                    Some(Ok(Message::Binary(bytes))) => input.write_all(&[bytes.trim_ascii_end(), b"\n"].concat()).await?,
                    Some(Ok(Message::Close(_))) | None => return Ok(()),
                    Some(Ok(_)) => {}
                    Some(Err(e)) => return Err(e.into()),
                },
                line = output.next_line() => match line? {
                    Some(line) => sink.send(Message::Text(line.into())).await?,
                    None => return Ok(()),
                },
                _ = ended.changed() => if *ended.borrow_and_update() != generation { return Ok(()) },
            }
        }
    }
    .await;
    let _ = sink.close().await;
    drop(input);
    engine::finish(child, Some(&environment.name)).await;
    outcome
}
