use super::*;
use super::{chat, engine, git};
use anyhow::Context;
use rally_teams::{digest, secret};
use std::{path::Path, process::Stdio, time::Duration};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader, Lines},
    process::{ChildStdin, ChildStdout},
    task::JoinSet,
};

struct Wire {
    input: ChildStdin,
    lines: Lines<BufReader<ChildStdout>>,
    next: i64,
    auth: Option<(App, String, Value)>,
}
impl Wire {
    async fn send(&mut self, data: Value) -> Result<()> {
        let mut line = serde_json::to_vec(&data)?;
        line.push(b'\n');
        self.input.write_all(&line).await?;
        self.input.flush().await?;
        Ok(())
    }
    async fn request(&mut self, method: &str, params: Value) -> Result<i64> {
        self.next += 1;
        let id = self.next;
        self.send(json!({"jsonrpc":"2.0","id":id,"method":method,"params":params}))
            .await?;
        Ok(id)
    }
    async fn read(&mut self) -> Result<Value> {
        let line = self
            .lines
            .next_line()
            .await?
            .context("Harness disconnected")?;
        Ok(serde_json::from_str(&line)?)
    }
    async fn refresh(&mut self, message: &Value) -> Result<()> {
        let (app, ticket, _) = self.auth.as_ref().context("Unexpected refresh request")?;
        let tokens = provider::refresh_tokens(app, ticket).await?;
        let reply = provider::native_tokens(&tokens)?;
        self.send(json!({"id":message["id"],"result":reply})).await
    }
    async fn call(&mut self, method: &str, params: Value) -> Result<Value> {
        let id = self.request(method, params).await?;
        tokio::time::timeout(Duration::from_secs(75), async {
            loop {
                let v = self.read().await?;
                if v["method"] == "account/chatgptAuthTokens/refresh" {
                    self.refresh(&v).await?;
                    continue;
                }
                if v["id"] == id && v.get("method").is_none() {
                    if let Some(e) = v.get("error") {
                        bail!("Harness {method}: {e}");
                    }
                    return Ok(v["result"].clone());
                }
            }
        })
        .await?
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
    let home = tempfile::TempDir::new_in(&app.root)?;
    let lease = app.provider.prepare(app, home.path(), false)?;
    let mut env = environment()?;
    env.extend(variables);
    env.extend(lease.env.clone());
    let args = [
        "exec",
        "--ephemeral",
        "--skip-git-repo-check",
        "--sandbox",
        "read-only",
        "--model",
        &model,
        prompt,
    ];
    let cmd = engine::command(
        app,
        root,
        Some(home.path()),
        &env,
        None,
        &var("RALLY_CODEX", "codex"),
        &args,
    )?;
    engine::output(cmd).await
}

/// Refresh the harness's model catalogue now and then, so pickers read a warm cache
pub async fn catalogue(app: App) -> Result<()> {
    let mut shutdown = app.shutdown.clone();
    // ACP adapters choose models per session rather than through a catalogue
    if var("RALLY_ADAPTER", "codex") == "acp" {
        return Ok(());
    }
    loop {
        tokio::select! {
            listed = list_models(&app) => match listed {
                Ok(models) => *app.models.write().unwrap() = models,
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

async fn list_models(app: &App) -> Result<Value> {
    let home = tempfile::TempDir::new_in(&app.root)?;
    let lease = app.provider.prepare(app, home.path(), true)?;
    let mut env = environment()?;
    env.extend(lease.env.clone());
    let program = var("RALLY_CODEX", "codex");
    let mut cmd = engine::command(
        app,
        home.path(),
        Some(home.path()),
        &env,
        None,
        &program,
        &["app-server", "--listen", "stdio://"],
    )?;
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    let mut child = cmd.spawn()?;
    let mut w = Wire {
        input: child.stdin.take().unwrap(),
        lines: BufReader::new(child.stdout.take().unwrap()).lines(),
        next: 0,
        auth: lease
            .native_login
            .clone()
            .map(|v| (app.clone(), lease.ticket.clone(), v)),
    };
    w.call("initialize",json!({"clientInfo":{"name":"rally","version":env!("CARGO_PKG_VERSION")},"capabilities":{"experimentalApi":true}})).await?;
    w.send(json!({"method":"initialized"})).await?;
    if let Some((_, _, login)) = w.auth.clone() {
        w.call("account/login/start", login).await?;
    }
    let mut models = Vec::new();
    let mut cursor = Value::Null;
    loop {
        let page = w.call("model/list", json!({"cursor": cursor})).await?;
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
    child.kill().await.ok();
    Ok(json!(models))
}

pub fn environment() -> Result<Vec<(String, String)>> {
    let map: std::collections::BTreeMap<String, String> =
        serde_json::from_str(&var("RALLY_RUNTIME_ENV", "{}"))?;
    Ok(map.into_iter().collect())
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
    let mut interval = tokio::time::interval(Duration::from_millis(300));
    let parallel = var("RALLY_WORKERS", "4").parse::<usize>()?.max(1);
    loop {
        tokio::select! {
            _=stop.changed()=>break,
            _=interval.tick()=>{
                sqlx::query("WITH ready AS (SELECT DISTINCT ON (session) id,session FROM runs w WHERE status='waiting' AND NOT EXISTS(SELECT 1 FROM runs active WHERE active.session=w.session AND active.status IN ('queued','working','interrupted','stopping','continuing')) ORDER BY session,created,id) UPDATE runs r SET status='queued' FROM ready WHERE r.id=ready.id").execute(&app.db).await?;
                while tasks.len()<parallel{
                    let token=secret();
                    let row=sqlx::query("WITH picked AS (SELECT id,status FROM runs WHERE status IN ('queued','interrupted') ORDER BY created LIMIT 1 FOR UPDATE SKIP LOCKED) UPDATE runs r SET status='working',instructions=(SELECT a.instructions FROM agents a JOIN sessions s ON s.agent=a.id WHERE s.id=r.session),token_digest=$1,started=coalesce(started,now()),updated=now() FROM picked p WHERE r.id=p.id RETURNING r.id,p.status").bind(digest(&token)).fetch_optional(&app.db).await?;
                    let Some(row)=row else{break};
                    let app=app.clone();let rid:String=row.get("id");let resume=row.get::<String,_>("status")=="interrupted";
                    tasks.spawn(async move{
                        let outcome=drive(&app,&rid,&token,resume).await;
                        let _ = execute(&app.db, "UPDATE runs SET status='queued' WHERE id=$1 AND status='continuing'", &[&rid]).await;
                        if *app.shutdown.borrow(){let _=execute(&app.db,"UPDATE runs SET status='interrupted',token_digest=NULL WHERE id=$1 AND status='working'",&[&rid]).await;}
                        else if let Err(e)=outcome{eprintln!("Run {rid}: {e:#}");let _=chat::finish(&app,&rid,"failed",&e.to_string()).await;}
                    });
                }
            }
            Some(result)=tasks.join_next(),if !tasks.is_empty()=>{if let Err(e)=result{eprintln!("Worker failed: {e}");}}
        }
    }
    while tasks.join_next().await.is_some() {}
    Ok(())
}

async fn drive(app: &App, rid: &str, token: &str, resuming: bool) -> Result<()> {
    let r=one(&app.db,"SELECT to_jsonb(r)||jsonb_build_object('native',s.native,'thread',s.thread,'agent',s.agent,'mission',t.mission,'fork_path',s.fork_path,'surface',m.kind) FROM runs r JOIN sessions s ON s.id=r.session JOIN threads t ON t.id=s.thread JOIN missions m ON m.id=t.mission WHERE r.id=$1",&[rid]).await?;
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
    let session = field(&r, "session")?;
    let home = app.root.join("sessions").join(session);
    tokio::fs::create_dir_all(&home).await?;
    let context = app.root.join("contexts").join(rid);
    tokio::fs::create_dir_all(&context).await?;
    // Codex discovers skills in its home and loads one only when its description
    // fits the task. Install the run's set once, so an interrupted run keeps it.
    let skills = home.join("skills").join("rally");
    if tokio::fs::read_to_string(skills.join(".run")).await.ok().as_deref() != Some(rid) {
        let bundle = super::skills::bundle(app, mid, field(&r, "agent")?).await?;
        let _ = tokio::fs::remove_dir_all(&skills).await;
        rally_teams::materialize_skills(&skills, &bundle)?;
        tokio::fs::write(skills.join(".run"), rid).await?;
    }
    let acp = var("RALLY_ADAPTER", "codex") == "acp";
    let lease = app.provider.prepare(app, &home, !acp)?;
    let mut env = environment()?;
    env.extend(super::secrets::environment(app, mid, Some(field(&r, "agent")?)).await?);
    env.extend(lease.env.clone());
    let git = connections::Lease::new(
        app,
        connections::Scope::Run {
            mission: mid.into(),
            run: rid.into(),
        },
    );
    env.extend(routing::worker_env(app, &git, &repos).await?);
    env.extend([
        ("RALLY_URL".into(), var("RALLY_WORKER_URL", &app.base)),
        ("RALLY_TOKEN".into(), token.into()),
        ("RALLY_MISSION".into(), mid.into()),
        ("RALLY_THREAD".into(), field(&r, "thread")?.into()),
        ("RALLY_RUN".into(), rid.into()),
    ]);
    let program = if acp {
        var("RALLY_ACP", "codex-acp")
    } else {
        var("RALLY_CODEX", "codex")
    };
    let args: Vec<&str> = if acp {
        vec![]
    } else {
        vec!["app-server", "--listen", "stdio://"]
    };
    let name = format!("rally-{rid}");
    let mut cmd = engine::command(app, &root, Some(&home), &env, Some(&name), &program, &args)?;
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    let mut child = cmd.spawn()?;
    let errors = child.stderr.take().unwrap();
    let error_task = tokio::spawn(async move {
        let mut tail = String::new();
        let mut lines = BufReader::new(errors).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            if !line.is_empty() {
                tail = line.chars().take(640).collect();
            }
        }
        tail
    });
    let mut w = Wire {
        input: child.stdin.take().unwrap(),
        lines: BufReader::new(child.stdout.take().unwrap()).lines(),
        next: 0,
        auth: lease
            .native_login
            .clone()
            .map(|v| (app.clone(), lease.ticket.clone(), v)),
    };
    let mut shutdown = app.shutdown.clone();
    let result = tokio::select! {
        r=conversation(app,&r,resuming,acp,&mut w,&root,&context)=>r.map(Some),
        _=shutdown.changed()=>Ok(None)
    };
    drop(w);
    if !engine::local() {
        engine::stop(&name).await;
    }
    if tokio::time::timeout(Duration::from_secs(3), child.wait())
        .await
        .is_err()
    {
        let _ = child.kill().await;
    }
    let tail = error_task.await.unwrap_or_default();
    drop(lease);
    let finished = result.map_err(|e| {
        if tail.is_empty() {
            e
        } else {
            anyhow::anyhow!("{e:#} ({tail})")
        }
    })?;
    if let Some((status, body)) = finished {
        chat::finish(app, rid, status, &body).await?;
    }
    Ok(())
}

fn acp_option<'a>(options: &'a Value, category: &str) -> Option<&'a Value> {
    options
        .as_array()?
        .iter()
        .find(|option| option["category"] == category)
}

async fn configure_acp_model(
    wire: &mut Wire,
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
    acp: bool,
    w: &mut Wire,
    root: &Path,
    context: &Path,
) -> Result<(&'static str, String)> {
    let rid = field(r, "id")?;
    let session = field(r, "session")?;
    let mid = field(r, "mission")?;
    let model = field(r, "model")?;
    let effort = field(r, "effort")?;
    let cwd = if engine::local() {
        root.to_string_lossy().to_string()
    } else {
        "/workspace".into()
    };
    let files = if engine::local() {
        context.to_string_lossy().to_string()
    } else {
        "/rally/context".into()
    };
    // The agent's own instructions; Rally's guidance reaches it as skills
    let instructions = opt(r, "instructions");
    let native = r["native"].as_str();
    let native_id;
    let mut forked = false;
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
        w.call("initialize",json!({"clientInfo":{"name":"rally","version":env!("CARGO_PKG_VERSION")},"capabilities":{"experimentalApi":true}})).await?;
        w.send(json!({"method":"initialized"})).await?;
        if let Some((_, _, login)) = &w.auth {
            w.call("account/login/start", login.clone()).await?;
        }
        let sandbox = if engine::local() {
            "workspace-write"
        } else {
            "danger-full-access"
        };
        // Each run starts a fresh app-server, so these also refresh a resumed or forked thread
        let mut params = json!({"cwd":cwd,"model":model,"developerInstructions":instructions,"approvalPolicy":"never","sandbox":sandbox});
        let method = if let Some(native) = native {
            params["threadId"] = json!(native);
            params["excludeTurns"] = json!(!resuming);
            "thread/resume"
        } else {
            "thread/start"
        };
        let start = if native.is_none()
            && let Some(snapshot) = r["fork_path"].as_str()
        {
            let home = if engine::local() {
                app.root.join("sessions").join(session)
            } else {
                PathBuf::from("/session")
            };
            let mut fork = params.clone();
            fork["threadId"] = json!("");
            fork["path"] = json!(home.join(snapshot));
            fork["excludeTurns"] = json!(true);
            match w.call("thread/fork", fork).await {
                Ok(reply) => {
                    forked = true;
                    reply
                }
                Err(e) => {
                    eprintln!("Native session fork unavailable: {e}");
                    w.call(method, params).await?
                }
            }
        } else {
            w.call(method, params).await?
        };
        if let Some(path) = start["thread"]["path"].as_str() {
            let home = if engine::local() {
                app.root.join("sessions").join(session)
            } else {
                PathBuf::from("/session")
            };
            if let Ok(relative) = Path::new(path).strip_prefix(home)
                && relative.starts_with("sessions")
            {
                execute(
                    &app.db,
                    "UPDATE sessions SET rollout=$2 WHERE id=$1",
                    &[session, &relative.to_string_lossy()],
                )
                .await?;
            }
        }
        native_id = field(&start["thread"], "id")?.to_string();
        if resuming
            && let Some(old) = start["thread"]["turns"].as_array().and_then(|ts| {
                ts.iter()
                    .find(|t| t["id"] == r["native_turn"] && t["status"] == "completed")
            })
        {
            let last = old["items"]
                .as_array()
                .and_then(|items| items.iter().rev().find(|i| i["type"] == "agentMessage"))
                .map(|i| opt(i, "text"))
                .unwrap_or_default();
            return Ok(("done", last.to_owned()));
        }
    }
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
    let turn;
    let mut prompt_id = 0;
    if acp {
        prompt_id = w
            .request(
                "session/prompt",
                json!({"sessionId":native_id,"prompt":[{"type":"text","text":prompt}]}),
            )
            .await?;
        turn = String::new();
    } else {
        let result = w
            .call(
                "turn/start",
                json!({
                    "threadId":native_id,
                    "effort":effort,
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
            msg=w.read()=>{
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
                match opt(&v,"method"){
                    "account/chatgptAuthTokens/refresh"=>w.refresh(&v).await?,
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
            }
            _=tick.tick()=>{
                if dirty{
                    execute(&app.db,"UPDATE runs SET partial=$2,updated=now() WHERE id=$1",&[rid,&partial]).await?;
                    let _=app.events.send(mid.into());dirty=false;
                }
                let state:String=sqlx::query_scalar("SELECT status FROM runs WHERE id=$1").bind(rid).fetch_one(&app.db).await?;
                if state=="stopping"{return Ok(("stopped", String::new()));}
                for input in sqlx::query("SELECT m.id,m.author,m.body,m.native_reply FROM run_inputs i JOIN messages m ON m.id=i.message WHERE i.run=$1 AND NOT i.sent ORDER BY i.id").bind(rid).fetch_all(&app.db).await?{
                    let id:i64=input.get("id");if completed_steers.contains(&id) || steering.values().any(|v|*v==id){continue;}
                    let text=format!("{} steers: {}",input.get::<String,_>("author"),input_text(&input));
                    let key=steer(w,acp,&native_id,&turn,&text).await?;
                    steering.insert(key,id);
                }
                for q in sqlx::query("SELECT id,request,answer FROM questions WHERE run=$1 AND answer IS NOT NULL AND NOT sent").bind(rid).fetch_all(&app.db).await?{
                    let request:Value=q.get("request");let answer:Value=q.get("answer");
                    if request.is_null(){steer(w,acp,&native_id,&turn,&format!("Answer to the queued question: {answer}")).await?;}
                    else {let result=if acp{json!({"action":"accept","content":answer})}else{json!({"answers":answer})};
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

fn input_text(message: &sqlx::postgres::PgRow) -> String {
    let body: String = message.get("body");
    match message.get::<Option<Value>, _>("native_reply") {
        Some(replies) => format!(
            "{body}\n<send_user_message_question_reply>{replies}</send_user_message_question_reply>"
        ),
        None => body,
    }
}

async fn steer(w: &mut Wire, acp: bool, native: &str, turn: &str, text: &str) -> Result<i64> {
    if acp {
        w.request("_session/steering",json!({"sessionId":native,"prompt":[{"type":"text","text":text}],"_meta":{"steering":{"idleBehavior":"promptRequired"}}})).await
    } else {
        w.request(
            "turn/steer",
            json!({"threadId":native,"expectedTurnId":turn,"input":[{"type":"text","text":text}]}),
        )
        .await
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
