//! A mission's workspace directory holds repository checkouts and folders. Each entry has a
//! name unique in the workspace and a contributor whose access it uses. Once the contributor can
//! no longer read the mission, or use the entry's folder, the entry needs transfer: it stops
//! working until another member takes it over with their own access.

use super::engine::{Mount, Source};
use super::*;
use std::path::Path;

/// Reserves `name` in a mission's workspace for an entry that `contributor` provides, or that
/// awaits a contributor when there is none.
pub async fn claim(
    tx: &mut sqlx::PgConnection,
    mid: &str,
    name: &str,
    kind: &str,
    contributor: Option<&str>,
) -> Result<()> {
    let claimed = sqlx::query("INSERT INTO workspace_entries(mission,name,kind,contributor,needs_transfer) VALUES($1,$2,$3,$4,$4 IS NULL) ON CONFLICT DO NOTHING")
        .bind(mid).bind(name).bind(kind).bind(contributor).execute(&mut *tx).await?;
    if claimed.rows_affected() != 1 {
        bail!("Another repository or folder here is already named {name}");
    }
    Ok(())
}

/// Makes `contributor` responsible for an entry, resuming it.
pub async fn take_over(
    tx: &mut sqlx::PgConnection,
    mid: &str,
    name: &str,
    contributor: &str,
) -> Result<()> {
    sqlx::query("UPDATE workspace_entries SET contributor=$3,needs_transfer=false WHERE mission=$1 AND name=$2")
        .bind(mid).bind(name).bind(contributor).execute(&mut *tx).await?;
    Ok(())
}

/// Pauses an entry its contributor withdraws from, preserving its files.
pub async fn withdraw(app: &App, a: &Actor, mid: &str, name: &str) -> Result<()> {
    let withdrawn: Option<String> = sqlx::query_scalar("WITH w AS (UPDATE workspace_entries SET needs_transfer=true WHERE mission=$1 AND name=$2 AND contributor=$3 RETURNING mission,name), r AS (UPDATE repos SET connection=NULL FROM w WHERE repos.mission=w.mission AND repos.name=w.name) SELECT name FROM w")
        .bind(mid).bind(name).bind(&a.uid).fetch_optional(&app.db).await?;
    if withdrawn.is_none() {
        bail!("Access denied");
    }
    Ok(())
}

/// Removes an entry of the given kind from a mission.
pub async fn remove(app: &App, mid: &str, name: &str, kind: &str) -> Result<()> {
    execute(
        &app.db,
        "DELETE FROM workspace_entries WHERE mission=$1 AND name=$2 AND kind=$3",
        &[mid, name, kind],
    )
    .await
}

/// Copies a mission's entries into its fork. Each awaits someone delegating their own access.
pub async fn fork(tx: &mut sqlx::PgConnection, from: &str, to: &str) -> Result<()> {
    sqlx::query("INSERT INTO workspace_entries(mission,name,kind) SELECT $1,name,kind FROM workspace_entries WHERE mission=$2")
        .bind(to).bind(from).execute(&mut *tx).await?;
    sqlx::query("INSERT INTO repos(mission,name,remote,upstream,branch,status) SELECT $1,name,remote,upstream,CASE WHEN NOT read_only THEN $1 END,CASE WHEN read_only THEN '{}'::jsonb ELSE jsonb_build_object('fork_from',branch) END FROM repos WHERE mission=$2")
        .bind(to).bind(from).execute(&mut *tx).await?;
    sqlx::query("INSERT INTO mission_folders(mission,name,folder,path,writable) SELECT $1,name,folder,path,writable FROM mission_folders WHERE mission=$2")
        .bind(to).bind(from).execute(&mut *tx).await?;
    Ok(())
}

/// A mission's folders and whether each is ready to mount.
pub async fn folders(app: &App, mid: &str) -> Result<Value> {
    let mut list = rows(
        &app.db,
        "SELECT to_jsonb(f) FROM folder_details f WHERE mission=$1 ORDER BY name",
        &[mid],
    )
    .await?;
    let settings = config::get();
    for f in list.as_array_mut().unwrap() {
        let unavailable: Option<String> = if f["needs_transfer"] == true {
            None
        } else {
            match folders::root(&settings, opt(f, "folder_name")) {
                None => Some("The operator removed this folder".into()),
                Some(_) if !opt(f, "error").is_empty() => Some(opt(f, "error").into()),
                Some(root) => folders::resolve(&root, Path::new(opt(f, "path")))
                    .err()
                    .map(|e| e.to_string()),
            }
        };
        f["state"] = json!(match (&unavailable, f["needs_transfer"] == true) {
            (_, true) => "needs transfer",
            (Some(_), _) => "unavailable",
            _ if f["writable"] == true => "writable",
            _ => "read-only",
        });
        f["unavailable"] = json!(unavailable);
    }
    Ok(list)
}

/// The folders a run in this mission mounts in its workspace.
pub async fn mounts(app: &App, mid: &str) -> Result<Vec<Mount>> {
    let rows = sqlx::query("SELECT name,folder_name,path,writable FROM folder_details WHERE mission=$1 AND NOT needs_transfer AND configured AND can_read(contributor,mission) AND can_use_folder(contributor,folder)")
        .bind(mid).fetch_all(&app.db).await?;
    let settings = config::get();
    let mut mounts = Vec::new();
    for row in rows {
        let name: String = row.get("name");
        let Some(root) = folders::root(&settings, row.get("folder_name")) else {
            continue;
        };
        let path = PathBuf::from(row.get::<String, _>("path"));
        if let Err(e) = folders::resolve(&root, &path) {
            eprintln!("Mission {mid} runs without folder {name}: {e:#}");
            continue;
        }
        mounts.push(Mount {
            source: Source::Folder { root, path },
            target: format!("/workspace/{name}"),
            writable: row.get("writable"),
        });
    }
    Ok(mounts)
}
