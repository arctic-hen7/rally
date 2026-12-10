use super::*;
use sqlx::{Postgres, Transaction};

fn strings(v: &Value) -> impl Iterator<Item = &str> {
    v.as_array().into_iter().flatten().filter_map(Value::as_str)
}

pub(super) async fn message(
    tx: &mut Transaction<'_, Postgres>,
    tid: &str,
    author: &str,
    actor: &str,
    source: &str,
    body: &str,
    key: Option<&str>,
) -> Result<Option<i64>> {
    Ok(sqlx::query_scalar("INSERT INTO messages(thread,author,actor,source,body,origin_key,commits) SELECT $1,$2,$3,$4,$5,$6,coalesce((SELECT jsonb_object_agg(name,status->>'head') FROM repos WHERE mission=t.mission AND status->>'head' IS NOT NULL),'{}') FROM threads t WHERE t.id=$1 ON CONFLICT(thread,origin_key) DO NOTHING RETURNING id").bind(tid).bind(author).bind(actor).bind(source).bind(body).bind(key).fetch_optional(&mut **tx).await?)
}

pub async fn notify(
    tx: &mut Transaction<'_, Postgres>,
    person: &str,
    tid: &str,
    msg: Option<i64>,
    run: Option<&str>,
    reason: &str,
    summary: &str,
) -> Result<()> {
    sqlx::query("INSERT INTO notifications(person,thread,message,run,reason,summary) SELECT $1,$2,$3,$4,$5,$6 WHERE EXISTS(SELECT 1 FROM threads WHERE id=$2 AND can_read($1,mission)) AND NOT EXISTS(SELECT 1 FROM notifications WHERE person=$1 AND message=$3)").bind(person).bind(tid).bind(msg).bind(run).bind(reason).bind(summary).execute(&mut **tx).await?;
    Ok(())
}

async fn post(app: &App, a: &Actor, d: &Value) -> Result<Value> {
    let t = thread(app, a, d, true).await?;
    let tid = field(&t, "id")?;
    let mid = field(&t, "mission")?;
    if t["kind"] == "external" {
        bail!("External sessions are captured from their original client");
    }
    if t["kind"] == "working" {
        let rid: String = sqlx::query_scalar("SELECT id FROM runs WHERE working_thread=$1")
            .bind(tid)
            .fetch_one(&app.db)
            .await?;
        return steer_side(app, a, &rid, d).await;
    }
    let mut tx = app.db.begin().await?;
    let result = post_hosted(app, a, d, &t, &mut tx).await?;
    let first = t["auto_title"] == true
        && sqlx::query_scalar::<_, Option<i64>>(
            "SELECT min(id) FROM messages WHERE thread=$1 AND NOT silent",
        )
        .bind(tid)
        .fetch_one(&mut *tx)
        .await?
            == result["id"].as_i64();
    tx.commit().await?;
    let _ = app.events.send(mid.into());
    if first && a.run.is_none() && a.routine.is_none() && result["duplicate"] != true {
        let app = app.clone();
        let tid = tid.to_owned();
        let mid = mid.to_owned();
        let body = field(d, "body")?.to_owned();
        tokio::spawn(async move {
            if let Err(e) = conversations::title(&app, &tid, &mid, &body).await {
                eprintln!("Chat title: {e}");
            }
        });
    }
    Ok(result)
}

async fn linked_sources(
    app: &App,
    a: &Actor,
    refs: &Value,
    grants: &mut Value,
) -> Result<Vec<Value>> {
    let mut links = Vec::new();
    for reference in strings(refs) {
        let linked = thread(app, a, &json!({"thread":reference}), false).await?;
        let key = if reference.contains(':') || reference.trim_start_matches('#').starts_with("th_")
        {
            field(&linked, "id")?
        } else {
            field(&linked, "mission")?
        };
        policy::require(app, a, "read", key).await?;
        grants[key] = json!(a.uid);
        links.push(json!({"label":reference,"target":key}));
    }
    Ok(links)
}

pub(super) async fn post_hosted(
    app: &App,
    a: &Actor,
    d: &Value,
    t: &Value,
    tx: &mut Transaction<'_, Postgres>,
) -> Result<Value> {
    let tid = field(t, "id")?;
    let mid = field(t, "mission")?;
    let body = field(d, "body")?;
    sqlx::query("SELECT pg_advisory_xact_lock(hashtext($1))")
        .bind(tid)
        .execute(&mut **tx)
        .await?;
    let actor = if let Some(r) = &a.run {
        sqlx::query_scalar::<_, String>(
            "SELECT agent FROM sessions s JOIN runs r ON r.session=s.id WHERE r.id=$1",
        )
        .bind(r)
        .fetch_optional(&mut **tx)
        .await?
        .ok_or_else(|| anyhow::anyhow!("Access denied"))?
    } else {
        a.routine.clone().unwrap_or_else(|| a.uid.clone())
    };
    let source = if a.run.is_some() {
        "agent"
    } else if a.routine.is_some() {
        "routine"
    } else {
        "rally"
    };
    if t["archived"] == true {
        sqlx::query("UPDATE threads SET archived=false WHERE id=$1 AND ephemeral")
            .bind(tid)
            .execute(&mut **tx)
            .await?;
    }
    let key = d["key"].as_str().map(|k| format!("{actor}:{k}"));
    let Some(msg) = message(tx, tid, &a.name, &actor, source, body, key.as_deref()).await? else {
        let old: i64 =
            sqlx::query_scalar("SELECT id FROM messages WHERE thread=$1 AND origin_key=$2")
                .bind(tid)
                .bind(key)
                .fetch_one(&mut **tx)
                .await?;
        return Ok(json!({"id":old,"duplicate":true}));
    };
    let silent = d["silent"] == true;
    if silent {
        sqlx::query("UPDATE messages SET silent=true WHERE id=$1")
            .bind(msg)
            .execute(&mut **tx)
            .await?;
    }
    if t["surface"] == "mission" && (!silent || a.routine.is_none()) {
        sqlx::query("INSERT INTO participants VALUES($1,$2) ON CONFLICT DO NOTHING")
            .bind(tid)
            .bind(&actor)
            .execute(&mut **tx)
            .await?;
    }
    let mut agents = vec![];
    for name in strings(&d["mentions"]) {
        let handle = name.trim_start_matches('@');
        let principal=sqlx::query("SELECT id,true AS agent FROM agents WHERE id=$1 OR name=$1 UNION ALL SELECT id,false FROM people WHERE id=$1 OR email=$1 OR name=$1 LIMIT 1").bind(handle).fetch_optional(&mut **tx).await?.ok_or_else(||anyhow::anyhow!("Unknown mention {handle}"))?;
        let pid: String = principal.get("id");
        let is_agent: bool = principal.get("agent");
        let admitted:bool=sqlx::query_scalar("SELECT can_read($1,$2) OR EXISTS(SELECT 1 FROM members WHERE mission=$2 AND principal=$1)").bind(&pid).bind(mid).fetch_one(&mut **tx).await?;
        if is_agent && t["fixed_agent"].as_str().is_some_and(|id| id != pid) {
            bail!("This conversation already has its agent");
        }
        if !admitted {
            if is_agent
                && !sqlx::query_scalar::<_, bool>("SELECT can_introduce($1,$2)")
                    .bind(&a.uid)
                    .bind(&pid)
                    .fetch_one(&mut **tx)
                    .await?
            {
                bail!("Access denied");
            }
            policy::require(app, a, "member.add", mid).await?;
            if a.run.is_some() || d["confirm"] != true {
                bail!("Confirm that {handle} may read this mission and its entire history");
            }
            catalog::share_for_invite(tx, a, mid, &pid, d).await?;
            sqlx::query("INSERT INTO members VALUES($1,$2) ON CONFLICT DO NOTHING")
                .bind(mid)
                .bind(&pid)
                .execute(&mut **tx)
                .await?;
        }
        if t["surface"] == "mission" || is_agent {
            sqlx::query("INSERT INTO participants VALUES($1,$2) ON CONFLICT DO NOTHING")
                .bind(tid)
                .bind(&pid)
                .execute(&mut **tx)
                .await?;
        }
        if is_agent {
            if !agents.contains(&pid) {
                agents.push(pid);
            }
        } else if pid != a.uid && !silent && t["surface"] == "mission" {
            notify(
                tx,
                &pid,
                tid,
                Some(msg),
                None,
                "mention",
                &format!("{} mentioned you", a.name),
            )
            .await?;
        }
    }
    // A model chosen for an agent before its first turn here starts its session
    for aid in &agents {
        let choice = &d["models"][aid.as_str()];
        if let Some(model) = choice["model"].as_str() {
            sqlx::query("INSERT INTO sessions(id,thread,agent,model,effort) VALUES($1,$2,$3,$4,$5) ON CONFLICT(thread,agent) DO NOTHING")
                .bind(id("ss"))
                .bind(tid)
                .bind(aid)
                .bind(model)
                .bind(choice["effort"].as_str())
                .execute(&mut **tx)
                .await?;
        }
    }
    let implicit = agents.is_empty()
        && strings(&d["mentions"]).next().is_none()
        && a.run.is_none()
        && a.routine.is_none();
    if implicit {
        let members: Vec<String> =
            sqlx::query_scalar("SELECT principal FROM participants p JOIN threads t ON t.id=p.thread WHERE thread=$1 AND (left(p.principal,2) <> 'a_' OR EXISTS(SELECT 1 FROM members WHERE members.mission=t.mission AND members.principal=p.principal))")
                .bind(tid)
                .fetch_all(&mut **tx)
                .await?;
        if members.len() == 2
            && members.contains(&a.uid)
            && let Some(agent) = members.iter().find(|s| s.starts_with("a_"))
        {
            agents.push(agent.clone());
        }
    }
    let (readers, mut grants) = if let Some(parent) = &a.run {
        let r = sqlx::query("SELECT readers,grants FROM runs WHERE id=$1 AND status='working'")
            .bind(parent)
            .fetch_one(&mut **tx)
            .await?;
        (
            r.get::<Vec<String>, _>("readers"),
            r.get::<Value, _>("grants"),
        )
    } else {
        (vec![a.uid.clone()], json!({}))
    };
    let links = linked_sources(app, a, &d["refs"], &mut grants).await?;
    sqlx::query("UPDATE messages SET links=$2 WHERE id=$1")
        .bind(msg)
        .bind(json!(links))
        .execute(&mut **tx)
        .await?;
    let runs = dispatch(
        app,
        a,
        t,
        tx,
        Dispatch {
            agents,
            message: msg,
            readers: &readers,
            grants: &grants,
            steer: d["steer"] == true,
        },
    )
    .await?;
    if !silent {
        sqlx::query("INSERT INTO notifications(person,thread,message,reason,summary) SELECT person,$1,$2,'following',$3 FROM subscriptions WHERE thread=$1 AND mode='all' AND person!=$4 AND can_read(person,$5) AND NOT EXISTS(SELECT 1 FROM notifications n WHERE n.message=$2 AND n.person=subscriptions.person)").bind(tid).bind(msg).bind(format!("{} posted in {}",a.name,field(t,"title")?)).bind(&a.uid).bind(mid).execute(&mut **tx).await?;
    }
    Ok(json!({"id":msg,"runs":runs}))
}

pub(super) struct Dispatch<'a> {
    pub agents: Vec<String>,
    pub message: i64,
    pub readers: &'a [String],
    pub grants: &'a Value,
    pub steer: bool,
}

pub(super) async fn dispatch(
    app: &App,
    a: &Actor,
    t: &Value,
    tx: &mut Transaction<'_, Postgres>,
    Dispatch {
        agents,
        message: msg,
        readers,
        grants,
        steer,
    }: Dispatch<'_>,
) -> Result<Vec<String>> {
    let tid = field(t, "id")?;
    let mid = field(t, "mission")?;
    let mut runs = vec![];
    let root = a.root_event.unwrap_or(msg);
    if !agents.is_empty() {
        policy::require(app, a, "dispatch", tid).await?;
    }
    for aid in agents {
        let held = if a.run.is_some() || a.root_event.is_some() {
            sqlx::query("INSERT INTO dispatch_roots SELECT $1,loop_budget FROM model_settings ON CONFLICT DO NOTHING").bind(root).execute(&mut **tx).await?;
            let consumed = sqlx::query(
                "UPDATE dispatch_roots SET remaining=remaining-1 WHERE message=$1 AND remaining>0",
            )
            .bind(root)
            .execute(&mut **tx)
            .await?;
            consumed.rows_affected() == 0
        } else {
            false
        };
        let session:String=sqlx::query_scalar("INSERT INTO sessions(id,thread,agent) VALUES($1,$2,$3) ON CONFLICT(thread,agent) DO UPDATE SET agent=excluded.agent RETURNING id").bind(id("ss")).bind(tid).bind(&aid).fetch_one(&mut **tx).await?;
        let active:Option<(String,String)>=sqlx::query_as("SELECT id,status FROM runs WHERE session=$1 AND status IN ('queued','working','interrupted','stopping','continuing','waiting') ORDER BY created,id LIMIT 1 FOR UPDATE")
            .bind(&session).fetch_optional(&mut **tx).await?;
        let rid = if steer
            && !held
            && let Some((r, status)) = &active
            && status == "working"
        {
            sqlx::query("UPDATE runs SET readers=ARRAY(SELECT DISTINCT unnest(readers || $2::text[])),grants=grants || $3 WHERE id=$1").bind(r).bind(readers).bind(grants).execute(&mut **tx).await?;
            sqlx::query("INSERT INTO run_inputs(run,message,kind) VALUES($1,$2,'steer')")
                .bind(r)
                .bind(msg)
                .execute(&mut **tx)
                .await?;
            r.clone()
        } else {
            let r = id("run");
            let work = id("th");
            sqlx::query("INSERT INTO threads(id,mission,title,kind,creator,ephemeral) SELECT $1,$2,name||' · '||$3,'working',$5,$6 FROM agents WHERE id=$4").bind(&work).bind(mid).bind(msg.to_string()).bind(&aid).bind(&a.uid).bind(t["ephemeral"]==true).execute(&mut **tx).await?;
            let ceiling = match &a.scope {
                Some(scope) => Some(json!(scope.effective(app).await?)),
                None => None,
            };
            let status = if held {
                "held"
            } else if active.is_some() {
                "waiting"
            } else {
                "queued"
            };
            let inserted = sqlx::query("INSERT INTO runs(id,session,dispatcher,trigger,status,readers,grants,model,effort,instructions,working_thread,root_event,ceiling,routine_dispatch)
                SELECT $1,$2,$3,$4,$9,$7::text[],$5,coalesce(s.model,b.model),coalesce(s.effort,b.effort),a.instructions,$8,$10,$11,$13 FROM agents a JOIN agent_bindings b ON b.agent=a.id JOIN sessions s ON s.id=$2 WHERE a.id=$6 AND b.mission=$12 AND EXISTS(SELECT 1 FROM members WHERE mission=$12 AND principal=$6)")
                .bind(&r).bind(&session).bind(&a.uid).bind(msg).bind(grants).bind(&aid).bind(readers).bind(&work).bind(status).bind(root).bind(ceiling).bind(mid).bind(a.job.is_some()).execute(&mut **tx).await?;
            if inserted.rows_affected() != 1 {
                bail!("Agent is no longer in this mission");
            }
            r
        };
        if !held {
            runs.push(rid);
        }
    }
    Ok(runs)
}

pub async fn record_work(app: &App, rid: &str, body: &str, key: &str, source: &str) -> Result<()> {
    if body.is_empty() {
        return Ok(());
    }
    sqlx::query("INSERT INTO messages(thread,author,actor,source,body,origin_key) SELECT r.working_thread,a.name,a.id,$4,$2,$3 FROM runs r JOIN sessions s ON s.id=r.session JOIN agents a ON a.id=s.agent WHERE r.id=$1 AND r.working_thread IS NOT NULL ON CONFLICT(thread,origin_key) DO NOTHING").bind(rid).bind(body).bind(key).bind(source).execute(&app.db).await?;
    Ok(())
}

async fn steer_side(app: &App, a: &Actor, rid: &str, d: &Value) -> Result<Value> {
    let mut tx = app.db.begin().await?;
    let row=sqlx::query("SELECT r.working_thread,t.mission,s.thread FROM runs r JOIN sessions s ON s.id=r.session JOIN threads t ON t.id=s.thread WHERE r.id=$1 AND r.status IN ('queued','working','interrupted','continuing') AND can_chat($2,s.thread) FOR UPDATE OF r").bind(rid).bind(&a.uid).fetch_optional(&mut *tx).await?.ok_or_else(||anyhow::anyhow!("Run ended or inaccessible"))?;
    policy::require(app, a, "run.steer", row.get("thread")).await?;
    let tid: Option<String> = row.get("working_thread");
    let tid = tid.ok_or_else(|| anyhow::anyhow!("Run has no working conversation"))?;
    let mut grants = json!({});
    let links = linked_sources(app, a, &d["refs"], &mut grants).await?;
    let msg = message(
        &mut tx,
        &tid,
        &a.name,
        &a.uid,
        "rally",
        field(d, "body")?,
        None,
    )
    .await?
    .unwrap();
    sqlx::query("UPDATE messages SET links=$2,silent=$3 WHERE id=$1")
        .bind(msg)
        .bind(json!(links))
        .bind(d["silent"] == true)
        .execute(&mut *tx)
        .await?;
    sqlx::query("UPDATE runs SET readers=ARRAY(SELECT DISTINCT unnest(readers || ARRAY[$2::text])),grants=grants||$3 WHERE id=$1").bind(rid).bind(&a.uid).bind(grants).execute(&mut *tx).await?;
    sqlx::query("INSERT INTO run_inputs(run,message,kind) VALUES($1,$2,'steer')")
        .bind(rid)
        .bind(msg)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    let _ = app.events.send(row.get("mission"));
    Ok(json!({"id":msg,"run":rid}))
}

async fn lock_run_thread(tx: &mut Transaction<'_, Postgres>, rid: &str) -> Result<()> {
    sqlx::query("SELECT pg_advisory_xact_lock(hashtext(s.thread)) FROM runs r JOIN sessions s ON s.id=r.session WHERE r.id=$1").bind(rid).execute(&mut **tx).await?;
    Ok(())
}

async fn archive_if_idle(tx: &mut Transaction<'_, Postgres>, tid: &str) -> Result<()> {
    sqlx::query("UPDATE threads SET archived=true WHERE id=$1 AND ephemeral AND NOT EXISTS(SELECT 1 FROM runs r JOIN sessions s ON s.id=r.session WHERE s.thread=$1 AND r.status IN ('queued','waiting','working','stopping','interrupted','continuing'))").bind(tid).execute(&mut **tx).await?;
    Ok(())
}

pub async fn finish(app: &App, rid: &str, status: &str, body: &str) -> Result<()> {
    let mut tx = app.db.begin().await?;
    lock_run_thread(&mut tx, rid).await?;
    let r=sqlx::query("SELECT s.thread,s.agent,t.mission,a.name,r.dispatcher FROM runs r JOIN sessions s ON s.id=r.session JOIN threads t ON t.id=s.thread JOIN agents a ON a.id=s.agent WHERE r.id=$1 AND r.status IN ('working','stopping','interrupted') FOR UPDATE OF r").bind(rid).fetch_optional(&mut *tx).await?;
    let Some(r) = r else { return Ok(()) };
    let tid: &str = r.get("thread");
    let name: &str = r.get("name");
    if status == "done" {
        let queued = sqlx::query("UPDATE runs SET status='continuing', next_input=i.message, native_turn=NULL, token_digest=NULL FROM (SELECT message FROM run_inputs WHERE run=$1 AND NOT sent ORDER BY id LIMIT 1) i WHERE runs.id=$1 AND runs.status='working'")
            .bind(rid).execute(&mut *tx).await?;
        if queued.rows_affected() == 1 {
            tx.commit().await?;
            return Ok(());
        }
    }
    // A live call speaks the result instead, and posts it if the call ends first
    let spoken = sqlx::query("UPDATE voice_delegations d SET result=$2 FROM voice_calls c WHERE d.run=$1 AND c.id=d.call AND c.active")
        .bind(rid)
        .bind(match status {
            "done" => body.to_owned(),
            "failed" => format!("The work failed: {body}"),
            _ => "The work was stopped.".to_owned(),
        })
        .execute(&mut *tx)
        .await?
        .rows_affected()
        > 0;
    let msg = if status == "done" && !body.is_empty() && !spoken {
        message(&mut tx, tid, name, r.get("agent"), "agent", body, Some(rid)).await?
    } else {
        None
    };
    if let Some(n) = msg {
        sqlx::query("UPDATE sessions SET delivered=array_append(delivered,$2) WHERE id=(SELECT session FROM runs WHERE id=$1)").bind(rid).bind(n).execute(&mut *tx).await?;
    }
    sqlx::query("UPDATE runs SET status=$2,error=$3,token_digest=NULL,updated=now() WHERE id=$1")
        .bind(rid)
        .bind(status)
        .bind(if status == "failed" { Some(body) } else { None })
        .execute(&mut *tx)
        .await?;
    if status == "failed" {
        message(
            &mut tx,
            tid,
            "Rally",
            r.get("agent"),
            "error",
            body,
            Some(&format!("error:{rid}")),
        )
        .await?;
    }
    archive_if_idle(&mut tx, tid).await?;
    notify(
        &mut tx,
        r.get("dispatcher"),
        tid,
        msg,
        Some(rid),
        status,
        &format!("{name} · {status}"),
    )
    .await?;
    if let Some(n) = msg {
        sqlx::query("INSERT INTO notifications(person,thread,message,run,reason,summary) SELECT person,$1,$2,$3,'following',$4 FROM subscriptions WHERE thread=$1 AND mode='all' AND can_read(person,$5) AND person!=$6").bind(tid).bind(n).bind(rid).bind(format!("{name} replied")).bind(r.get::<String,_>("mission")).bind(r.get::<String,_>("dispatcher")).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    let _ = app.events.send(r.get::<String, _>("mission"));
    Ok(())
}

fn question_fields(prompt: &Value) -> Vec<(String, String)> {
    if let Some(list) = prompt.as_array().or_else(|| prompt["questions"].as_array()) {
        return list
            .iter()
            .enumerate()
            .map(|(i, item)| {
                let key = item["id"]
                    .as_str()
                    .map(str::to_string)
                    .unwrap_or_else(|| i.to_string());
                let title = item["question"]
                    .as_str()
                    .or(item["title"].as_str())
                    .unwrap_or(&key);
                (key.clone(), title.to_string())
            })
            .collect();
    }
    let properties = prompt["requestedSchema"]["properties"]
        .as_object()
        .or_else(|| prompt["schema"]["properties"].as_object());
    if let Some(properties) = properties {
        return properties
            .iter()
            .map(|(k, v)| (k.clone(), v["title"].as_str().unwrap_or(k).to_string()))
            .collect();
    }
    vec![(
        "answer".into(),
        prompt["message"].as_str().unwrap_or("Question").into(),
    )]
}

pub fn question_text(prompt: &Value) -> String {
    question_fields(prompt)
        .into_iter()
        .map(|(_, title)| title)
        .collect::<Vec<_>>()
        .join("\n")
}

async fn answer_question(app: &App, a: &Actor, run: &Value, d: &Value) -> Result<()> {
    let rid = field(run, "id")?;
    let qid = field(d, "question")?;
    let mut tx = app.db.begin().await?;
    let q = sqlx::query(
        "SELECT request,prompt FROM questions WHERE id=$1 AND run=$2 AND answer IS NULL FOR UPDATE",
    )
    .bind(qid)
    .bind(rid)
    .fetch_optional(&mut *tx)
    .await?
    .ok_or_else(|| anyhow::anyhow!("Question already resolved or missing"))?;
    let prompt: Value = q.get("prompt");
    let answer = d["answer"]
        .as_object()
        .ok_or_else(|| anyhow::anyhow!("Expected answers keyed by question ID"))?;
    let mut replies = Vec::new();
    let mut lines = Vec::new();
    for (key, title) in question_fields(&prompt) {
        let value = answer
            .get(&key)
            .ok_or_else(|| anyhow::anyhow!("Missing answer for {title}"))?;
        let text = if let Some(items) = value["answers"].as_array() {
            items
                .iter()
                .filter_map(Value::as_str)
                .collect::<Vec<_>>()
                .join(", ")
        } else {
            value
                .as_str()
                .map(str::to_string)
                .unwrap_or_else(|| value.to_string())
        };
        if text.trim().is_empty() {
            bail!("Empty answer for {title}");
        }
        lines.push(format!("{title} — {text}"));
        replies.push(json!({"questionItemId":qid.strip_prefix(&format!("{rid}-")).unwrap_or(qid),"question":title,"answer":text}));
    }
    let body = lines.join("\n");
    let asynchronous = q.get::<Value, _>("request").is_null();
    if asynchronous {
        let post = json!({"thread":run["thread"],"body":body,"mentions":[run["agent"]],"key":qid});
        let t = thread(app, a, &post, true).await?;
        let message = post_hosted(app, a, &post, &t, &mut tx).await?;
        sqlx::query("UPDATE messages SET native_reply=$2 WHERE id=$1")
            .bind(message["id"].as_i64())
            .bind(json!(replies))
            .execute(&mut *tx)
            .await?;
    } else {
        let changed = sqlx::query("UPDATE runs SET readers=ARRAY(SELECT DISTINCT unnest(readers || ARRAY[$2::text])) WHERE id=$1 AND status='working'").bind(rid).bind(&a.uid).execute(&mut *tx).await?;
        if changed.rows_affected() != 1 {
            bail!("Run ended");
        }
        message(
            &mut tx,
            field(run, "working_thread")?,
            &a.name,
            &a.uid,
            "rally",
            &body,
            Some(qid),
        )
        .await?;
    }
    sqlx::query("UPDATE questions SET answer=$1,answered_by=$2,sent=$3 WHERE id=$4")
        .bind(&d["answer"])
        .bind(&a.uid)
        .bind(asynchronous)
        .bind(qid)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    let _ = app.events.send(field(run, "mission")?.to_owned());
    Ok(())
}

async fn capture(app: &App, a: &Actor, d: &Value) -> Result<Value> {
    let mid = mission(app, a, field(d, "mission")?).await?;
    if sqlx::query_scalar::<_, bool>("SELECT kind='bot' FROM missions WHERE id=$1")
        .bind(&mid)
        .fetch_one(&app.db)
        .await?
    {
        bail!("Use the existing bot chat");
    }
    let source = field(d, "source")?;
    let ext = format!("{}:{source}:{}", a.uid, field(d, "session")?);
    let mut tx = app.db.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock(hashtext($1))")
        .bind(&mid)
        .execute(&mut *tx)
        .await?;
    let existing: Option<String> =
        sqlx::query_scalar("SELECT title FROM threads WHERE mission=$1 AND external_key=$2")
            .bind(&mid)
            .bind(&ext)
            .fetch_optional(&mut *tx)
            .await?;
    let title = match existing {
        Some(title) => title,
        None => {
            conversations::unique_title(
                &mut tx,
                &mid,
                d["native_title"]
                    .as_str()
                    .or(d["title"].as_str())
                    .unwrap_or(source),
                None,
            )
            .await?
        }
    };
    let tid:String=sqlx::query_scalar("INSERT INTO threads(id,mission,title,kind,external_key,creator) VALUES($1,$2,$3,'external',$4,$5) ON CONFLICT(mission,external_key) DO UPDATE SET external_key=excluded.external_key RETURNING id").bind(id("th")).bind(&mid).bind(title).bind(ext).bind(&a.uid).fetch_one(&mut *tx).await?;
    if let Some(title) = d["native_title"].as_str().filter(|s| !s.trim().is_empty()) {
        let old: Option<String> =
            sqlx::query_scalar("SELECT title FROM threads WHERE id=$1 AND NOT native_titled")
                .bind(&tid)
                .fetch_optional(&mut *tx)
                .await?;
        if let Some(old) = old {
            let title = if old.eq_ignore_ascii_case(title) {
                title.into()
            } else {
                conversations::unique_title(&mut tx, &mid, title, Some(&tid)).await?
            };
            sqlx::query("UPDATE threads SET native_titled=true,title=$2 WHERE id=$1")
                .bind(&tid)
                .bind(title)
                .execute(&mut *tx)
                .await?;
        }
    }
    let who = if d["role"] == "user" { &a.name } else { source };
    let n = message(
        &mut tx,
        &tid,
        who,
        &a.uid,
        source,
        field(d, "body")?,
        Some(field(d, "key")?),
    )
    .await?;
    if let Some(n) = n {
        let shas = d["commits"]
            .as_object()
            .into_iter()
            .flatten()
            .filter(|(name, v)| {
                rally_teams::slug(name).is_ok()
                    && v.as_str().is_some_and(|s| {
                        matches!(s.len(), 40 | 64) && s.bytes().all(|b| b.is_ascii_hexdigit())
                    })
            })
            .collect::<std::collections::BTreeMap<_, _>>();
        sqlx::query("UPDATE messages SET commits=$2 WHERE id=$1")
            .bind(n)
            .bind(json!(shas))
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    let _ = app.events.send(mid);
    Ok(json!({"id":n,"thread":tid}))
}

pub async fn call(app: &App, a: &Actor, op: &str, d: &Value) -> Result<Value> {
    let db = &app.db;
    match op {
        "post" => post(app, a, d).await,
        "capture" => capture(app, a, d).await,
        "thread.list" => {
            let mid = mission(app, a, field(d, "mission")?).await?;
            rows(db,"SELECT to_jsonb(t) FROM threads t WHERE mission=$1 AND (kind!='working' OR EXISTS(SELECT 1 FROM missions WHERE id=$1 AND kind='mission')) AND NOT ephemeral AND NOT archived ORDER BY (kind='main') DESC,created DESC",&[&mid]).await
        }
        "thread.create" | "thread.fork" | "thread.side" => {
            conversations::create(app, a, op, d).await
        }
        "thread.model" => conversations::model(app, a, d).await,
        "loop.continue" => conversations::release(app, a, d).await,
        "thread.rename" | "thread.subscribe" | "thread.seen" => {
            let t = thread(app, a, d, op == "thread.rename").await?;
            let tid = field(&t, "id")?;
            match op {
                "thread.rename" => {
                    conversations::rename(app, tid, field(&t, "mission")?, field(d, "title")?)
                        .await?;
                }
                "thread.subscribe" => {
                    let mode = field(d, "mode")?;
                    if !["all", "participating", "muted"].contains(&mode) {
                        bail!("Unknown subscription mode");
                    }
                    execute(db,"INSERT INTO subscriptions(person,thread,mode) VALUES($1,$2,$3) ON CONFLICT(person,thread) DO UPDATE SET mode=excluded.mode",&[&a.uid,tid,mode]).await?;
                }
                _ => {
                    let mut tx = db.begin().await?;
                    let through: i64=sqlx::query_scalar("SELECT coalesce(max(id),0) FROM messages WHERE thread=$1 AND NOT silent AND ($2::bigint IS NULL OR id<=$2)").bind(tid).bind(d["message"].as_i64()).fetch_one(&mut *tx).await?;
                    sqlx::query("INSERT INTO subscriptions(person,thread,mode,seen) VALUES($1,$2,'participating',$3) ON CONFLICT(person,thread) DO UPDATE SET seen=greatest(subscriptions.seen,excluded.seen)").bind(&a.uid).bind(tid).bind(through).execute(&mut *tx).await?;
                    sqlx::query("UPDATE notifications SET seen=true WHERE person=$1 AND thread=$2 AND (message IS NULL OR message<=$3)").bind(&a.uid).bind(tid).bind(through).execute(&mut *tx).await?;
                    tx.commit().await?;
                }
            }
            Ok(json!({"id":tid}))
        }
        "read" | "thread.show" => {
            let t = thread(app, a, d, false).await?;
            let tid = field(&t, "id")?;
            let limit = if op == "read" && d["limit"].is_null() {
                None
            } else {
                Some(d["limit"].as_i64().unwrap_or(60).clamp(1, 200))
            };
            let messages:Vec<Value>=sqlx::query_scalar("SELECT data FROM (SELECT id,to_jsonb(m)-'embedding'-'origin_key'-'native_reply' AS data FROM messages m WHERE thread=$1 AND NOT silent AND ($2::bigint IS NULL OR id<$2) AND ($3::bigint IS NULL OR id>$3) ORDER BY CASE WHEN $3::bigint IS NULL THEN -id ELSE id END LIMIT $4) page ORDER BY id")
                .bind(tid).bind(d["before"].as_i64()).bind(d["after"].as_i64()).bind(limit).fetch_all(db).await?;
            let ids: Vec<i64> = messages.iter().filter_map(|m| m["id"].as_i64()).collect();
            let people=rows(db,"SELECT jsonb_build_object('id',p.principal,'name',coalesce(u.name,a.name,r.name),'model',coalesce(s.model,b.model),'effort',coalesce(s.effort,b.effort)) FROM participants p JOIN threads t ON t.id=p.thread LEFT JOIN people u ON u.id=principal LEFT JOIN agents a ON a.id=principal LEFT JOIN routines r ON r.id=principal LEFT JOIN agent_bindings b ON b.agent=p.principal AND b.mission=t.mission LEFT JOIN sessions s ON s.thread=p.thread AND s.agent=p.principal WHERE p.thread=$1",&[tid]).await?;
            let runs:Vec<Value>=sqlx::query_scalar("SELECT jsonb_build_object('id',r.id,'trigger',r.trigger,'status',r.status,'updated',r.updated,'started',r.started,'agent',s.agent,'name',a.name,'error',r.error,'has_questions',EXISTS(SELECT 1 FROM questions q WHERE q.run=r.id AND q.answer IS NULL)) FROM runs r JOIN sessions s ON s.id=r.session JOIN agents a ON a.id=s.agent WHERE s.thread=$1 AND (r.trigger=ANY($2) OR r.status IN ('queued','working','waiting','continuing','interrupted','stopping') OR r.id IN (SELECT origin_key FROM messages WHERE thread=$1 AND id=ANY($2)) OR ($3::boolean AND r.trigger IN (SELECT id FROM messages WHERE thread=$1 AND silent))) ORDER BY r.created DESC").bind(tid).bind(&ids).bind(limit.is_none()).fetch_all(db).await?;
            let requests=rows(db,"SELECT to_jsonb(q)||jsonb_build_object('agent',a.name,'dispatcher',r.dispatcher) FROM access_requests q JOIN runs r ON r.id=q.run JOIN sessions s ON s.id=r.session JOIN agents a ON a.id=s.agent WHERE s.thread=$1 AND q.decision IS NULL ORDER BY q.created",&[tid]).await?;
            let held:Option<i64>=sqlx::query_scalar("SELECT trigger FROM runs WHERE status='held' AND trigger=(SELECT max(id) FROM messages WHERE thread=$1) LIMIT 1").bind(tid).fetch_optional(db).await?;
            let mode: Option<String> =
                sqlx::query_scalar("SELECT mode FROM subscriptions WHERE thread=$1 AND person=$2")
                    .bind(tid)
                    .bind(&a.uid)
                    .fetch_optional(db)
                    .await?;
            Ok(
                json!({"thread":t,"messages":messages,"participants":people,"runs":runs,"requests":requests,"held":held,"more":limit.is_some_and(|n|messages.len()==n as usize),"subscription":mode.unwrap_or_else(||"participating".into())}),
            )
        }
        "run.list" => {
            let mid = mission(app, a, field(d, "mission")?).await?;
            rows(db,"SELECT to_jsonb(v) FROM (SELECT r.id,r.status,s.thread,s.agent,a.name,r.trigger,r.created FROM runs r JOIN sessions s ON s.id=r.session JOIN threads t ON t.id=s.thread JOIN agents a ON a.id=s.agent WHERE t.mission=$1 AND NOT t.ephemeral ORDER BY r.created DESC) v",&[&mid]).await
        }
        "run.show" | "run.stop" | "run.steer" | "run.answer" => {
            let rid = field(d, "run")?;
            let mut r=one(db,"SELECT (to_jsonb(r)-'token_digest'-'readers'-'grants'-'instructions'-'ceiling')||jsonb_build_object('thread',s.thread,'agent',s.agent,'name',a.name,'mission',t.mission,'final',(SELECT body FROM messages WHERE thread=s.thread AND origin_key=r.id)) FROM runs r JOIN sessions s ON s.id=r.session JOIN threads t ON t.id=s.thread JOIN agents a ON a.id=s.agent WHERE r.id=$1",&[rid]).await?;
            thread(app, a, &json!({"thread":r["thread"]}), op != "run.show").await?;
            if op == "run.stop" {
                let mut tx = db.begin().await?;
                lock_run_thread(&mut tx, rid).await?;
                sqlx::query("UPDATE runs SET status=CASE WHEN status='working' THEN 'stopping' ELSE 'stopped' END WHERE id=$1 AND status IN ('queued','waiting','working','interrupted','continuing')").bind(rid).execute(&mut *tx).await?;
                archive_if_idle(&mut tx, field(&r, "thread")?).await?;
                tx.commit().await?;
            }
            if op == "run.steer" {
                return steer_side(app, a, rid, d).await;
            }
            if op == "run.answer" {
                answer_question(app, a, &r, d).await?;
            }
            r["activity"]=rows(db,"SELECT jsonb_build_object('id',id,'author',author,'body',body,'source',source) FROM messages WHERE thread=$1 AND NOT silent ORDER BY id",&[opt(&r,"working_thread")]).await?;
            r["questions"] = rows(
                db,
                "SELECT to_jsonb(q)-'request' FROM questions q WHERE run=$1 ORDER BY id",
                &[rid],
            )
            .await?;
            Ok(r)
        }
        _ => bail!("Unknown operation {op}"),
    }
}
