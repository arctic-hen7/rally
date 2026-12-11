//! Host directories the operator configures. Each belongs to the account matching its owner email,
//! who can share it like a mission: privately, or with invited people and groups plus admins.
//! Anyone who can use a folder can attach it, or a directory within it, to a mission they can
//! read, which delegates that directory to every member, as a repository does.

use super::*;
use std::path::{Component, Path};

/// The configured path of the folder named `name`.
pub fn root(settings: &config::Config, name: &str) -> Option<PathBuf> {
    settings
        .folders
        .iter()
        .find(|f| f.name == name)
        .map(|f| f.path.clone())
}

/// A directory within a folder, as entered by a person.
pub fn relative(path: &str) -> Result<PathBuf> {
    let path = Path::new(path.trim_matches('/'));
    if path
        .components()
        .any(|c| !matches!(c, Component::Normal(_)))
    {
        bail!("Choose a directory inside the folder");
    }
    Ok(path.into())
}

/// Where `path` within the folder at `root` is, provided each step is a real directory. Agents can
/// write inside a folder, so a symbolic link there must never lead a mount elsewhere on the host.
pub fn resolve(root: &Path, path: &Path) -> Result<PathBuf> {
    let shown = || format!("/{}", path.display());
    if !std::fs::metadata(root).is_ok_and(|m| m.is_dir()) {
        bail!("The folder is missing on the server");
    }
    let mut current = root.to_path_buf();
    for component in relative(&path.to_string_lossy())?.components() {
        current.push(component);
        let meta = std::fs::symlink_metadata(&current)
            .map_err(|_| anyhow::anyhow!("{} is missing", shown()))?;
        if meta.file_type().is_symlink() {
            bail!("{} passes through a symbolic link", shown());
        }
        if !meta.is_dir() {
            bail!("{} is not a directory", shown());
        }
    }
    Ok(current)
}

/// Records the configured folders, binding each to its owner's account.
pub async fn sync(app: &App) -> Result<()> {
    let settings = config::get();
    let mut tx = app.db.begin().await?;
    for f in &settings.folders {
        let error = resolve(&f.path, Path::new(""))
            .and_then(|path| Ok(std::fs::read_dir(path).map(drop)?))
            .err()
            .map(|e| format!("{e:#}"));
        // Ownership stays with the bound account until the operator names another email
        sqlx::query("INSERT INTO folders(id,name,owner_email,owner,writable,error) VALUES($1,$2,$3,(SELECT id FROM people WHERE lower(email)=lower($3)),$4,$5)
            ON CONFLICT(name) DO UPDATE SET writable=excluded.writable,configured=true,error=excluded.error,owner_email=excluded.owner_email,
                owner=CASE WHEN lower(folders.owner_email)=lower(excluded.owner_email) THEN coalesce(folders.owner,excluded.owner) ELSE excluded.owner END
            WHERE (folders.writable,folders.configured,folders.error,folders.owner_email,folders.owner) IS DISTINCT FROM
                (excluded.writable,true,excluded.error,excluded.owner_email,CASE WHEN lower(folders.owner_email)=lower(excluded.owner_email) THEN coalesce(folders.owner,excluded.owner) ELSE excluded.owner END)")
            .bind(id("fd")).bind(&f.name).bind(&f.owner).bind(f.writable).bind(error).execute(&mut *tx).await?;
    }
    let names: Vec<&str> = settings.folders.iter().map(|f| f.name.as_str()).collect();
    sqlx::query("UPDATE folders SET configured=false WHERE configured AND name<>ALL($1)")
        .bind(names)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok(())
}

/// A folder `uid` can use, by ID or name.
async fn usable<'e>(db: impl sqlx::PgExecutor<'e>, uid: &str, folder: &str) -> Result<Value> {
    sqlx::query_scalar(
        "SELECT to_jsonb(f) FROM folders f WHERE (id=$1 OR name=$1) AND can_use_folder($2,id)",
    )
    .bind(folder)
    .bind(uid)
    .fetch_optional(db)
    .await?
    .context("Unknown or inaccessible folder")
}

/// Checks the directory `d` selects in a folder `uid` can use: the `folder`, the `path` within it,
/// the `name` it takes in a workspace and whether it is `writable`.
pub async fn choose<'e>(db: impl sqlx::PgExecutor<'e>, uid: &str, d: &Value) -> Result<Value> {
    let f = usable(db, uid, field(d, "folder")?).await?;
    let path = relative(opt(d, "path"))?;
    let root =
        root(&config::get(), field(&f, "name")?).context("The operator removed this folder")?;
    resolve(&root, &path)?;
    let default = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| opt(&f, "name").into());
    let name = d["name"]
        .as_str()
        .filter(|n| !n.is_empty())
        .unwrap_or(&default);
    let writable = d["writable"] == true;
    if writable && f["writable"] != true {
        bail!("The operator made this folder read-only");
    }
    Ok(
        json!({"folder":f["id"],"folder_name":f["name"],"path":path,"name":rally_teams::slug(name)?,"writable":writable}),
    )
}

/// Whether `a` manages a folder's sharing: its owner, or an admin once it is shared.
fn manages(a: &Actor, f: &Value) -> bool {
    f["owner"] == a.uid || (f["private"] == false && (a.admin || a.owner))
}

pub async fn call(app: &App, a: &Actor, op: &str, d: &Value) -> Result<Value> {
    match op {
        "folder.list" => rows(&app.db, "SELECT to_jsonb(f)-'owner_email'||jsonb_build_object('owner_name',p.name,'manage',f.owner=$1 OR (NOT f.private AND $2::boolean)) FROM folders f LEFT JOIN people p ON p.id=f.owner WHERE can_use_folder($1,f.id) ORDER BY f.name", &[&a.uid, if a.admin || a.owner { "true" } else { "false" }]).await,
        "folder.browse" => {
            let f = usable(&app.db, &a.uid, field(d, "folder")?).await?;
            let root = root(&config::get(), field(&f, "name")?).context("The operator removed this folder")?;
            let path = relative(opt(d, "path"))?;
            let mut directories = Vec::new();
            for entry in std::fs::read_dir(resolve(&root, &path)?)? {
                let entry = entry?;
                let name = entry.file_name().to_string_lossy().into_owned();
                if entry.file_type()?.is_dir() && !name.starts_with('.') {
                    directories.push(name);
                }
            }
            directories.sort_by_key(|n| n.to_lowercase());
            directories.truncate(500);
            Ok(json!({"folder":f["id"],"path":path,"directories":directories}))
        }
        "folder.show" | "folder.share" => share(app, a, op, d).await,
        _ => attachment(app, a, op, d).await,
    }
}

async fn share(app: &App, a: &Actor, op: &str, d: &Value) -> Result<Value> {
    let f = usable(&app.db, &a.uid, field(d, "folder")?).await?;
    let fid = field(&f, "id")?;
    if !manages(a, &f) {
        bail!("Access denied");
    }
    let mut tx = app.db.begin().await?;
    sqlx::query("SELECT id FROM folders WHERE id=$1 FOR UPDATE")
        .bind(fid)
        .execute(&mut *tx)
        .await?;
    if op == "folder.share" {
        if let Some(private) = d["private"].as_bool() {
            if private && f["owner"] != a.uid {
                bail!("Only the owner can make a folder private");
            }
            sqlx::query("UPDATE folders SET private=$2 WHERE id=$1")
                .bind(fid)
                .bind(private)
                .execute(&mut *tx)
                .await?;
        }
        if let Some(list) = d.get("invites") {
            let list = list
                .as_array()
                .context("Expected a list of people or group IDs")?;
            sqlx::query("DELETE FROM folder_members WHERE folder=$1")
                .bind(fid)
                .execute(&mut *tx)
                .await?;
            for p in list {
                let principal = p.as_str().context("Invalid principal")?;
                let added = sqlx::query("INSERT INTO folder_members SELECT $1,$2 WHERE EXISTS(SELECT id FROM people WHERE id=$2 UNION ALL SELECT id FROM groups WHERE id=$2)")
                    .bind(fid).bind(principal).execute(&mut *tx).await?;
                if added.rows_affected() != 1 {
                    bail!("Unknown principal");
                }
            }
        }
        let conflicted: bool = sqlx::query_scalar("SELECT private AND EXISTS(SELECT 1 FROM folder_members WHERE folder=$1) FROM folders WHERE id=$1")
            .bind(fid).fetch_one(&mut *tx).await?;
        if conflicted {
            bail!(
                "Share the folder before inviting people, or remove every invitation before making it private"
            );
        }
    }
    let mut shown: Value = sqlx::query_scalar("SELECT to_jsonb(f)-'owner_email'||jsonb_build_object('owner_name',p.name,
            'invites',(SELECT coalesce(jsonb_agg(principal ORDER BY principal),'[]') FROM folder_members WHERE folder=f.id),
            'uses',(SELECT coalesce(jsonb_agg(jsonb_build_object('mission',d.mission,'title',CASE WHEN can_read($2,d.mission) THEN m.title END,
                'name',d.name,'path',d.path,'writable',d.writable,'contributor_name',d.contributor_name,'needs_transfer',d.needs_transfer) ORDER BY d.mission,d.name),'[]')
                FROM folder_details d JOIN missions m ON m.id=d.mission WHERE d.folder=f.id))
        FROM folders f LEFT JOIN people p ON p.id=f.owner WHERE f.id=$1")
        .bind(fid).bind(&a.uid).fetch_one(&mut *tx).await?;
    tx.commit().await?;
    shown["manage"] = json!(true);
    Ok(shown)
}

fn confirmation(writable: bool) -> String {
    format!(
        "Confirm that all present and future members of this mission and its hosted agents may {} this folder",
        if writable { "read and change" } else { "read" }
    )
}

async fn attachment(app: &App, a: &Actor, op: &str, d: &Value) -> Result<Value> {
    let mid = mission(app, a, field(d, "mission")?).await?;
    match op {
        "folder.add" | "folder.takeover" => {
            let chosen = if op == "folder.add" {
                choose(&app.db, &a.uid, d).await?
            } else {
                let attached = one(&app.db, "SELECT jsonb_build_object('folder',folder,'path',path,'name',name,'writable',writable) FROM folder_details WHERE mission=$1 AND name=$2", &[&mid, field(d, "name")?]).await?;
                choose(&app.db, &a.uid, &attached).await?
            };
            let (name, fid) = (field(&chosen, "name")?, field(&chosen, "folder")?);
            if d["confirm"] != true {
                let cap: bool = sqlx::query_scalar("SELECT writable FROM folders WHERE id=$1")
                    .bind(fid)
                    .fetch_one(&app.db)
                    .await?;
                bail!("{}", confirmation(chosen["writable"] == true && cap));
            }
            let directory = git::workspace(app, &mid).join(name);
            if op == "folder.add"
                && std::fs::read_dir(&directory).is_ok_and(|mut entries| entries.next().is_some())
            {
                bail!("The workspace already has files at {name}. Choose another name");
            }
            let mut tx = app.db.begin().await?;
            sqlx::query("LOCK TABLE members,group_members,people,folder_members IN SHARE MODE")
                .execute(&mut *tx)
                .await?;
            let allowed: bool =
                sqlx::query_scalar("SELECT can_read($1,$2) AND can_use_folder($1,$3)")
                    .bind(&a.uid)
                    .bind(&mid)
                    .bind(fid)
                    .fetch_one(&mut *tx)
                    .await?;
            if !allowed {
                bail!("Access denied");
            }
            sqlx::query("SELECT id FROM missions WHERE id=$1 FOR UPDATE")
                .bind(&mid)
                .execute(&mut *tx)
                .await?;
            if op == "folder.add" {
                workspace::claim(&mut tx, &mid, name, "folder", Some(&a.uid)).await?;
                sqlx::query("INSERT INTO mission_folders(mission,name,folder,path,writable) VALUES($1,$2,$3,$4,$5)")
                    .bind(&mid).bind(name).bind(fid).bind(opt(&chosen, "path")).bind(chosen["writable"] == true)
                    .execute(&mut *tx).await?;
            } else {
                workspace::take_over(&mut tx, &mid, name, &a.uid).await?;
            }
            tx.commit().await?;
        }
        "folder.withdraw" => workspace::withdraw(app, a, &mid, field(d, "name")?).await?,
        "folder.remove" => workspace::remove(app, &mid, field(d, "name")?, "folder").await?,
        _ => bail!("Unknown folder operation"),
    }
    let _ = app.events.send(mid.clone());
    workspace::folders(app, &mid).await
}
