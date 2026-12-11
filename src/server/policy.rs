use super::*;
use serde::{Deserialize, Serialize};

use anyhow::Context;

// Every delegable operation declares the resource on which it acts
#[derive(Copy, Clone)]
enum Target {
    Organisation,
    Mission,
    Conversation,
    Run,
    Routine,
    RoutineOrigin,
    RoutineDestination,
    Agent,
    OwnAgent,
    Skill,
    SkillAttachment,
    Attachment,
    Search,
}
use Target::*;

struct Role {
    id: &'static str,
    name: &'static str,
    rules: &'static [(&'static str, Target)],
}
macro_rules! role {
    ($id:literal, $name:literal, $($target:ident => [$($action:literal),+]),+ $(,)?) => {
        Role { id: $id, name: $name, rules: &[$($(($action,$target)),+),+] }
    };
}
const ROLES: &[Role] = &[
    role!("reader","Reader", Mission=>["mission.list","mission.show","thread.list","run.list"], Conversation=>["thread.show","read"], Run=>["run.show"], Search=>["search"]),
    role!("participant","Participant", Conversation=>["post","dispatch","thread.fork","thread.side"], Mission=>["thread.create"]),
    role!("coordinator","Coordinator", Run=>["run.steer","run.stop","run.answer"], Conversation=>["thread.model"]),
    role!("mission-manager","Mission manager", Organisation=>["mission.create","folder.list","folder.browse"], Mission=>["mission.update","mission.fork","member.list","member.add","member.remove","repo.add","repo.attach","repo.dismiss","repo.remove","folder.add","folder.remove"], Conversation=>["thread.rename"],SkillAttachment=>["skill.attach","skill.detach"]),
    role!("repository-operator","Repository operator",Mission=>["repo.list","repo.requests","repo.sync","repo.wip","repo.push","repo.return","repo.takeover","repo.withdraw","folder.takeover","folder.withdraw"],Organisation=>["routing.resolve"]),
    role!("editor","Agent and skill editor", Organisation=>["agent.list","agent.create","models.list","skill.list","skill.create","skill.import"], Agent=>["agent.show","agent.update"], OwnAgent=>["instructions.read","instructions.update"], Skill=>["skill.show","skill.edit","skill.reconnect"], Mission=>["skill.bundle"], Attachment=>["resource.privacy"]),
    role!("automation-manager","Automation manager", RoutineOrigin=>["routine.list","routine.preview"], RoutineDestination=>["routine.create"], Routine=>["routine.show","routine.update","routine.enable","routine.disable","routine.trigger","routine.transfer","routine.transfer-preview"], Organisation=>["hook.list","hook.show","hook.create","hook.token","hook.revoke","hook.remove"]),
    role!("secrets-manager","Secrets and connections manager", Attachment=>["secrets.list","secrets.apply"], Organisation=>["connection.list","connection.usage","connection.create","connection.update","connection.remove"]),
    role!("account-manager","Account manager", Organisation=>["inbox.list","inbox.read","inbox.settings","device.key","device.subscribe","device.unsubscribe","token.list","token.revoke"], Conversation=>["thread.seen","thread.subscribe"]),
    role!("administrator","Organisation administrator", Organisation=>["models.settings","server.status","people.list","group.list","group.create","group.add","group.remove","topic.list","topic.create","status.list","status.create","status.update","status.remove","routing.list","routing.create","routing.update","routing.remove","account.role"]),
];
const HUMAN_ONLY: &[&str] = &[
    "loop.continue",
    "access.grant",
    "access.revoke",
    "access.grants",
    "access.decide",
    "token.create",
    "account.invite",
    "account.service",
    "capture",
    "voice.settings",
    "voice.start",
    "voice.end",
    "folder.show",
    "folder.share",
];
fn rule(action: &str) -> Option<Target> {
    ROLES
        .iter()
        .flat_map(|r| r.rules)
        .find(|(name, _)| *name == action)
        .map(|(_, resource)| *resource)
}
pub fn roles() -> Value {
    let mut roles = ROLES
        .iter()
        .map(|r| json!({"id":r.id,"name":r.name}))
        .collect::<Vec<_>>();
    roles.push(json!({"id":"full","name":"Full Rally access"}));
    json!({"roles":roles,"permissions":ROLES.iter().flat_map(|r|r.rules.iter().map(|(name,_)|name)).collect::<Vec<_>>()})
}
fn actions(role: &str) -> Result<Vec<String>> {
    let actions: Vec<_> = ROLES
        .iter()
        .filter(|r| {
            r.id == role
                || role == "full"
                || (matches!(role, "participant" | "coordinator") && r.id == "reader")
                || (role == "coordinator" && r.id == "participant")
        })
        .flat_map(|r| r.rules.iter().map(|(action, _)| action.to_string()))
        .collect();
    if actions.is_empty() {
        bail!("Unknown role");
    }
    Ok(actions)
}
pub fn requested(d: &Value) -> Result<Vec<String>> {
    match (d["role"].as_str(), d["permission"].as_str()) {
        (Some(role), None) => actions(role),
        (None, Some(action)) if rule(action).is_some() => Ok(vec![action.into()]),
        _ => bail!("Choose exactly one explicit role or permission"),
    }
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Grant {
    pub target: String,
    pub actions: Vec<String>,
    #[serde(default)]
    pub delegable: bool,
}
impl Grant {
    fn new(target: &str, actions: &[&str], delegable: bool) -> Self {
        Self {
            target: target.into(),
            actions: actions.iter().map(|s| s.to_string()).collect(),
            delegable,
        }
    }
    fn allows(&self, action: &str, target: &str, mid: &str) -> bool {
        (self.target == "*" || self.target == target || self.target == mid)
            && self.actions.iter().any(|a| a == action)
    }
}
#[derive(Clone, Default)]
pub struct Scope {
    pub grants: Vec<Grant>,
    pub ceiling: Option<Vec<Grant>>,
    pub origin: String,
    pub mission: String,
    pub agent: String,
}
impl Scope {
    pub fn allows(&self, action: &str, target: &str, mid: &str) -> bool {
        self.grants.iter().any(|g| g.allows(action, target, mid))
            && self
                .ceiling
                .as_ref()
                .is_none_or(|gs| gs.iter().any(|g| g.allows(action, target, mid)))
    }
    pub async fn effective(&self, app: &App) -> Result<Vec<Grant>> {
        let Some(limits) = &self.ceiling else {
            return Ok(self.grants.clone());
        };
        let mut effective = Vec::new();
        for grant in &self.grants {
            for limit in limits {
                let (key, mid) = canonical(app, &grant.target).await?;
                let (other, other_mid) = canonical(app, &limit.target).await?;
                let target = if limit.target == "*" || limit.target == key || limit.target == mid {
                    &key
                } else if grant.target == "*" || grant.target == other_mid {
                    &other
                } else {
                    continue;
                };
                let actions: Vec<_> = grant
                    .actions
                    .iter()
                    .filter(|v| limit.actions.contains(v))
                    .cloned()
                    .collect();
                if !actions.is_empty() {
                    effective.push(Grant {
                        target: target.clone(),
                        actions,
                        delegable: grant.delegable && limit.delegable,
                    });
                }
            }
        }
        Ok(effective)
    }
}
pub async fn load(app: &App, a: &Actor, pat: Option<Value>) -> Result<Option<Scope>> {
    if let Some(policy) = pat {
        return Ok(Some(Scope {
            grants: serde_json::from_value(policy)?,
            ..Default::default()
        }));
    }
    let origin = if let Some(run) = &a.run {
        sqlx::query("SELECT s.thread,s.agent,m.kind,m.id AS mission,r.ceiling,r.routine_dispatch FROM runs r JOIN sessions s ON s.id=r.session JOIN threads t ON t.id=s.thread JOIN missions m ON m.id=t.mission WHERE r.id=$1")
            .bind(run).fetch_optional(&app.db).await?
    } else if let Some(job) = &a.job {
        sqlx::query("SELECT j.origin AS thread,m.agent,m.kind,m.id AS mission,j.policy AS ceiling,false AS routine_dispatch FROM jobs j LEFT JOIN threads t ON t.id=j.origin LEFT JOIN missions m ON m.id=t.mission WHERE j.id=$1").bind(job).fetch_optional(&app.db).await?
    } else {
        return Ok(None);
    };
    let r = origin.context("Access denied")?;
    if a.job.is_some() && r.get::<Option<String>, _>("thread").is_none() {
        // User-authored routines without a destination retain their account-wide access
        return Ok(Some(Scope {
            grants: vec![Grant {
                target: "*".into(),
                actions: actions("full")?,
                delegable: false,
            }],
            ..Default::default()
        }));
    }
    let thread: String = r.get("thread");
    let mission: String = r.get("mission");
    let agent = r.get::<Option<String>, _>("agent").unwrap_or_default();
    let kind: &str = r.get("kind");
    let mut grants = vec![Grant::new(
        &thread,
        &["post", "dispatch", "thread.side"],
        true,
    )];
    if kind != "workspace" {
        grants.push(Grant {
            target: if kind == "bot" {
                thread.clone()
            } else {
                mission.clone()
            },
            actions: actions("reader")?,
            delegable: kind == "bot",
        });
    }
    if kind == "bot" {
        grants.push(Grant::new(
            &thread,
            &[
                "routine.list",
                "routine.show",
                "routine.create",
                "routine.update",
                "routine.enable",
                "routine.disable",
                "routine.trigger",
                "routine.preview",
            ],
            false,
        ));
        grants.push(Grant::new(
            &agent,
            &["instructions.read", "instructions.update"],
            false,
        ));
    }
    let rows=sqlx::query("SELECT target,actions,delegable FROM access_grants WHERE origin IN ($1,$2,$3) AND issuer=$4").bind(&thread).bind(&mission).bind(a.run.as_deref().unwrap_or("")).bind(&a.uid).fetch_all(&app.db).await?;
    for row in rows {
        grants.push(Grant {
            target: row.get("target"),
            actions: row.get("actions"),
            delegable: row.get("delegable"),
        });
    }
    let mut ceiling: Option<Vec<Grant>> = r
        .get::<Option<Value>, _>("ceiling")
        .map(serde_json::from_value)
        .transpose()?;
    if let Some(run) = &a.run {
        let links = one(&app.db, "SELECT grants FROM runs WHERE id=$1", &[run]).await?;
        for key in links.as_object().into_iter().flatten().map(|(key, _)| key) {
            grants.push(Grant {
                target: key.clone(),
                actions: actions("reader")?,
                delegable: false,
            });
        }
    }
    if a.job.is_some() {
        grants = ceiling.clone().unwrap_or_default();
    } else if let Some(limits) = &ceiling {
        grants.extend(
            limits
                .iter()
                .filter(|g| g.delegable || r.get::<bool, _>("routine_dispatch"))
                .cloned(),
        );
    }
    // Each temporary conversation gives its creating credential authority to use that conversation
    if let Some(issuer) = a.run.as_ref().or(a.job.as_ref()) {
        let created: Vec<String> = sqlx::query_scalar("SELECT target FROM access_grants WHERE origin=$1 AND role='side-session' AND issuer=$2").bind(issuer).bind(&a.uid).fetch_all(&app.db).await?;
        for tid in created {
            let grant = Grant::new(&tid, &["post", "dispatch", "read", "thread.show"], false);
            if let Some(limits) = &mut ceiling {
                limits.push(grant.clone());
            }
            grants.push(grant);
        }
    }
    Ok(Some(Scope {
        grants,
        ceiling,
        origin: thread,
        mission,
        agent,
    }))
}
pub async fn canonical(app: &App, reference: &str) -> Result<(String, String)> {
    let key = reference.trim_start_matches('#');
    if key.starts_with("th_") || key.contains(':') {
        let (mid, title) = key.split_once(':').unwrap_or(("", ""));
        return sqlx::query_as("SELECT id,mission FROM threads WHERE id=$1 OR (mission=$2 AND lower(title)=lower($3)) ORDER BY created LIMIT 1")
            .bind(key).bind(mid).bind(title).fetch_optional(&app.db).await?.context("Not found");
    }
    Ok((key.into(), key.into()))
}
pub async fn require(app: &App, a: &Actor, action: &str, target: &str) -> Result<()> {
    let Some(scope) = &a.scope else { return Ok(()) };
    let (key, mid) = canonical(app, target).await?;
    if scope.allows(action, &key, &mid) {
        return Ok(());
    }
    bail!(
        "Access denied: {action}. Request access with rally access request --permission {action} --target {key} --reason REASON"
    )
}
pub async fn authorize(app: &App, a: &Actor, op: &str, d: &mut Value) -> Result<()> {
    if matches!(op, "whoami" | "access.roles") {
        return Ok(());
    }
    if op == "access.request" {
        if a.run.is_none() {
            bail!("Access requests require a hosted agent run");
        }
        return Ok(());
    }
    if HUMAN_ONLY.contains(&op) {
        if a.scope.is_some() || a.job.is_some() {
            bail!("Access denied");
        }
        return Ok(());
    }
    let resource = rule(op).ok_or_else(|| anyhow::anyhow!("Unknown operation {op}"))?;
    if matches!(resource, SkillAttachment) {
        // Resolve aliases once so the grant and the attachment refer to the same resource
        d["target"] = json!(skills::attachment_target(app, a, field(d, "target")?).await?);
    }
    let Some(scope) = &a.scope else {
        return Ok(());
    };
    // Collection queries filter each result through the same effective scope
    if op == "routine.list"
        || matches!(op, "mission.list" | "search")
            && d["mission"].is_null()
            && d["thread"].is_null()
    {
        return Ok(());
    }
    let default_origin = if scope.origin.is_empty() {
        "*"
    } else {
        &scope.origin
    };
    let target = match resource {
        Organisation => "*".into(),
        Mission => field(d, "mission")?
            .trim_start_matches('#')
            .split(':')
            .next()
            .unwrap_or("")
            .into(),
        Conversation => {
            let t = thread(app, a, d, false).await?;
            field(&t, "id")?.into()
        }
        Run => {
            sqlx::query_scalar(
                "SELECT s.thread FROM runs r JOIN sessions s ON s.id=r.session WHERE r.id=$1",
            )
            .bind(field(d, "run")?)
            .fetch_one(&app.db)
            .await?
        }
        Routine => {
            sqlx::query_scalar::<_, Option<String>>("SELECT origin FROM routines WHERE id=$1")
                .bind(field(d, "routine")?)
                .fetch_one(&app.db)
                .await?
                .unwrap_or_else(|| "*".into())
        }
        RoutineOrigin => default_origin.into(),
        RoutineDestination => d["thread"].as_str().unwrap_or(default_origin).into(),
        Agent => field(d, "agent")?.into(),
        OwnAgent if a.run.is_some() => scope.agent.clone(),
        OwnAgent => field(d, "agent")?.into(),
        Skill => field(d, "skill")?.into(),
        Attachment | SkillAttachment => d["target"]
            .as_str()
            .or(d["mission"].as_str())
            .context("Choose a target")?
            .into(),
        Search => d["thread"]
            .as_str()
            .or(d["mission"].as_str())
            .unwrap_or("*")
            .into(),
    };
    require(app, a, op, &target).await?;
    if op == "post" && d["steer"] == true {
        require(app, a, "run.steer", &target).await?;
    }
    if op == "agent.update" && a.run.is_some() && d.get("instructions").is_some() {
        bail!("Use rally instructions read, then rally instructions update with the revision");
    }
    if op == "repo.wip" && d["fork"] == true {
        require(app, a, "repo.push", &target).await?;
    }
    if op == "secrets.apply" {
        require(app, a, "secrets.list", &target).await?;
    }
    Ok(())
}

fn target(d: &Value) -> Result<&str> {
    let mut specified = ["target", "thread", "mission"]
        .into_iter()
        .filter_map(|k| d[k].as_str());
    let target = specified
        .next()
        .ok_or_else(|| anyhow::anyhow!("Choose a target resource"))?;
    if specified.next().is_some() {
        bail!("Choose one target resource");
    }
    Ok(target)
}
async fn writable_origin(app: &App, a: &Actor, origin: &str) -> Result<()> {
    if a.scope.is_some() || a.job.is_some() {
        bail!("Access denied")
    }
    if origin.starts_with("th_") {
        thread(app, a, &json!({"thread":origin}), true).await?;
    } else {
        mission(app, a, origin).await?;
    }
    Ok(())
}
async fn validate_target(app: &App, a: &Actor, target: &str) -> Result<(String, String)> {
    let (id, mid) = canonical(app, target).await?;
    if id != "*" {
        if id.starts_with("a_") || id.starts_with("sk_") {
            access::manager(app, a, &id).await?;
        } else {
            mission(app, a, &mid).await?;
        }
    }
    Ok((id, mid))
}
pub async fn call(app: &App, a: &Actor, op: &str, d: &Value) -> Result<Value> {
    if op == "access.roles" {
        return Ok(roles());
    }
    if op.starts_with("instructions.") {
        let agent = a
            .scope
            .as_ref()
            .filter(|_| a.run.is_some())
            .map(|s| s.agent.as_str())
            .or(d["agent"].as_str())
            .ok_or_else(|| anyhow::anyhow!("Choose an agent"))?;
        access::manager(app, a, agent).await?;
        if op == "instructions.update" {
            let changed = sqlx::query(
                "UPDATE agents SET instructions=$2,revision=revision+1 WHERE id=$1 AND revision=$3",
            )
            .bind(agent)
            .bind(field(d, "instructions")?)
            .bind(
                d["revision"]
                    .as_i64()
                    .context("Read the instructions and supply their revision")?
                    as i32,
            )
            .execute(&app.db)
            .await?;
            if changed.rows_affected() == 0 {
                bail!("Instructions changed. Read their current revision before editing")
            }
        }
        return one(&app.db,"SELECT jsonb_build_object('instructions',instructions,'revision',revision) FROM agents WHERE id=$1",&[agent]).await;
    }
    if op == "access.request" {
        let run = a
            .run
            .as_deref()
            .context("Access requests require a hosted agent run")?;
        let acts = requested(d)?;
        let reason = field(d, "reason")?;
        let (target, mid) = canonical(app, target(d)?).await?;
        if a.scope
            .as_ref()
            .and_then(|s| s.ceiling.as_ref())
            .is_some_and(|gs| {
                acts.iter()
                    .any(|action| !gs.iter().any(|g| g.allows(action, &target, &mid)))
            })
        {
            bail!("Requested access exceeds this delegated run's scope");
        }
        let rid = id("req");
        let mut tx = app.db.begin().await?;
        sqlx::query("INSERT INTO access_requests(id,run,target,actions,role,reason) VALUES($1,$2,$3,$4,$5,$6)").bind(&rid).bind(run).bind(&target).bind(acts).bind(d["role"].as_str()).bind(reason).execute(&mut *tx).await?;
        let scope = a.scope.as_ref().unwrap();
        chat::notify(
            &mut tx,
            &a.uid,
            &scope.origin,
            None,
            Some(run),
            "question",
            "Your agent requested Rally access",
        )
        .await?;
        tx.commit().await?;
        let _ = app.events.send(scope.mission.clone());
        return Ok(json!({"id":rid,"status":"sent"}));
    }
    if op == "access.decide" {
        let mut tx = app.db.begin().await?;
        let req=sqlx::query("SELECT q.*,r.status,r.dispatcher,s.thread,s.agent FROM access_requests q JOIN runs r ON r.id=q.run JOIN sessions s ON s.id=r.session WHERE q.id=$1 AND decision IS NULL FOR UPDATE OF q").bind(field(d,"request")?).fetch_optional(&mut *tx).await?.context("Request already resolved or missing")?;
        let tid: &str = req.get("thread");
        let agent: &str = req.get("agent");
        let rid: &str = req.get("run");
        writable_origin(app, a, tid).await?;
        if a.uid != req.get::<String, _>("dispatcher") {
            bail!("Only the dispatcher can decide this request")
        }
        let decision = field(d, "decision")?;
        if !["turn", "thread", "deny"].contains(&decision) {
            bail!("Invalid decision")
        }
        let target: &str = req.get("target");
        let acts: Vec<String> = req.get("actions");
        if decision != "deny" {
            validate_target(app, a, target).await?;
        }
        let t = thread(app, a, &json!({"thread":tid}), true).await?;
        // Serialize the decision with run completion before choosing steer or continuation
        sqlx::query("SELECT pg_advisory_xact_lock(hashtext($1))")
            .bind(tid)
            .execute(&mut *tx)
            .await?;
        let status: String = sqlx::query_scalar("SELECT status FROM runs WHERE id=$1 FOR UPDATE")
            .bind(rid)
            .fetch_one(&mut *tx)
            .await?;
        let active = status == "working";
        let label = req
            .get::<Option<String>, _>("role")
            .unwrap_or_else(|| acts.join(", "));
        let body = format!(
            "{} {} {label} access to {target}",
            a.name,
            if decision == "deny" {
                "denied"
            } else {
                "granted"
            }
        );
        let event: i64 = sqlx::query_scalar(
            "INSERT INTO messages(thread,actor,author,body,source) VALUES($1,$2,$3,$4,'event') RETURNING id",
        )
        .bind(tid)
        .bind(&a.uid)
        .bind(&a.name)
        .bind(&body)
        .fetch_one(&mut *tx)
        .await?;
        let mut recipient = rid.to_owned();
        if active {
            sqlx::query("INSERT INTO run_inputs(run,message,kind) VALUES($1,$2,'steer')")
                .bind(rid)
                .bind(event)
                .execute(&mut *tx)
                .await?;
        } else if decision != "deny" {
            recipient = chat::dispatch(
                app,
                a,
                &t,
                &mut tx,
                chat::Dispatch {
                    agents: vec![agent.into()],
                    message: event,
                    readers: std::slice::from_ref(&a.uid),
                    grants: &json!({}),
                    steer: false,
                },
            )
            .await?
            .into_iter()
            .next()
            .context("No responding agent")?;
            sqlx::query("UPDATE runs next SET ceiling=prev.ceiling,readers=prev.readers,grants=prev.grants,root_event=prev.root_event,routine_dispatch=prev.routine_dispatch FROM runs prev WHERE next.id=$1 AND prev.id=$2").bind(&recipient).bind(rid).execute(&mut *tx).await?;
        }
        if decision != "deny" {
            sqlx::query("INSERT INTO access_grants(id,origin,target,role,actions,issuer) VALUES($1,$2,$3,$4,$5,$6)").bind(id("gr")).bind(if decision=="thread"{tid}else{&recipient}).bind(target).bind(req.get::<Option<String>,_>("role")).bind(acts).bind(&a.uid).execute(&mut *tx).await?;
        }
        sqlx::query("UPDATE access_requests SET decision=$2 WHERE id=$1")
            .bind(field(d, "request")?)
            .bind(decision)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        let _ = app.events.send(field(&t, "mission")?.into());
        return Ok(json!({"decision":decision}));
    }
    let origin = field(d, "origin")?;
    writable_origin(app, a, origin).await?;
    match op {
        "access.grants" => rows(
            &app.db,
            "SELECT to_jsonb(g) FROM access_grants g WHERE origin=$1 AND issuer=$2 ORDER BY target",
            &[origin, &a.uid],
        )
        .await,
        "access.grant" => {
            let (target, _) = validate_target(app, a, target(d)?).await?;
            let grant = id("gr");
            sqlx::query("INSERT INTO access_grants(id,origin,target,actions,role,issuer,delegable) VALUES($1,$2,$3,$4,$5,$6,$7)").bind(&grant).bind(origin).bind(target).bind(requested(d)?).bind(d["role"].as_str()).bind(&a.uid).bind(d["delegable"]==true).execute(&app.db).await?;
            Ok(json!({"id":grant}))
        }
        "access.revoke" => {
            execute(
                &app.db,
                "DELETE FROM access_grants WHERE id=$1 AND origin=$2 AND issuer=$3",
                &[field(d, "grant")?, origin, &a.uid],
            )
            .await?;
            Ok(json!({"revoked":true}))
        }
        _ => bail!("Unknown operation"),
    }
}
pub async fn pat(app: &App, a: &Actor, d: &Value) -> Result<Option<Value>> {
    if d.get("role").is_none() && d.get("permission").is_none() && d.get("target").is_none() {
        return Ok(None);
    }
    let (target, _) = validate_target(app, a, target(d)?).await?;
    Ok(Some(json!([Grant {
        target,
        actions: requested(d)?,
        delegable: false
    }])))
}
pub async fn job_policy(
    app: &App,
    a: &Actor,
    origin: Option<&str>,
    d: &Value,
) -> Result<Option<Value>> {
    let Some(origin) = origin else {
        if a.scope.is_some() || d.get("policy").is_some_and(|p| !p.is_null()) {
            bail!("Choose a thread for a scoped routine");
        }
        return Ok(None);
    };
    let (tid, _) = canonical(app, origin).await?;
    let mut grants = if let Some(request) = d.get("policy") {
        serde_json::from_value::<Vec<Grant>>(request.clone())?
    } else {
        vec![Grant::new(
            &tid,
            &["post", "dispatch", "thread.side"],
            false,
        )]
    };
    for grant in &mut grants {
        if grant.actions.iter().any(|action| rule(action).is_none()) {
            bail!("Unknown or non-delegable permission");
        }
        grant.target = validate_target(app, a, &grant.target).await?.0;
    }
    if let Some(scope) = &a.scope {
        let effective = scope.effective(app).await?;
        for grant in &grants {
            let (key, target_mid) = canonical(app, &grant.target).await?;
            for action in &grant.actions {
                if !effective
                    .iter()
                    .any(|g| g.delegable && g.allows(action, &key, &target_mid))
                    || !scope.allows(action, &key, &target_mid)
                {
                    bail!("Routine scope exceeds delegable access")
                }
            }
        }
    }

    Ok(Some(json!(grants)))
}
