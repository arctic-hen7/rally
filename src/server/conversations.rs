use super::*;
use anyhow::Context;
use sqlx::{Postgres, Transaction};

pub async fn unique_title(
    tx: &mut Transaction<'_, Postgres>,
    mid: &str,
    title: &str,
    except: Option<&str>,
) -> Result<String> {
    sqlx::query("SELECT pg_advisory_xact_lock(hashtext($1))")
        .bind(mid)
        .execute(&mut **tx)
        .await?;
    let names: Vec<String> =
        sqlx::query_scalar("SELECT lower(title) FROM threads WHERE mission=$1 AND kind!='working' AND id IS DISTINCT FROM $2")
            .bind(mid).bind(except)
            .fetch_all(&mut **tx)
            .await?;
    if !names.contains(&title.to_lowercase()) {
        return Ok(title.into());
    }
    let base = title
        .rsplit_once(" #")
        .filter(|(_, n)| n.parse::<u64>().is_ok())
        .map(|(base, _)| base)
        .unwrap_or(title);
    for n in 2.. {
        let candidate = format!("{base} #{n}");
        if !names.contains(&candidate.to_lowercase()) {
            return Ok(candidate);
        }
    }
    unreachable!()
}

pub async fn rename(app: &App, tid: &str, mid: &str, title: &str) -> Result<()> {
    let mut tx = app.db.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock(hashtext($1))")
        .bind(mid)
        .execute(&mut *tx)
        .await?;
    if sqlx::query_scalar::<_,bool>("SELECT EXISTS(SELECT 1 FROM threads WHERE mission=$1 AND id<>$2 AND kind!='working' AND lower(title)=lower($3))").bind(mid).bind(tid).bind(title).fetch_one(&mut *tx).await? { bail!("That title is already in use"); }
    sqlx::query("UPDATE threads SET title=$2,auto_title=false,native_titled=true WHERE id=$1")
        .bind(tid)
        .bind(title)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    let _ = app.events.send(mid.into());
    Ok(())
}

pub async fn create(app: &App, a: &Actor, op: &str, d: &Value) -> Result<Value> {
    let source = if op == "thread.create" {
        None
    } else {
        Some(thread(app, a, d, false).await?)
    };
    let mid = match &source {
        Some(t) => field(t, "mission")?.into(),
        None => mission(app, a, field(d, "mission")?).await?,
    };
    let m = one(
        &app.db,
        "SELECT to_jsonb(m) FROM missions m WHERE id=$1",
        &[&mid],
    )
    .await?;
    let side = op == "thread.side";
    let fresh = side && d["fresh"] == true;
    if fresh && !d["message"].is_null() {
        bail!("Choose a fresh session or a message to fork from");
    }
    let history = source.as_ref().filter(|_| !fresh);
    if m["kind"] == "bot" && op == "thread.create" {
        bail!("Use a side chat for a bot conversation")
    }
    if let Some(t) = &source {
        if t["kind"] == "working" {
            bail!("Choose the conversation that owns this run")
        }
        if a.scope.is_some() && t["id"] != a.scope.as_ref().unwrap().origin {
            policy::require(app, a, "read", field(t, "id")?).await?;
        }
    }
    let tid = id("th");
    let supplied = d["title"].as_str().filter(|s| !s.trim().is_empty());
    let mut tx = app.db.begin().await?;
    // Sharing and creating conversations serialize on the same mission
    sqlx::query("SELECT id FROM missions WHERE id=$1 FOR UPDATE")
        .bind(&mid)
        .execute(&mut *tx)
        .await?;
    if !sqlx::query_scalar::<_, bool>("SELECT can_read($1,$2)")
        .bind(&a.uid)
        .bind(&mid)
        .fetch_one(&mut *tx)
        .await?
    {
        bail!("Access denied");
    }
    let base = if let Some(t) = &source {
        format!(
            "{} · {}",
            field(t, "title")?,
            if side { "side chat" } else { "fork" }
        )
    } else {
        "New chat".into()
    };
    let title = if let Some(name) = supplied {
        if unique_title(&mut tx, &mid, name, None).await? != name {
            bail!("That title is already in use")
        }
        name.to_owned()
    } else {
        unique_title(&mut tx, &mid, &base, None).await?
    };
    sqlx::query("INSERT INTO threads(id,mission,title,kind,creator,ephemeral,auto_title) VALUES($1,$2,$3,'hosted',$4,$5,$6)").bind(&tid).bind(&mid).bind(title).bind(&a.uid).bind(side).bind(supplied.is_none() && source.is_none() && m["kind"]=="workspace").execute(&mut *tx).await?;
    if let Some(source) = history {
        sqlx::query("INSERT INTO messages(thread,author,actor,source,body,created,links,commits) SELECT $1,author,actor,source,body,created,links,commits FROM messages WHERE thread=$2 AND NOT silent AND ($3::bigint IS NULL OR id<=$3) ORDER BY id").bind(&tid).bind(field(source,"id")?).bind(d["message"].as_i64()).execute(&mut *tx).await?;
    }
    sqlx::query("INSERT INTO participants VALUES($1,$2)")
        .bind(&tid)
        .bind(&a.uid)
        .execute(&mut *tx)
        .await?;
    if let Some(agent) = m["agent"].as_str() {
        sqlx::query("INSERT INTO participants VALUES($1,$2)")
            .bind(&tid)
            .bind(agent)
            .execute(&mut *tx)
            .await?;
    } else if let Some(t) = &source {
        sqlx::query("INSERT INTO participants SELECT $1,p.principal FROM participants p JOIN members m ON m.principal=p.principal AND m.mission=$3 JOIN agents a ON a.id=p.principal WHERE p.thread=$2").bind(&tid).bind(field(t,"id")?).bind(&mid).execute(&mut *tx).await?;
    }
    if let Some(source) = history
        && d["message"].is_null()
    {
        // A collaborator forks the shared transcript. Native history can also contain private steering
        let snapshots=sqlx::query("SELECT s.id,s.agent,s.rollout,s.model,s.effort FROM sessions s JOIN runs r ON r.session=s.id JOIN messages last ON last.origin_key=r.id AND last.thread=s.thread WHERE s.thread=$1 AND r.dispatcher=$2 AND r.status='done' AND s.rollout IS NOT NULL AND last.id=(SELECT max(id) FROM messages WHERE thread=s.thread AND NOT silent) AND NOT EXISTS(SELECT 1 FROM runs busy WHERE busy.session=s.id AND busy.status IN ('queued','working','continuing','interrupted','stopping')) AND NOT EXISTS(SELECT 1 FROM runs other WHERE other.session=s.id AND other.dispatcher<>$2)").bind(field(source,"id")?).bind(&a.uid).fetch_all(&mut *tx).await?;
        for snapshot in snapshots {
            let source = snapshot.get::<&str, _>("id");
            let home = runtime::home(app, source);
            let recorded = runtime::rollout(app, source, snapshot.get("rollout")).await?;
            let Ok(path) = tokio::fs::canonicalize(recorded).await else {
                continue;
            };
            if !path.starts_with(home.join("sessions"))
                || path.extension().is_none_or(|ext| ext != "jsonl")
            {
                continue;
            }
            let session = id("ss");
            // The snapshot stays in the native sessions tree, where Codex resolves the source ID
            let relative = std::path::Path::new("sessions/forks")
                .join(&session)
                .join(path.file_name().context("Missing rollout name")?);
            let copy = runtime::home(app, &session).join(&relative);
            tokio::fs::create_dir_all(copy.parent().context("Missing rollout directory")?).await?;
            tokio::fs::copy(&path, &copy).await?;
            sqlx::query("INSERT INTO sessions(id,thread,agent,model,effort,fork_path,fork_through) VALUES($1,$2,$3,$4,$5,$6,(SELECT coalesce(max(id),0) FROM messages WHERE thread=$2))").bind(&session).bind(&tid).bind(snapshot.get::<&str,_>("agent")).bind(snapshot.get::<Option<&str>,_>("model")).bind(snapshot.get::<Option<&str>,_>("effort")).bind(relative.to_string_lossy().as_ref()).execute(&mut *tx).await?;
        }
    }
    if side && let Some(issuer) = a.run.as_ref().or(a.job.as_ref()) {
        sqlx::query("INSERT INTO access_grants(id,origin,target,role,actions,issuer) VALUES($1,$2,$3,'side-session',ARRAY['post','dispatch','read','thread.show'],$4)").bind(id("gr")).bind(issuer).bind(&tid).bind(&a.uid).execute(&mut *tx).await?;
    }
    tx.commit().await?;
    let _ = app.events.send(mid);
    Ok(json!({"id":tid}))
}

pub async fn model(app: &App, a: &Actor, d: &Value) -> Result<Value> {
    let t = thread(app, a, d, true).await?;
    let tid = field(&t, "id")?;
    let row=sqlx::query("INSERT INTO sessions(id,thread,agent,model,effort) SELECT $1,$2,p.principal,$4,$5 FROM participants p JOIN agents a ON a.id=p.principal WHERE p.thread=$2 AND p.principal=$3 ON CONFLICT(thread,agent) DO UPDATE SET model=excluded.model,effort=excluded.effort RETURNING id")
        .bind(id("ss")).bind(tid).bind(field(d,"agent")?).bind(field(d,"model")?).bind(field(d,"effort")?).fetch_optional(&app.db).await?;
    if row.is_none() {
        bail!("Choose an agent in this conversation")
    }
    let _ = app.events.send(field(&t, "mission")?.into());
    Ok(json!({"updated":true}))
}
pub async fn title(app: &App, tid: &str, mid: &str, body: &str) -> Result<()> {
    if !sqlx::query_scalar::<_, bool>("SELECT auto_title FROM threads WHERE id=$1")
        .bind(tid)
        .fetch_one(&app.db)
        .await?
    {
        return Ok(());
    }
    let root = tempfile::TempDir::new_in(&app.root)?;
    let prompt = format!(
        "Write a short chat title for this first message. Return only the title.\n{}",
        body.chars().take(2000).collect::<String>()
    );
    let mut request = prompt.clone();
    for attempt in 1..=3 {
        let candidate = runtime::small_model(app, root.path(), &request, vec![]).await?;
        let Some(title) = candidate
            .trim()
            .lines()
            .last()
            .map(|s| s.trim().trim_matches('"'))
            .filter(|s| !s.is_empty())
        else {
            return Ok(());
        };
        let title = title.chars().take(100).collect::<String>();
        let mut tx = app.db.begin().await?;
        let available = unique_title(&mut tx, mid, &title, Some(tid)).await?;
        if available != title && attempt < 3 {
            request = format!(
                "{prompt}\nDo not use {title:?}. That title is taken. Rephrase it minimally."
            );
            continue;
        }
        sqlx::query("UPDATE threads SET title=$2,auto_title=false WHERE id=$1 AND auto_title")
            .bind(tid)
            .bind(available)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        let _ = app.events.send(mid.into());
        break;
    }
    Ok(())
}

pub async fn release(app: &App, a: &Actor, d: &Value) -> Result<Value> {
    let t = thread(app, a, d, true).await?;
    let tid = field(&t, "id")?;
    let msg = d["message"].as_i64().context("Choose the held message")?;
    let mut tx = app.db.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock(hashtext($1))")
        .bind(tid)
        .execute(&mut *tx)
        .await?;
    let latest: Option<i64> = sqlx::query_scalar("SELECT max(id) FROM messages WHERE thread=$1")
        .bind(tid)
        .fetch_one(&mut *tx)
        .await?;
    if latest != Some(msg) {
        bail!("A newer message has arrived")
    }
    // Releasing a run resets its budget and preserves its original authority
    let runs: Vec<String> =
        sqlx::query_scalar("UPDATE runs SET status='waiting',root_event=trigger WHERE trigger=$1 AND status='held' RETURNING id")
            .bind(msg)
            .fetch_all(&mut *tx)
            .await?;
    if runs.is_empty() {
        bail!("No held dispatch")
    }
    sqlx::query("UPDATE threads SET archived=false WHERE id=$1 AND archived AND ephemeral")
        .bind(tid)
        .execute(&mut *tx)
        .await?;
    let result = json!({"id":msg,"runs":runs});
    tx.commit().await?;
    let _ = app.events.send(field(&t, "mission")?.into());
    Ok(result)
}
