//! Live voice conversations with an agent, through a configurable realtime voice provider.

use super::*;
use std::{
    collections::{HashMap, HashSet},
    future::Future,
    sync::Mutex as StdMutex,
    time::Duration,
};
use tokio::{sync::oneshot, time::Instant};

/// A full-duplex voice model that hands work to a Rally agent.
pub trait RealtimeProvider: Send + Sync {
    type Call: RealtimeCall;
    /// Starts a call from the browser's WebRTC offer, returning its answer.
    fn open(
        &self,
        app: &App,
        setup: CallSetup<'_>,
    ) -> impl Future<Output = Result<(String, Self::Call)>> + Send;
}

/// Rally's own connection to a call in progress.
pub trait RealtimeCall: Send + 'static {
    /// The next event, or `None` once the call has ended.
    fn next(&mut self) -> impl Future<Output = Result<Option<CallEvent>>> + Send;
    /// Lets the voice model know work has started, without it speaking.
    fn acknowledge(&mut self, delegation: &str) -> impl Future<Output = Result<()>> + Send;
    /// Gives the voice model something to say aloud.
    fn deliver(
        &mut self,
        delegation: Option<&str>,
        content: &str,
    ) -> impl Future<Output = Result<()>> + Send;
    fn close(&mut self) -> impl Future<Output = Result<()>> + Send;
}

pub struct CallSetup<'a> {
    pub offer: &'a str,
    pub instructions: String,
    pub history: Vec<Turn>,
}
pub struct Turn {
    pub role: Role,
    pub text: String,
}
pub enum Role {
    User,
    Assistant,
}
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Speaker {
    Person,
    Agent,
}
pub enum CallEvent {
    /// More of what someone is saying, from this many milliseconds into the call.
    Speech(Speaker, String, u64),
    /// The voice model wants the agent to act on the conversation so far.
    Delegation(String),
    /// What was delivered for a delegation reached the voice model, this many milliseconds into the call.
    Delivered(String, u64),
}

/// The installation's realtime voice provider.
enum Provider {
    OpenAi { key: String },
}
impl Provider {
    const ID: [&str; 1] = ["openai"];
    async fn load(app: &App) -> Result<Option<Self>> {
        let Some((provider, mut credential)) = sqlx::query_as::<_, (String, Vec<u8>)>(
            "SELECT provider,credential FROM voice_settings",
        )
        .fetch_optional(&app.db)
        .await?
        else {
            return Ok(None);
        };
        let key = secrets::decrypt(app, "voice", &provider, &mut credential)?;
        match provider.as_str() {
            "openai" => Ok(Some(Self::OpenAi { key })),
            _ => Ok(None),
        }
    }
}

/// Calls this server is running, by ID, each with a way to end it.
pub type Calls = Arc<StdMutex<HashMap<String, oneshot::Sender<()>>>>;

const BUSY: &str = "('queued','waiting','working','interrupted','stopping','continuing')";

pub async fn call(app: &App, a: &Actor, op: &str, d: &Value) -> Result<Value> {
    match op {
        "voice.settings" => {
            if let Some(provider) = d.get("provider") {
                admin(a)?;
                match provider.as_str() {
                    None => {
                        execute(&app.db, "DELETE FROM voice_settings", &[]).await?;
                        let ending: Vec<_> = app.calls.lock().unwrap().drain().collect();
                        for (_, end) in ending {
                            let _ = end.send(());
                        }
                    }
                    Some(id) if Provider::ID.contains(&id) => {
                        let credential = secrets::encrypt(app, "voice", id, field(d, "key")?)?;
                        sqlx::query("INSERT INTO voice_settings(provider,credential) VALUES($1,$2) ON CONFLICT(singleton) DO UPDATE SET provider=excluded.provider,credential=excluded.credential")
                            .bind(id).bind(credential).execute(&app.db).await?;
                    }
                    Some(_) => bail!("Unknown voice provider"),
                }
            }
            let provider: Option<String> =
                sqlx::query_scalar("SELECT provider FROM voice_settings")
                    .fetch_optional(&app.db)
                    .await?;
            Ok(json!({"provider":provider,"dictation":app.harness.transcriber().is_ok()}))
        }
        "voice.start" => start(app, a, d).await,
        "voice.end" => {
            let call = field(d, "call")?;
            let owned: bool = sqlx::query_scalar(
                "SELECT EXISTS(SELECT 1 FROM voice_calls WHERE id=$1 AND person=$2)",
            )
            .bind(call)
            .bind(&a.uid)
            .fetch_one(&app.db)
            .await?;
            if !owned {
                bail!("Not found");
            }
            let end = app.calls.lock().unwrap().remove(call);
            if let Some(end) = end {
                let _ = end.send(());
            }
            Ok(json!({}))
        }
        _ => bail!("Unknown operation {op}"),
    }
}

async fn start(app: &App, a: &Actor, d: &Value) -> Result<Value> {
    let provider = Provider::load(app)
        .await?
        .context("Live voice isn't set up for this organisation")?;
    let t = thread(app, a, d, true).await?;
    let tid = field(&t, "id")?;
    let agent = field(d, "agent")?;
    let call = id("call");
    let mut tx = app.db.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock(hashtext($1))")
        .bind(tid)
        .execute(&mut *tx)
        .await?;
    let row = sqlx::query(&format!("SELECT a.name,a.instructions,EXISTS(SELECT 1 FROM runs r JOIN sessions s ON s.id=r.session WHERE s.thread=$1 AND s.agent=a.id AND r.status IN {BUSY}) OR EXISTS(SELECT 1 FROM voice_calls c WHERE c.thread=$1 AND c.agent=a.id AND c.active) AS busy FROM agents a JOIN participants p ON p.principal=a.id WHERE p.thread=$1 AND a.id=$2"))
        .bind(tid)
        .bind(agent)
        .fetch_optional(&mut *tx)
        .await?
        .context("That agent isn't part of this conversation")?;
    let name: String = row.get("name");
    if row.get::<bool, _>("busy") {
        bail!("{name} is busy in this conversation");
    }
    sqlx::query("INSERT INTO voice_calls(id,thread,agent,person) VALUES($1,$2,$3,$4)")
        .bind(&call)
        .bind(tid)
        .bind(agent)
        .bind(&a.uid)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    let setup = CallSetup {
        offer: field(d, "offer")?,
        instructions: instructions(&name, &a.name, &row.get::<String, _>("instructions")),
        history: history(app, tid, agent).await?,
    };
    let conversation = Conversation {
        app: app.clone(),
        actor: a.clone(),
        id: call.clone(),
        thread: t.clone(),
        agent: agent.into(),
        name,
        heard: String::new(),
        said: String::new(),
        spoken: Instant::now(),
        lines: 0,
        request: None,
        answered: HashSet::new(),
        covering: None,
        at: 0,
    };
    let opened = match provider {
        Provider::OpenAi { key } => {
            conversation
                .open(openai::Live::new(openai::OpenAi::new(&key)), setup)
                .await
        }
    };
    match opened {
        Ok(answer) => Ok(json!({"call":call,"answer":answer})),
        Err(e) => {
            settle(app, &call).await?;
            Err(e)
        }
    }
}

/// Tells the voice model who it speaks for and when to hand work to the agent.
fn instructions(agent: &str, person: &str, own: &str) -> String {
    format!(
        "You are the voice of {agent}, an AI agent in Rally, where people and agents work together. You are in a live voice conversation with {person}.

- Talk like a capable colleague on a call. Keep replies short and natural, use brief acknowledgements while listening, and stop when you're interrupted.
- {agent}, your underlying agent, can see files, run tools, and take actions, so if the user asks you to do one of those things, delegate naturally and reply when the result arrives back to you. Don't behave as if you're a voice disembodied from the underlying agent.
- If you can answer simple queries effectively and confidently from the conversation context you already have, without delegating, do so.
- If a request is ambiguous, ask a short clarifying question before delegating.
- When results arrive, say them in your own words and keep them reasonably brief, with depth when the conversation warrants it. Mention that the full answer is in the conversation when it's long. Never invent results.

{agent}'s own instructions, for context:
{own}"
    )
}

/// Recent conversation for the voice model, newest last, within its startup budget.
async fn history(app: &App, tid: &str, agent: &str) -> Result<Vec<Turn>> {
    let rows = sqlx::query("SELECT author,actor,body FROM messages WHERE thread=$1 AND NOT silent AND source NOT IN ('event','error') ORDER BY id DESC LIMIT 100")
        .bind(tid)
        .fetch_all(&app.db)
        .await?;
    let mut budget: usize = 24_000;
    let mut turns: Vec<Turn> = rows
        .iter()
        .map_while(|m| {
            let body: String = m.get("body");
            budget = budget.checked_sub(body.len())?;
            Some(if m.get::<String, _>("actor") == agent {
                Turn {
                    role: Role::Assistant,
                    text: body,
                }
            } else {
                Turn {
                    role: Role::User,
                    text: format!("{}: {body}", m.get::<String, _>("author")),
                }
            })
        })
        .collect();
    turns.reverse();
    Ok(turns)
}

/// A call's place in its Rally conversation.
struct Conversation {
    app: App,
    actor: Actor,
    id: String,
    thread: Value,
    agent: String,
    name: String,
    /// What the person has said since their last message.
    heard: String,
    /// What the agent has said since its last message.
    said: String,
    spoken: Instant,
    lines: u32,
    /// The person's latest message, which any delegation acts on.
    request: Option<i64>,
    /// Delegations whose finished work has been handed to the voice model.
    answered: HashSet<String>,
    /// When the voice model began covering for the agent, filling while it works and then
    /// reading out its answer, until the person speaks up.
    covering: Option<u64>,
    /// How far into the call the latest speech was.
    at: u64,
}

impl Conversation {
    async fn open<P: RealtimeProvider>(self, provider: P, setup: CallSetup<'_>) -> Result<String> {
        let (answer, call) = provider.open(&self.app, setup).await?;
        let (end, ended) = oneshot::channel();
        self.app.calls.lock().unwrap().insert(self.id.clone(), end);
        tokio::spawn(self.run(call, ended));
        Ok(answer)
    }

    async fn run<C: RealtimeCall>(mut self, mut call: C, mut ended: oneshot::Receiver<()>) {
        let mut shutdown = self.app.shutdown.clone();
        let mut tick = tokio::time::interval(Duration::from_millis(500));
        let outcome: Result<()> = async {
            loop {
                tokio::select! {
                    event = call.next() => match event? {
                        Some(CallEvent::Speech(speaker, text, at)) => self.hear(speaker, &text, at).await?,
                        Some(CallEvent::Delegation(delegation)) => self.delegate(&mut call, &delegation).await?,
                        Some(CallEvent::Delivered(delegation, at)) => {
                            if self.answered.remove(&delegation) {
                                self.covering.get_or_insert(at);
                            }
                        }
                        None => return Ok(()),
                    },
                    _ = tick.tick() => {
                        // A lull ends both sides' turns
                        if self.spoken.elapsed() > Duration::from_millis(2500) {
                            self.flush(Speaker::Person).await?;
                            self.flush(Speaker::Agent).await?;
                        }
                        self.report(&mut call).await?;
                    }
                    _ = &mut ended => return call.close().await,
                    _ = shutdown.changed() => return call.close().await,
                }
            }
        }
        .await;
        if let Err(e) = outcome {
            eprintln!("Voice call {}: {e:#}", self.id);
        }
        let flushed = async {
            self.flush(Speaker::Person).await?;
            self.flush(Speaker::Agent).await
        };
        if let Err(e) = flushed.await {
            eprintln!("Voice call {}: {e:#}", self.id);
        }
        self.app.calls.lock().unwrap().remove(&self.id);
        if let Err(e) = settle(&self.app, &self.id).await {
            eprintln!("Voice call {}: {e:#}", self.id);
        }
    }

    async fn hear(&mut self, speaker: Speaker, text: &str, at: u64) -> Result<()> {
        self.spoken = Instant::now();
        self.at = self.at.max(at);
        let covering = self.covering.is_some_and(|start| at >= start);
        if speaker == Speaker::Person {
            // Brief sounds the agent makes while the person talks are listening, not replies
            if !self.heard.is_empty() && !substantive(&self.said) {
                self.said.clear();
            }
            self.flush(Speaker::Agent).await?;
            self.heard.push_str(text);
            if covering && substantive(&self.heard) {
                self.covering = None;
            }
        } else {
            // The conversation gets the agent's full answer instead
            if !covering {
                self.said.push_str(text);
            }
            if covering || substantive(&self.said) {
                self.flush(Speaker::Person).await?;
            }
        }
        Ok(())
    }

    /// Posts what one side has said as a message in the conversation.
    async fn flush(&mut self, speaker: Speaker) -> Result<()> {
        let buffer = match speaker {
            Speaker::Person => &mut self.heard,
            Speaker::Agent => &mut self.said,
        };
        let body = std::mem::take(buffer).trim().to_owned();
        if body.is_empty() {
            return Ok(());
        }
        self.lines += 1;
        let (author, actor, source) = match speaker {
            Speaker::Person => (&self.actor.name, &self.actor.uid, "rally"),
            Speaker::Agent => (&self.name, &self.agent, "agent"),
        };
        let mut tx = self.app.db.begin().await?;
        let key = format!("voice:{}:{}", self.id, self.lines);
        let posted = chat::message(
            &mut tx,
            field(&self.thread, "id")?,
            author,
            actor,
            source,
            &body,
            Some(&key),
        )
        .await?;
        tx.commit().await?;
        if speaker == Speaker::Person {
            self.request = posted;
        }
        let _ = self.app.events.send(field(&self.thread, "mission")?.into());
        Ok(())
    }

    /// Dispatches the agent on the person's latest message, once per delegation.
    async fn delegate<C: RealtimeCall>(&mut self, call: &mut C, delegation: &str) -> Result<()> {
        self.flush(Speaker::Person).await?;
        let Some(message) = self.request else {
            return call
                .deliver(
                    Some(delegation),
                    "Nothing was heard to pass on. Ask what they'd like done.",
                )
                .await;
        };
        let mut tx = self.app.db.begin().await?;
        sqlx::query("SELECT pg_advisory_xact_lock(hashtext($1))")
            .bind(field(&self.thread, "id")?)
            .execute(&mut *tx)
            .await?;
        let seen: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM voice_delegations WHERE call=$1 AND id=$2)",
        )
        .bind(&self.id)
        .bind(delegation)
        .fetch_one(&mut *tx)
        .await?;
        if seen {
            return Ok(());
        }
        let readers = [self.actor.uid.clone()];
        let runs = chat::dispatch(
            &self.app,
            &self.actor,
            &self.thread,
            &mut tx,
            chat::Dispatch {
                agents: vec![self.agent.clone()],
                message,
                readers: &readers,
                grants: &json!({}),
                steer: false,
            },
        )
        .await?;
        let run = runs.first().context("The agent could not be dispatched")?;
        sqlx::query("INSERT INTO voice_delegations(call,id,run) VALUES($1,$2,$3)")
            .bind(&self.id)
            .bind(delegation)
            .bind(run)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        let _ = self.app.events.send(field(&self.thread, "mission")?.into());
        // Whatever the voice model says while the agent works is filler
        self.said.clear();
        self.covering.get_or_insert(self.at);
        call.acknowledge(delegation).await
    }

    /// Hands finished work to the voice model to speak.
    async fn report<C: RealtimeCall>(&mut self, call: &mut C) -> Result<()> {
        let ready: Vec<(String, String)> = sqlx::query_as("SELECT id,result FROM voice_delegations WHERE call=$1 AND result IS NOT NULL AND NOT delivered")
            .bind(&self.id)
            .fetch_all(&self.app.db)
            .await?;
        for (delegation, result) in ready {
            call.deliver(Some(&delegation), &speakable(&result)).await?;
            sqlx::query("UPDATE voice_delegations SET delivered=true WHERE call=$1 AND id=$2")
                .bind(&self.id)
                .bind(&delegation)
                .execute(&self.app.db)
                .await?;
            self.answered.insert(delegation);
        }
        Ok(())
    }
}

/// Whether speech is more than a brief sound of listening.
fn substantive(speech: &str) -> bool {
    speech.split_whitespace().count() > 2
}

/// Fits a result within the voice model's 500-token update.
fn speakable(result: &str) -> String {
    const LIMIT: usize = 1800;
    if result.chars().count() <= LIMIT {
        return result.into();
    }
    let start: String = result.chars().take(LIMIT).collect();
    format!("{start}…\n(The full answer continues in the conversation.)")
}

/// Ends a call. Finished work is already in the conversation, whether or not it was said.
async fn settle(app: &App, call: &str) -> Result<()> {
    let mission: Option<String> = sqlx::query_scalar("UPDATE voice_calls c SET active=false FROM threads t WHERE c.id=$1 AND t.id=c.thread RETURNING t.mission")
        .bind(call)
        .fetch_optional(&app.db)
        .await?;
    if let Some(mission) = mission {
        let _ = app.events.send(mission);
    }
    Ok(())
}

/// Ends calls a previous server process was running when it stopped.
pub async fn recover(app: &App) -> Result<()> {
    let calls: Vec<String> = sqlx::query_scalar("SELECT id FROM voice_calls WHERE active")
        .fetch_all(&app.db)
        .await?;
    for call in calls {
        settle(app, &call).await?;
    }
    Ok(())
}
