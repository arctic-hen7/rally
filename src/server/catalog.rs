use super::*;
use rally_teams::{digest, secret, slug};

fn agent_effort(data: &Value) -> Result<Option<&str>> {
    data.get("effort")
        .map(|_| field(data, "effort").map(str::trim))
        .transpose()
}

pub async fn call(app: &App, a: &Actor, op: &str, d: &Value) -> Result<Value> {
    let db = &app.db;
    if matches!(op, "member.remove" | "group.remove" | "account.role") {
        return change_membership(app, a, op, d).await;
    }
    match op {
        "topic.list"=>rows(db,"SELECT jsonb_build_object('slug',slug,'name',name) FROM topics ORDER BY name",&[]).await,
        "topic.create"=>{
            let s=slug(field(d,"slug")?)?.to_lowercase();
            execute(db,"INSERT INTO topics(slug,name) VALUES($1,$2)",&[&s,field(d,"name")?]).await?;
            Ok(json!({"slug":s}))
        }
        "mission.create"|"mission.fork"=>{
            let from=if op=="mission.fork"{Some(mission(app,a,field(d,"mission")?).await?)}else{None};
            let title=field(d,"title")?;
            let kind = d["kind"].as_str().unwrap_or("mission");
            let private = kind == "bot" || d["private"].as_bool().unwrap_or(kind == "workspace");
            let agent: Option<String> = match kind {
                "mission" => None,
                "workspace" | "bot" => Some(sqlx::query_scalar("SELECT id FROM agents WHERE (id=$1 OR name=$1) AND can_introduce($2,id)")
                    .bind(field(d,"agent")?).bind(&a.uid).fetch_optional(db).await?.ok_or_else(||anyhow::anyhow!("Unknown or inaccessible agent"))?),
                _ => bail!("Choose mission, workspace or bot"),
            };
            let requested_topic=d["topic"].as_str().filter(|topic| !topic.trim().is_empty());
            let topic=if kind!="mission" {
                if requested_topic.is_some(){bail!("Only missions can have a topic");}
                None
            } else if let Some(mid)=&from {
                sqlx::query_scalar::<_,Option<String>>("SELECT topic FROM missions WHERE id=$1")
                    .bind(mid).fetch_one(db).await?
            } else {
                requested_topic.map(str::to_owned)
            };
            let repos=d["repos"].as_array();
            if d.get("repos").is_some() && repos.is_none(){bail!("Expected a repository list");}
            if from.is_some() && repos.is_some(){bail!("Take over forked repositories in the new mission");}
            let mut verified=Vec::new();
            for r in repos.into_iter().flatten(){
                let cid=git::verify_binding(app,a,r,field(r,"branch")?,r["connection"].as_str().filter(|v|!v.is_empty()),d["confirm"]==true || r["confirm"]==true).await?;
                verified.push((r,cid));
            }
            let mut tx=db.begin().await?;
            let mid=if let Some(topic)=&topic {
                let n:i32=sqlx::query_scalar("UPDATE topics SET seq=seq+1 WHERE slug=$1 RETURNING seq").bind(topic).fetch_optional(&mut *tx).await?.ok_or_else(||anyhow::anyhow!("Unknown topic"))?;
                format!("{topic}-{n}")
            } else {
                let n:i64=sqlx::query_scalar("SELECT nextval('standalone_mission_seq')").fetch_one(&mut *tx).await?;
                format!("m_{n}")
            };
            sqlx::query("INSERT INTO missions(id,topic,title,description,creator,kind,private,agent) VALUES($1,$2,$3,$4,$5,$6,$7,$8)").bind(&mid).bind(topic).bind(title).bind(opt(d,"description")).bind(&a.uid).bind(kind).bind(private).bind(&agent).execute(&mut *tx).await?;
            sqlx::query("INSERT INTO members VALUES($1,$2)").bind(&mid).bind(&a.uid).execute(&mut *tx).await?;
            let tid=id("th");
            sqlx::query("INSERT INTO threads(id,mission,title,kind,creator,auto_title) VALUES($1,$2,'Main','main',$3,$4)").bind(&tid).bind(&mid).bind(&a.uid).bind(kind=="workspace").execute(&mut *tx).await?;
            sqlx::query("INSERT INTO participants VALUES($1,$2)").bind(&tid).bind(&a.uid).execute(&mut *tx).await?;
            if let Some(agent)=agent {
                sqlx::query("INSERT INTO members VALUES($1,$2)").bind(&mid).bind(&agent).execute(&mut *tx).await?;
                sqlx::query("INSERT INTO participants VALUES($1,$2)").bind(&tid).bind(&agent).execute(&mut *tx).await?;
            }
            if let Some(parent)=&from{
                workspace::fork(&mut tx, parent, &mid).await?;
            }
            for (r,(upstream,cid)) in verified{
                let name=field(r,"name")?;
                workspace::claim(&mut tx,&mid,name,"repo",Some(&a.uid)).await?;
                sqlx::query("INSERT INTO repos(mission,name,remote,branch,connection,upstream) VALUES($1,$2,$3,$4,$5,$6)").bind(&mid).bind(name).bind(field(r,"remote")?).bind(field(r,"branch")?).bind(cid).bind(upstream).execute(&mut *tx).await?;
            }
            skills::replace(app,&mut tx,a,&mid,d,true).await?;
            tx.commit().await?;Ok(json!({"id":mid,"thread":tid}))
        }
        "mission.list"=>{
            let missions = sqlx::query_scalar::<_,Value>(
                "SELECT to_jsonb(m) FROM missions m WHERE ($1='' OR topic=$1) AND ($2='' OR status=$2)
                 AND can_read_context($3,$4,id) ORDER BY created DESC"
            ).bind(opt(d,"topic")).bind(opt(d,"status")).bind(&a.uid).bind(&a.run).fetch_all(db).await?;
            let visible: Vec<_> = missions.into_iter().filter(|m| {
                let mid = opt(m,"id");
                a.scope.as_ref().is_none_or(|scope|scope.allows("mission.list",mid,mid))
            }).collect();
            Ok(json!(visible))
        }
        "mission.show"|"mission.update"=>{
            let mid=mission(app,a,field(d,"mission")?).await?;
            if op=="mission.update" {
                if d.get("kind").is_some() || d.get("agent").is_some() {bail!("The mission type and fixed agent are chosen at creation");}
                let mut tx=db.begin().await?;
                sqlx::query("SELECT id FROM missions WHERE id=$1 FOR UPDATE").bind(&mid).execute(&mut *tx).await?;
                if let Some(private)=d["private"].as_bool() {
                    let changed=sqlx::query("UPDATE missions SET private=$3 WHERE id=$1 AND creator=$2 AND kind!='bot' AND (NOT $3 OR NOT EXISTS(SELECT 1 FROM members WHERE mission=$1 AND principal<>$2 AND principal NOT IN (SELECT id FROM agents)) AND NOT EXISTS(SELECT 1 FROM threads WHERE mission=$1 AND creator<>$2))")
                        .bind(&mid).bind(&a.uid).bind(private).execute(&mut *tx).await?;
                    if changed.rows_affected()!=1 { bail!("Only the known creator can change privacy. Remove other members before making a mission private"); }
                }
                sqlx::query("UPDATE missions SET title=COALESCE($2,title),description=COALESCE($3,description),status=COALESCE($4,status) WHERE id=$1").bind(&mid).bind(d["title"].as_str()).bind(d["description"].as_str()).bind(d["status"].as_str()).execute(&mut *tx).await?;
                skills::replace(app,&mut tx,a,&mid,d,false).await?;
                tx.commit().await?;
                let _=app.events.send(mid.clone());
            }
            let mut m=one(db,"SELECT to_jsonb(m) FROM missions m WHERE id=$1",&[&mid]).await?;
            m["repos"]=rows(db,"SELECT to_jsonb(r) FROM repo_details r WHERE mission=$1 AND NOT read_only ORDER BY name",&[&mid]).await?;
            m["read_only_repos"]=rows(db,"SELECT to_jsonb(r) FROM repo_details r WHERE mission=$1 AND read_only ORDER BY remote",&[&mid]).await?;
            m["git_requests"]=routing::pending(app,&mid).await?;
            m["folders"]=workspace::folders(app,&mid).await?;
            m["skills"]=skills::attached(app,a,&mid).await?;
            m["threads"]=rows(db,"SELECT to_jsonb(t) FROM threads t WHERE mission=$1 AND NOT ephemeral AND NOT archived AND (kind!='working' OR EXISTS(SELECT 1 FROM missions m WHERE m.id=$1 AND m.kind='mission')) ORDER BY (kind='main') DESC,created DESC",&[&mid]).await?;
            Ok(m)
        }
        "people.list"=>rows(db,"SELECT jsonb_build_object('id',id,'name',name,'kind',kind,'owner',owner,'admin',admin) FROM people ORDER BY name",&[]).await,
        "agent.list" =>rows(db,"SELECT to_jsonb(a)||jsonb_build_object('introduce',can_introduce($1,id)) FROM agents a WHERE can_discover($1,id) ORDER BY name",&[&a.uid]).await,
        "agent.show"=>{
            let mut agent=one(db,"SELECT to_jsonb(a) FROM agents a WHERE (id=$1 OR name=$1) AND can_discover($2,id)",&[field(d,"agent")?,&a.uid]).await?;
            agent["skills"]=skills::attached(app,a,field(&agent,"id")?).await?;
            Ok(agent)
        }
        "agent.create" => {
            let aid = id("a");
            let mut tx = db.begin().await?;
            sqlx::query("INSERT INTO agents(id,name,instructions,model,creator,private,effort) VALUES($1,$2,$3,$4,$5,$6,$7)")
                .bind(&aid)
                .bind(slug(field(d, "name")?)?)
                .bind(opt(d, "instructions"))
                .bind(field(d, "model")?)
                .bind(&a.uid)
                .bind(d["private"] == true)
                .bind(agent_effort(d)?.unwrap_or("medium"))
                .execute(&mut *tx).await?;
            skills::replace(app, &mut tx, a, &aid, d, true).await?;
            tx.commit().await?;
            Ok(json!({"id":aid}))
        }
        "agent.update" => {
            let mut tx = db.begin().await?;
            let aid: String = sqlx::query_scalar(
                "UPDATE agents SET revision=revision+CASE WHEN $2::text IS NULL THEN 0 ELSE 1 END,instructions=coalesce($2,instructions),model=coalesce($3,model),effort=coalesce($4,effort)
                 WHERE (id=$1 OR name=$1) AND (creator=$5 OR $6) RETURNING id",
            )
            .bind(field(d, "agent")?)
            .bind(d["instructions"].as_str())
            .bind(d["model"].as_str())
            .bind(agent_effort(d)?)
            .bind(&a.uid)
            .bind(a.owner || a.admin)
            .fetch_optional(&mut *tx).await?.ok_or_else(|| anyhow::anyhow!("Access denied"))?;
            skills::replace(app, &mut tx, a, &aid, d, false).await?;
            tx.commit().await?;
            Ok(json!({"id":aid}))
        }
        "member.list"=>{
            let mid=mission(app,a,field(d,"mission")?).await?;
            rows(db,"SELECT jsonb_build_object('id',principal,'name',coalesce(p.name,g.name,a.name),'kind',coalesce(p.kind,CASE WHEN g.id IS NULL THEN 'agent' ELSE 'group' END)) FROM members m LEFT JOIN people p ON p.id=principal LEFT JOIN groups g ON g.id=principal LEFT JOIN agents a ON a.id=principal WHERE mission=$1 ORDER BY principal",&[&mid]).await
        }
        "member.add"=>{
            let mid=mission(app,a,field(d,"mission")?).await?;
            let pid=field(d,"principal")?;
            {
                let exists:bool=sqlx::query_scalar("SELECT EXISTS(SELECT id FROM people WHERE id=$1 UNION ALL SELECT id FROM groups WHERE id=$1 UNION ALL SELECT id FROM agents WHERE id=$1)").bind(pid).fetch_one(db).await?;
                if !exists{bail!("Unknown principal");}
                if pid.starts_with("a_"){
                    let private:Option<bool>=sqlx::query_scalar("SELECT private FROM agents WHERE id=$1 AND can_introduce($2,id)").bind(pid).bind(&a.uid).fetch_optional(db).await?;
                    if private.is_none(){bail!("Access denied");}
                    if private==Some(true) && d["confirm"]!=true{bail!("Confirm that mission members can use this private agent and any secrets the agent has");}
                }
                let mut tx=db.begin().await?;
                share_for_invite(&mut tx,a,&mid,pid,d).await?;
                sqlx::query("INSERT INTO members VALUES($1,$2) ON CONFLICT DO NOTHING").bind(&mid).bind(pid).execute(&mut *tx).await?;
                tx.commit().await?;
            }
            Ok(json!({"id":pid}))
        }
        "status.list" | "status.create" | "status.update" | "status.remove" => status(db, a, op, d).await,
        "group.list"=>rows(db,"SELECT to_jsonb(g)||jsonb_build_object('members',ARRAY(SELECT person FROM group_members WHERE group_id=g.id)) FROM groups g ORDER BY name",&[]).await,
        "group.create"=>{
            admin(a)?;let gid=id("g");execute(db,"INSERT INTO groups VALUES($1,$2)",&[&gid,field(d,"name")?]).await?;Ok(json!({"id":gid}))
        }
        "group.add"=>{
            admin(a)?;let sql="INSERT INTO group_members VALUES($1,$2) ON CONFLICT DO NOTHING";
            execute(db,sql,&[field(d,"group")?,field(d,"person")?]).await?;Ok(json!({"ok":true}))
        }
        "account.invite"=>{
            owner_access(a)?;
            let code=secret();
            sqlx::query("INSERT INTO invites(digest,email,expires,admin) VALUES($1,$2,now()+interval '7 days',$3)").bind(digest(&code)).bind(field(d,"email")?).bind(role(d)?).execute(db).await?;Ok(json!({"code":code}))
        }
        "account.service"=>{
            admin(a)?;let uid=id("u");let token=secret();let mut tx=db.begin().await?;
            sqlx::query("INSERT INTO people(id,name,kind) VALUES($1,$2,'service')").bind(&uid).bind(field(d,"name")?).execute(&mut *tx).await?;
            sqlx::query("INSERT INTO tokens(digest,person,label) VALUES($1,$2,'Service token')").bind(digest(&token)).bind(&uid).execute(&mut *tx).await?;
            tx.commit().await?;Ok(json!({"id":uid,"token":token}))
        }
        "token.create"=>{
            if a.run.is_some() || a.routine.is_some(){bail!("Access denied");}
            let policy=policy::pat(app,a,d).await?;
            let token=secret();sqlx::query("INSERT INTO tokens(digest,person,label,policy) VALUES($1,$2,$3,$4)").bind(digest(&token)).bind(&a.uid).bind(field(d,"name")?).bind(policy).execute(db).await?;Ok(json!({"token":token}))
        }
        "token.list"|"token.revoke"=>{
            if a.run.is_some() || a.routine.is_some(){bail!("Access denied");}
            if op=="token.revoke"{sqlx::query("DELETE FROM tokens WHERE digest=$1 AND (person=$2 OR $3)").bind(field(d,"id")?).bind(&a.uid).bind(a.owner).execute(db).await?;}
            rows(db,"SELECT jsonb_build_object('id',digest,'label',label,'created',created) FROM tokens WHERE person=$1 ORDER BY created DESC",&[&a.uid]).await
        }
        _=>bail!("Unknown operation")
    }
}

async fn status(db: &PgPool, actor: &Actor, op: &str, data: &Value) -> Result<Value> {
    if op == "status.list" {
        return rows(
            db,
            "SELECT to_jsonb(s) FROM mission_statuses s ORDER BY position,name",
            &[],
        )
        .await;
    }
    admin(actor)?;
    if op == "status.remove" {
        let status_id = field(data, "status")?;
        if status_id == "open" {
            bail!("The initial mission status is required");
        }
        let result = sqlx::query(
            "DELETE FROM mission_statuses WHERE id=$1 AND NOT EXISTS(SELECT 1 FROM missions WHERE status=$1)"
        ).bind(status_id).execute(db).await?;
        if result.rows_affected() == 0 {
            bail!("Choose an existing status that has no missions");
        }
        return Ok(json!({"ok":true}));
    }
    let color = field(data, "color")?;
    if !["slate", "blue", "teal", "amber", "violet", "rose", "green"].contains(&color) {
        bail!("Choose a status color");
    }
    let name = field(data, "name")?.trim();
    if op == "status.create" {
        let status_id = id("st");
        execute(db, "INSERT INTO mission_statuses(id,name,color,position) SELECT $1,$2,$3,COALESCE(MAX(position),0)+1 FROM mission_statuses", &[&status_id, name, color]).await?;
        Ok(json!({"id":status_id}))
    } else {
        let status_id = field(data, "status")?;
        one(
            db,
            "UPDATE mission_statuses SET name=$2,color=$3 WHERE id=$1 RETURNING to_jsonb(id)",
            &[status_id, name, color],
        )
        .await?;
        Ok(json!({"id":status_id}))
    }
}

fn owner_access(a: &Actor) -> Result<()> {
    admin(a)?;
    if !a.owner {
        bail!("Access denied");
    }
    Ok(())
}

fn role(d: &Value) -> Result<bool> {
    match d["role"].as_str().unwrap_or("member") {
        "member" => Ok(false),
        "admin" => Ok(true),
        _ => bail!("Choose member or admin"),
    }
}

async fn change_membership(app: &App, a: &Actor, op: &str, d: &Value) -> Result<Value> {
    let (mid, person) = match op {
        "member.remove" => (
            mission(app, a, field(d, "mission")?).await?,
            field(d, "principal")?,
        ),
        "group.remove" => {
            admin(a)?;
            (String::new(), field(d, "person")?)
        }
        _ => {
            owner_access(a)?;
            (String::new(), field(d, "person")?)
        }
    };
    let mut tx = app.db.begin().await?;
    // Keep the preview and the membership mutation on a consistent set of repository grants
    sqlx::query("LOCK TABLE members,group_members,people IN SHARE ROW EXCLUSIVE MODE")
        .execute(&mut *tx)
        .await?;
    let candidates:Vec<(String,String)>=sqlx::query_as("SELECT mission,name FROM workspace_entries WHERE NOT needs_transfer AND ($1='' OR mission=$1) AND (contributor=$2 OR contributor IN (SELECT person FROM group_members WHERE group_id=$2)) ORDER BY mission,name FOR UPDATE")
        .bind(&mid).bind(person).fetch_all(&mut *tx).await?;
    match op {
        "member.remove" => {
            if sqlx::query_scalar::<_, bool>("SELECT coalesce(agent=$2,false) OR (private AND creator=$2) FROM missions WHERE id=$1").bind(&mid).bind(person).fetch_one(&mut *tx).await? { bail!("This participant is fixed"); }
            sqlx::query("DELETE FROM members WHERE mission=$1 AND principal=$2")
                .bind(&mid)
                .bind(person)
                .execute(&mut *tx)
                .await?;
        }
        "group.remove" => {
            sqlx::query("DELETE FROM group_members WHERE group_id=$1 AND person=$2")
                .bind(field(d, "group")?)
                .bind(person)
                .execute(&mut *tx)
                .await?;
        }
        _ => {
            field(d, "role")?;
            let changed =
                sqlx::query("UPDATE people SET admin=$2 WHERE id=$1 AND NOT owner AND kind='user'")
                    .bind(person)
                    .bind(role(d)?)
                    .execute(&mut *tx)
                    .await?;
            if changed.rows_affected() != 1 {
                bail!("Choose a regular user account");
            }
        }
    }
    let (missions, names): (Vec<_>, Vec<_>) = candidates.into_iter().unzip();
    let affected:Vec<String>=sqlx::query_scalar("SELECT r.label FROM entry_labels r JOIN unnest($1::text[],$2::text[]) c(mission,name) USING(mission,name) WHERE r.needs_transfer ORDER BY r.mission,r.name").bind(missions).bind(names).fetch_all(&mut *tx).await?;
    if d["preview"] == true {
        tx.rollback().await?;
        return Ok(json!({"affected":affected}));
    }
    if !affected.is_empty() && d["confirm"] != true {
        bail!(
            "These repositories and folders will need transfer: {}. Confirm removal to pause them.",
            affected.join(", ")
        );
    }
    let remaining:Vec<String>=sqlx::query_scalar("SELECT name FROM groups g JOIN group_members gm ON gm.group_id=g.id JOIN members m ON m.principal=g.id WHERE gm.person=$1 AND m.mission=$2 UNION ALL SELECT 'workspace administrator' FROM people WHERE id=$1 AND (owner OR admin)").bind(person).bind(&mid).fetch_all(&mut *tx).await?;
    let retained:Vec<Value>=sqlx::query_scalar("SELECT jsonb_build_object('name',p.name,'id',p.id) FROM group_members gm JOIN people p ON p.id=gm.person WHERE gm.group_id=$1 AND can_read(p.id,$2) ORDER BY p.name").bind(person).bind(&mid).fetch_all(&mut *tx).await?;
    tx.commit().await?;
    Ok(json!({"id":person,"remaining":remaining,"retained":retained,"affected":affected}))
}

pub async fn share_for_invite(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    a: &Actor,
    mid: &str,
    principal: &str,
    d: &Value,
) -> Result<()> {
    let row = sqlx::query("SELECT kind,private,creator,agent FROM missions WHERE id=$1 FOR UPDATE")
        .bind(mid)
        .fetch_one(&mut **tx)
        .await?;
    let fixed: Option<String> = row.get("agent");
    if principal.starts_with("a_") {
        if fixed.is_some_and(|agent| agent != principal) {
            bail!("This conversation already has its agent");
        }
    } else if row.get::<bool, _>("private")
        && Some(principal) != row.get::<Option<&str>, _>("creator")
    {
        if row.get::<&str, _>("kind") == "bot" {
            bail!("A bot chat has one human");
        }
        if d["share"] != true
            || Some(a.uid.as_str()) != row.get::<Option<&str>, _>("creator")
            || a.run.is_some()
            || a.job.is_some()
        {
            bail!("Make this conversation non-private before inviting others");
        }
        sqlx::query("UPDATE missions SET private=false WHERE id=$1")
            .bind(mid)
            .execute(&mut **tx)
            .await?;
    }
    Ok(())
}
