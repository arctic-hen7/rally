use super::*;

pub async fn manager(app: &App, a: &Actor, target: &str) -> Result<()> {
    let allowed: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM library_resources WHERE id=$1 AND (creator=$2 OR $3))",
    )
    .bind(target)
    .bind(&a.uid)
    .bind(a.admin || a.owner)
    .fetch_one(&app.db)
    .await?;
    if !allowed {
        bail!("Access denied");
    }
    Ok(())
}

pub async fn privacy(app: &App, a: &Actor, d: &Value) -> Result<Value> {
    let target = field(d, "target")?;
    manager(app, a, target).await?;
    let mut tx = app.db.begin().await?;
    let table = if target.starts_with("a_") {
        "agents"
    } else {
        "skills"
    };
    let old: bool = sqlx::query_scalar(&format!(
        "SELECT private FROM {table} WHERE id=$1 FOR UPDATE"
    ))
    .bind(target)
    .fetch_one(&mut *tx)
    .await?;
    if let Some(private) = d["private"].as_bool() {
        if old && !private && table == "agents" && d["confirm"] != true {
            let attached:bool=sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM attachments a JOIN skills s ON s.id=a.skill WHERE a.target=$1 AND s.private)").bind(target).fetch_one(&mut *tx).await?;
            if attached {
                bail!(
                    "Confirm that everyone can use the attached private skills and their secrets through this agent"
                );
            }
        }
        sqlx::query(&format!("UPDATE {table} SET private=$2 WHERE id=$1"))
            .bind(target)
            .bind(private)
            .execute(&mut *tx)
            .await?;
    }
    if let Some(list) = d.get("invites") {
        let list = list
            .as_array()
            .ok_or_else(|| anyhow::anyhow!("Expected a list of people or group IDs"))?;
        sqlx::query("DELETE FROM resource_invites WHERE resource=$1")
            .bind(target)
            .execute(&mut *tx)
            .await?;
        for p in list {
            let principal = p
                .as_str()
                .ok_or_else(|| anyhow::anyhow!("Invalid principal"))?;
            let inserted=sqlx::query("INSERT INTO resource_invites SELECT $1,$2 WHERE EXISTS(SELECT id FROM people WHERE id=$2 UNION ALL SELECT id FROM groups WHERE id=$2)").bind(target).bind(principal).execute(&mut *tx).await?;
            if inserted.rows_affected() != 1 {
                bail!("Unknown principal");
            }
        }
    }
    let invites: Vec<String> = sqlx::query_scalar(
        "SELECT principal FROM resource_invites WHERE resource=$1 ORDER BY principal",
    )
    .bind(target)
    .fetch_all(&mut *tx)
    .await?;
    let targets = sqlx::query(
        "SELECT id, title AS name, 'mission.show' AS permission FROM missions
         WHERE (id IN (SELECT target FROM attachments WHERE skill=$1)
                OR id IN (SELECT mission FROM members WHERE principal=$1))
           AND can_read_context($2,$3,id)
         UNION ALL
         SELECT id, name, 'agent.show' FROM agents
         WHERE id IN (SELECT target FROM attachments WHERE skill=$1) AND can_discover($2,id)
         ORDER BY id",
    )
    .bind(target)
    .bind(&a.uid)
    .bind(&a.run)
    .fetch_all(&mut *tx)
    .await?
    .into_iter()
    .filter_map(|row| {
        let id: &str = row.get("id");
        a.scope
            .as_ref()
            .is_none_or(|scope| scope.allows(row.get("permission"), id, id))
            .then(|| json!({"id":id,"name":row.get::<&str,_>("name")}))
    })
    .collect::<Vec<_>>();
    tx.commit().await?;
    Ok(json!({"private":d["private"].as_bool().unwrap_or(old),"invites":invites,"targets":targets}))
}
