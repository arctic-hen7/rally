use super::*;
use base64::{Engine, engine::general_purpose::STANDARD};
use rally_teams::slug;
use sqlx::{PgConnection, Postgres, Transaction};
use std::path::{Component, Path};
use tokio::process::Command;

pub const RALLY_SKILL: &str = include_str!("../../runtime/skills/rally/SKILL.md");

/// A skill's details, with a warning when an imported directory has no root `SKILL.md`. Its nested
/// skills reach only harnesses that discover skills recursively.
const DETAILS: &str = "to_jsonb(s)-'files'||jsonb_strip_nulls(jsonb_build_object('warning',\
    CASE WHEN s.remote IS NOT NULL AND NOT s.files ? 'SKILL.md' THEN 'This directory has no \
    SKILL.md at its root. Codex finds the skills nested in it, but Claude Code only loads \
    top-level skills, so local Claude sessions won''t see them.' END))";

pub fn relative(s: &str) -> Result<&str> {
    if s.is_empty()
        || !Path::new(s)
            .components()
            .all(|c| matches!(c, Component::Normal(_)))
    {
        bail!("Invalid skill path");
    }
    Ok(s)
}
async fn git(dir: &Path, env: &[(String, String)], args: &[&str]) -> Result<Vec<u8>> {
    let out = Command::new("git")
        .args([
            "-c",
            "core.hooksPath=/dev/null",
            "-c",
            "protocol.ext.allow=never",
        ])
        .envs(env.iter().cloned())
        .current_dir(dir)
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .kill_on_drop(true)
        .output()
        .await?;
    if !out.status.success() {
        bail!(
            "Git skill fetch failed: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        );
    }
    Ok(out.stdout)
}
async fn load(app: &App, sid: &str, reconnect: Option<(&str, Option<&str>, &str)>) -> Result<()> {
    let _guard = app.skill_lock.lock().await;
    let mut tx = app.db.begin().await?;
    if let Some((owner, Some(connection), _)) = reconnect {
        sqlx::query("SELECT id FROM git_connections WHERE id=$1 AND owner_id=$2 FOR KEY SHARE")
            .bind(connection)
            .bind(owner)
            .fetch_one(&mut *tx)
            .await?;
    }
    let mut s: Value = sqlx::query_scalar(
        "SELECT to_jsonb(s)-'files' FROM skills s WHERE id=$1 AND remote IS NOT NULL FOR UPDATE",
    )
    .bind(sid)
    .fetch_one(&mut *tx)
    .await?;
    if s["git_paused"] == true && reconnect.is_none() {
        return Ok(());
    }
    if let Some((owner, connection, upstream)) = reconnect {
        s["upstream"] = json!(upstream);
        sqlx::query(
            "UPDATE skills SET git_owner=$2,connection=$3,upstream=$4,git_paused=false WHERE id=$1",
        )
        .bind(sid)
        .bind(owner)
        .bind(connection)
        .bind(upstream)
        .execute(&mut *tx)
        .await?;
    }
    let (owner, connection) = reconnect.map(|(o, c, _)| (o, c)).unwrap_or((
        s["git_owner"].as_str().unwrap_or(field(&s, "creator")?),
        s["connection"].as_str(),
    ));
    let result = fetch_snapshot(app, &mut tx, &s, owner, connection).await;
    if let Err(error) = &result {
        if reconnect.is_some() {
            return result;
        }
        let details = error.to_string();
        let paused =
            details.contains("returned error: 403") || details.contains("returned error: 404");
        sqlx::query("UPDATE skills SET sync_error=$2,git_paused=$3 WHERE id=$1")
            .bind(sid)
            .bind(details)
            .bind(paused)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    result
}

async fn fetch_snapshot(
    app: &App,
    tx: &mut Transaction<'_, Postgres>,
    s: &Value,
    owner: &str,
    connection: Option<&str>,
) -> Result<()> {
    let sid = field(s, "id")?;
    let url = field(s, "remote")?;
    let dir = app.root.join("library").join(sid);
    tokio::fs::create_dir_all(&dir).await?;
    if !dir.join("HEAD").exists() {
        git(&dir, &[], &["init", "--bare", "."]).await?;
    }
    let branch = s["ref"]
        .as_str()
        .filter(|v| !v.is_empty())
        .unwrap_or("HEAD");
    if branch.starts_with('-') {
        bail!("Invalid skill ref");
    }
    let lease = connections::source(
        app,
        url,
        s["upstream"].as_str().unwrap_or(url),
        owner,
        connection,
    );
    git(
        &dir,
        &lease.env(),
        &["fetch", "--depth=1", "--", &lease.url("repo"), branch],
    )
    .await?;
    let rev = String::from_utf8(git(&dir, &[], &["rev-parse", "FETCH_HEAD"]).await?)?
        .trim()
        .to_string();
    if s["revision"] == rev {
        sqlx::query("UPDATE skills SET sync_error=NULL,last_fetch=now() WHERE id=$1")
            .bind(sid)
            .execute(&mut **tx)
            .await?;
        return Ok(());
    }
    let sub = opt(s, "path");
    let tree = if sub.is_empty() {
        rev.clone()
    } else {
        format!("{rev}:{}", relative(sub)?)
    };
    let listing = String::from_utf8(git(&dir, &[], &["ls-tree", "-r", "-z", &tree]).await?)?;
    let mut bundle = json!({});
    // A directory is one skill with SKILL.md at its root, or a collection of nested skills,
    // which harnesses such as Codex discover recursively
    let mut body = None;
    let mut nested = vec![];
    let mut size = 0_usize;
    for row in listing.split('\0').filter(|s| !s.is_empty()) {
        let (meta, path) = row
            .split_once('\t')
            .ok_or_else(|| anyhow::anyhow!("Malformed Git tree"))?;
        relative(path)?;
        let mut parts = meta.split_whitespace();
        let mode = parts.next().unwrap_or("");
        if !["100644", "100755"].contains(&mode) {
            continue;
        }
        let object = meta.split_whitespace().last().unwrap();
        let n: usize = String::from_utf8(git(&dir, &[], &["cat-file", "-s", object]).await?)?
            .trim()
            .parse()?;
        size += n;
        if size > 8 * 1024 * 1024 {
            bail!("Skill bundle exceeds 8 MiB");
        }
        let data = git(&dir, &[], &["cat-file", "blob", object]).await?;
        if path == "SKILL.md" {
            body = Some(String::from_utf8(data.clone())?);
        } else if let Some(parent) = path.strip_suffix("/SKILL.md") {
            let name = frontmatter(&String::from_utf8_lossy(&data))["name"]
                .as_str()
                .map(str::to_owned);
            nested.push(name.unwrap_or_else(|| parent.rsplit('/').next().unwrap().to_owned()));
        }
        bundle[path] = json!({"data":STANDARD.encode(data),"executable":mode=="100755"});
    }
    let description = match &body {
        Some(body) => opt(&frontmatter(body), "description").to_owned(),
        None if nested.is_empty() => bail!("The selected Git directory contains no SKILL.md"),
        None => format!("Skills: {}", nested.join(", ")),
    };
    sqlx::query(
        "UPDATE skills SET body=$2,revision=$3,files=$4,description=$5,sync_error=NULL,last_fetch=now() WHERE id=$1 AND NOT git_paused",
    )
    .bind(sid)
    .bind(body.unwrap_or_default())
    .bind(rev)
    .bind(bundle)
    .bind(description)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

/// The YAML frontmatter of a `SKILL.md`, or null without one.
fn frontmatter(text: &str) -> Value {
    text.strip_prefix("---\n")
        .and_then(|s| s.split_once("\n---"))
        .and_then(|(meta, _)| serde_yaml_ng::from_str(meta).ok())
        .unwrap_or(Value::Null)
}

pub async fn refresh(app: &App) -> Result<()> {
    let imports: Vec<String> =
        sqlx::query_scalar("SELECT id FROM skills WHERE remote IS NOT NULL AND NOT git_paused")
            .fetch_all(&app.db)
            .await?;
    for sid in imports {
        if let Err(error) = load(app, &sid, None).await {
            eprintln!("Skill {sid}: {error}");
        }
    }
    Ok(())
}

pub async fn attachment_target(app: &App, a: &Actor, reference: &str) -> Result<String> {
    let input = reference.trim_start_matches('#');
    let agent: Option<String> = sqlx::query_scalar(
        "SELECT id FROM agents WHERE id=$1 OR name=$1 ORDER BY (id=$1) DESC LIMIT 1",
    )
    .bind(input.trim_start_matches('@'))
    .fetch_optional(&app.db)
    .await?;
    if let Some(agent) = agent {
        access::manager(app, a, &agent).await?;
        Ok(agent)
    } else {
        mission(app, a, input).await
    }
}

pub async fn call(app: &App, a: &Actor, op: &str, d: &Value) -> Result<Value> {
    match op{
        "skill.list"=>rows(&app.db,"SELECT to_jsonb(s)-'files'-'body'||jsonb_build_object('introduce',can_introduce($1,id)) FROM skills s WHERE can_discover($1,id) ORDER BY name",&[&a.uid]).await,
        "skill.show"=>one(&app.db,&format!("SELECT {DETAILS} FROM skills s WHERE (id=$1 OR name=$1) AND can_discover($2,id)"),&[field(d,"skill")?,&a.uid]).await,
        "skill.bundle"=>{
            let mid=mission(app,a,field(d,"mission")?).await?;
            bundle(app,&mid,"").await
        }
        "skill.create"|"skill.import"=>{
            let name=slug(field(d,"name")?)?;if matches!(name,"rally"|"rally-bot"){bail!("The rally skill is built in");}
            let sid=id("sk");
            let (upstream,cid)=if op=="skill.import"{
                let url=field(d,"remote")?;
                let upstream=routing::resolve(&app.db,url).await?;
                let cid=connections::selected(app,a,url,&upstream,d["connection"].as_str().filter(|s|!s.is_empty())).await?;
                connections::validate(&app.db,&a.uid,&upstream,cid.as_deref()).await?;
                (Some(upstream),cid)
            }else{field(d,"body")?;field(d,"description")?;if d.get("remote").is_some(){bail!("Use skill import for a Git source");}(None,None)};
            let _guard=if op=="skill.import"{Some(app.skill_lock.lock().await)}else{None};
            let mut tx=app.db.begin().await?;
            let source: Value=sqlx::query_scalar("INSERT INTO skills AS s(id,name,body,remote,ref,path,creator,description,private,git_owner,connection,upstream) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$7,$10,$11) RETURNING to_jsonb(s)-'files'")
                .bind(&sid).bind(name).bind(opt(d,"body")).bind(d["remote"].as_str()).bind(d["ref"].as_str()).bind(d["path"].as_str()).bind(&a.uid).bind(opt(d,"description")).bind(d["private"]==true).bind(&cid).bind(upstream).fetch_one(&mut *tx).await?;
            if op=="skill.import" && let Err(error)=fetch_snapshot(app,&mut tx,&source,&a.uid,cid.as_deref()).await{
                tx.rollback().await?;
                let _=tokio::fs::remove_dir_all(app.root.join("library").join(&sid)).await;
                return Err(error);
            }
            tx.commit().await?;
            let mut created=json!({"id":sid});
            if op=="skill.import"
                && let Some(warning)=one(&app.db,&format!("SELECT {DETAILS} FROM skills s WHERE id=$1"),&[&sid]).await?.get("warning"){
                created["warning"]=warning.clone();
            }
            Ok(created)
        }
        "skill.reconnect"=>{
            let sid=field(d,"skill")?;
            access::manager(app,a,sid).await?;
            let s=one(&app.db,"SELECT to_jsonb(s)-'files' FROM skills s WHERE id=$1 AND remote IS NOT NULL",&[sid]).await?;
            let cid=d["connection"].as_str().filter(|s|!s.is_empty());
            let remote=field(&s,"remote")?;
            let upstream=routing::resolve(&app.db,remote).await?;
            let choice=connections::selected(app,a,remote,&upstream,cid).await?;
            let cid=choice.as_deref();
            connections::validate(&app.db,&a.uid,&upstream,cid).await?;
            load(app,sid,Some((&a.uid,cid,&upstream))).await?;
            Ok(json!({"id":sid}))
        }
        "skill.edit"=>{
            let name=d["name"].as_str().map(slug).transpose()?;
            if d.get("description").is_some(){field(d,"description")?;}
            if matches!(name,Some("rally"|"rally-bot")){bail!("The rally skill is built in");}
            let result=sqlx::query("UPDATE skills SET body=$2,name=COALESCE($5,name),description=COALESCE($6,description) WHERE (id=$1 OR name=$1) AND remote IS NULL AND (creator=$3 OR $4)").bind(field(d,"skill")?).bind(field(d,"body")?).bind(&a.uid).bind(a.owner || a.admin).bind(name).bind(d["description"].as_str()).execute(&app.db).await?;
            if result.rows_affected()==0{bail!("Edit imported skills in Git, or check ownership");}
            Ok(json!({"ok":true}))
        }
        "skill.attach"=>{
            attach(&mut *app.db.acquire().await?,a,field(d,"skill")?,field(d,"target")?,d["confirm"]==true).await?;
            Ok(json!({"ok":true}))
        }
        "skill.detach"=>{
            detach(&mut *app.db.acquire().await?,field(d,"skill")?,field(d,"target")?).await?;
            Ok(json!({"ok":true}))
        }
        _=>bail!("Unknown skill operation")
    }
}

/// Attaches a skill by name or ID. A private skill shares itself and its secrets with everyone who
/// can use the target, so it needs the caller's confirmation.
async fn attach(
    db: &mut PgConnection,
    a: &Actor,
    skill: &str,
    target: &str,
    confirm: bool,
) -> Result<String> {
    let (sid, private): (String, bool) = sqlx::query_as("SELECT id,private FROM skills WHERE (id=$1 OR name=$1) AND can_introduce($2,id) ORDER BY (id=$1) DESC LIMIT 1")
        .bind(skill).bind(&a.uid).fetch_optional(&mut *db).await?.ok_or_else(|| anyhow::anyhow!("Access denied"))?;
    if private && !confirm {
        bail!(
            "Confirm that everyone with access to the target can use this private skill and any secrets it has"
        );
    }
    sqlx::query("INSERT INTO attachments VALUES($1,$2) ON CONFLICT DO NOTHING")
        .bind(&sid)
        .bind(target)
        .execute(db)
        .await?;
    Ok(sid)
}

async fn detach(db: &mut PgConnection, skill: &str, target: &str) -> Result<()> {
    sqlx::query("DELETE FROM attachments WHERE target=$2 AND skill IN (SELECT id FROM skills WHERE id=$1 OR name=$1)").bind(skill).bind(target).execute(db).await?;
    Ok(())
}

/// The skills attached to an agent or mission that the actor can see
pub async fn attached(app: &App, a: &Actor, target: &str) -> Result<Value> {
    rows(&app.db,"SELECT jsonb_build_object('id',s.id,'name',s.name,'description',s.description,'private',s.private) FROM attachments t JOIN skills s ON s.id=t.skill WHERE t.target=$1 AND can_discover($2,s.id) ORDER BY s.name",&[target,&a.uid]).await
}

/// Replaces a target's skills with the list its create or edit form submits. Skills the actor
/// can't see stay attached. Creating the target already authorises attaching skills to it.
pub async fn replace(
    app: &App,
    db: &mut PgConnection,
    a: &Actor,
    target: &str,
    d: &Value,
    created: bool,
) -> Result<()> {
    let Some(list) = d.get("skills") else {
        return Ok(());
    };
    let wanted: Vec<&str> = list
        .as_array()
        .and_then(|list| list.iter().map(Value::as_str).collect())
        .ok_or_else(|| anyhow::anyhow!("Expected a skill list"))?;
    let current: Vec<String> = sqlx::query_scalar(
        "SELECT skill FROM attachments WHERE target=$1 AND can_discover($2,skill)",
    )
    .bind(target)
    .bind(&a.uid)
    .fetch_all(&mut *db)
    .await?;
    let mut kept = Vec::new();
    for skill in wanted {
        if current.iter().any(|sid| sid == skill) {
            kept.push(skill.to_owned());
            continue;
        }
        if !created {
            policy::require(app, a, "skill.attach", target).await?;
        }
        kept.push(attach(db, a, skill, target, d["confirm_skills"] == true).await?);
    }
    for sid in current.iter().filter(|sid| !kept.contains(sid)) {
        policy::require(app, a, "skill.detach", target).await?;
        detach(db, sid, target).await?;
    }
    Ok(())
}

pub async fn bundle(app: &App, mid: &str, agent: &str) -> Result<Value> {
    let mut result =
        json!({"rally":{"SKILL.md":{"data":STANDARD.encode(RALLY_SKILL),"executable":false}}});
    for row in sqlx::query("SELECT DISTINCT s.id,s.name,s.body,s.files,s.remote,s.description FROM skills s JOIN attachments t ON t.skill=s.id WHERE t.target=$1 OR t.target=$2").bind(mid).bind(agent).fetch_all(&app.db).await?{
        let name:&str=row.get("name");let mut files:Value=row.get("files");
        // Imported skills carry their own files; Rally writes an authored skill's SKILL.md
        if row.get::<Option<String>,_>("remote").is_none() {
            let mut body:String=row.get("body");
            let description:&str=row.get("description");
            if !description.is_empty() {
                let meta=serde_yaml_ng::to_string(&json!({"name":name,"description":description}))?;
                body=format!("---\n{meta}---\n\n{body}");
            }
            files["SKILL.md"]=json!({"data":STANDARD.encode(body),"executable":false});
        }
        result[name]=files;
    }
    if !agent.is_empty()
        && sqlx::query_scalar::<_, bool>("SELECT kind='bot' FROM missions WHERE id=$1")
            .bind(mid)
            .fetch_one(&app.db)
            .await?
    {
        result["rally-bot"] = json!({"SKILL.md":{"data":STANDARD.encode(include_str!("../../runtime/skills/rally-bot/SKILL.md")),"executable":false}});
    }
    Ok(result)
}
