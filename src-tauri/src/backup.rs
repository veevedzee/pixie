//! Backup: everything Pixie stores (events, checklists, study history, settings) in one JSON file.
//! Secrets (Moodle link, Microsoft sign-in) live in Credential Manager and are never included.
//! The same format is read and written by the web demo (web/backend.js).
use crate::AppState;
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_opener::OpenerExt;

#[derive(Serialize, Deserialize)]
pub struct Backup {
    pub app: String, // "pixie"
    pub version: i64,
    pub exported_at: i64,
    pub events: Vec<BEvent>,
    pub subtasks: Vec<BSubtask>,
    pub sessions: Vec<BSession>,
    pub settings: std::collections::BTreeMap<String, String>,
}
#[derive(Serialize, Deserialize)]
pub struct BEvent {
    pub uid: String,
    pub title: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub course: String,
    pub start_time: i64,
    pub end_time: i64,
    #[serde(default)]
    pub all_day: bool,
    #[serde(default = "manual")]
    pub source: String,
    #[serde(default)]
    pub user_edited: bool,
    #[serde(default)]
    pub done: bool,
    #[serde(default)]
    pub deleted: bool,
    // reminders already sent, so a restore doesn't send them again
    #[serde(default)]
    pub notified_at: Option<i64>,
    #[serde(default)]
    pub reminded_at: Option<i64>,
}
fn manual() -> String {
    "manual".into()
}
#[derive(Serialize, Deserialize)]
pub struct BSubtask {
    pub event_uid: String,
    pub text: String,
    #[serde(default)]
    pub done: bool,
}
#[derive(Serialize, Deserialize)]
pub struct BSession {
    pub started_at: i64,
    pub minutes: i64,
    #[serde(default)]
    pub course: String,
}

/// Settings that belong to this PC or to a running timer, not to you: never exported or overwritten.
fn machine_only(k: &str) -> bool {
    k.starts_with("web_hwnd_") || k.starts_with("focus_phase") || k.starts_with("focus_ends") || k.starts_with("focus_left")
        || k.starts_with("focus_block_") || matches!(k, "anghami_pid" | "auto_backup_at" | "autostart" | "borderless")
        || k.starts_with("moodle_last") || k.starts_with("ms_")
}

pub fn export(c: &Connection) -> rusqlite::Result<Backup> {
    let events = c
        .prepare("SELECT uid,title,description,course,start_time,end_time,all_day,source,user_edited,done,is_deleted,notified_at,reminded_at FROM events ORDER BY id")?
        .query_map([], |r| {
            Ok(BEvent {
                uid: r.get(0)?, title: r.get(1)?, description: r.get(2)?, course: r.get(3)?, start_time: r.get(4)?, end_time: r.get(5)?,
                all_day: r.get(6)?, source: r.get(7)?, user_edited: r.get(8)?, done: r.get(9)?, deleted: r.get(10)?,
                notified_at: r.get(11)?, reminded_at: r.get(12)?,
            })
        })?
        .collect::<Result<_, _>>()?;
    let subtasks = c
        .prepare("SELECT e.uid, s.text, s.done FROM subtasks s JOIN events e ON e.id = s.event_id ORDER BY s.event_id, s.ord, s.id")?
        .query_map([], |r| Ok(BSubtask { event_uid: r.get(0)?, text: r.get(1)?, done: r.get(2)? }))?
        .collect::<Result<_, _>>()?;
    let sessions = c
        .prepare("SELECT started_at, minutes, course FROM focus_sessions ORDER BY started_at")?
        .query_map([], |r| Ok(BSession { started_at: r.get(0)?, minutes: r.get(1)?, course: r.get(2)? }))?
        .collect::<Result<_, _>>()?;
    let settings = c
        .prepare("SELECT key, value FROM settings")?
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?
        .filter_map(Result::ok)
        .filter(|(k, _)| !machine_only(k))
        .collect();
    Ok(Backup { app: "pixie".into(), version: 1, exported_at: crate::db::now(), events, subtasks, sessions, settings })
}

/// Replaces events, checklists and study history with the backup's; merges its settings in.
pub fn import(c: &mut Connection, b: &Backup) -> Result<(), String> {
    if b.app != "pixie" || b.version != 1 {
        return Err("That file isn't a Pixie backup.".into());
    }
    let es = |e: rusqlite::Error| e.to_string();
    let tx = c.transaction().map_err(es)?;
    tx.execute_batch("DELETE FROM subtasks; DELETE FROM events; DELETE FROM focus_sessions;").map_err(es)?;
    let now = crate::db::now();
    for e in &b.events {
        let source = if e.source == "moodle" { "moodle" } else { "manual" };
        tx.execute(
            "INSERT OR IGNORE INTO events(uid,title,description,course,start_time,end_time,all_day,source,user_edited,done,is_deleted,updated_at,notified_at,reminded_at)
             VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14)",
            params![e.uid, e.title, e.description, e.course, e.start_time, e.end_time.max(e.start_time), e.all_day, source, e.user_edited, e.done, e.deleted, now, e.notified_at, e.reminded_at],
        )
        .map_err(es)?;
    }
    for (i, s) in b.subtasks.iter().enumerate() {
        tx.execute(
            "INSERT INTO subtasks(event_id,text,done,ord) SELECT id, ?2, ?3, ?4 FROM events WHERE uid = ?1",
            params![s.event_uid, s.text.chars().take(200).collect::<String>(), s.done, i as i64],
        )
        .map_err(es)?;
    }
    for s in &b.sessions {
        tx.execute("INSERT INTO focus_sessions(started_at,minutes,course) VALUES(?1,?2,?3)", params![s.started_at, s.minutes.max(0), s.course]).map_err(es)?;
    }
    for (k, v) in b.settings.iter().filter(|(k, _)| !machine_only(k)) {
        tx.execute("INSERT INTO settings(key,value) VALUES(?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value", params![k, v]).map_err(es)?;
    }
    tx.commit().map_err(es)
}

fn stamp() -> String {
    chrono::Local::now().format("%Y-%m-%d").to_string()
}

/// Saves a backup to Documents\Pixie backups and shows it in File Explorer.
#[tauri::command]
pub fn backup_export(app: AppHandle, st: State<AppState>) -> Result<String, String> {
    let b = export(&st.db.lock().unwrap()).map_err(|e| e.to_string())?;
    let dir = app.path().document_dir().map_err(|e| e.to_string())?.join("Pixie backups");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join(format!("pixie-backup-{}.json", stamp()));
    std::fs::write(&path, serde_json::to_vec_pretty(&b).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    let _ = app.opener().reveal_item_in_dir(&path);
    Ok(path.display().to_string())
}

/// Loads a backup file's text (the page reads the file the user picks).
#[tauri::command]
pub fn backup_import(app: AppHandle, st: State<AppState>, json: String) -> Result<(), String> {
    let b: Backup = serde_json::from_str(&json).map_err(|_| "That file isn't a Pixie backup.".to_string())?;
    let mut c = st.db.lock().unwrap();
    // keep a copy of what's being replaced, just in case
    if let Ok(old) = export(&c) {
        if let Ok(dir) = app.path().app_data_dir() {
            let _ = std::fs::create_dir_all(dir.join("backups"));
            let _ = std::fs::write(dir.join("backups").join("before-import.json"), serde_json::to_vec(&old).unwrap_or_default());
        }
    }
    import(&mut c, &b)
}

/// On launch: a weekly automatic backup in the app's data folder, keeping the last 5.
pub fn auto_backup(app: &AppHandle) {
    let st = app.state::<AppState>();
    let c = st.db.lock().unwrap();
    let last: i64 = crate::db::setting(&c, "auto_backup_at").and_then(|v| v.parse().ok()).unwrap_or(0);
    if crate::db::now() - last < 7 * 86400 {
        return;
    }
    let (Ok(b), Ok(dir)) = (export(&c), app.path().app_data_dir()) else { return };
    let dir = dir.join("backups");
    if std::fs::create_dir_all(&dir).is_err() || std::fs::write(dir.join(format!("auto-{}.json", stamp())), serde_json::to_vec(&b).unwrap_or_default()).is_err() {
        return;
    }
    let _ = crate::db::put_setting(&c, "auto_backup_at", &crate::db::now().to_string());
    let mut autos: Vec<_> = std::fs::read_dir(&dir).into_iter().flatten().flatten().map(|e| e.path())
        .filter(|p| p.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.starts_with("auto-"))).collect();
    autos.sort();
    for old in autos.iter().take(autos.len().saturating_sub(5)) {
        let _ = std::fs::remove_file(old);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn round_trip_keeps_everything_but_machine_settings() {
        let mut a = crate::db::open(std::path::Path::new(":memory:")).unwrap();
        a.execute_batch(
            "INSERT INTO events(uid,title,start_time,end_time,source,updated_at,done) VALUES('u1','Quiz',100,200,'manual',0,1);
             INSERT INTO subtasks(event_id,text,done) SELECT id,'Revise',1 FROM events;
             INSERT INTO focus_sessions(started_at,minutes,course) VALUES(50,25,'ECE212');
             INSERT INTO settings VALUES('theme','glass'),('web_hwnd_2','123');",
        )
        .unwrap();
        let json = serde_json::to_string(&export(&a).unwrap()).unwrap();
        assert!(!json.contains("web_hwnd"));
        let mut b = crate::db::open(std::path::Path::new(":memory:")).unwrap();
        b.execute_batch("INSERT INTO events(uid,title,start_time,end_time,source,updated_at) VALUES('x','Old',1,2,'manual',0);").unwrap();
        import(&mut b, &serde_json::from_str(&json).unwrap()).unwrap();
        let n: (i64, i64, i64, String) = b
            .query_row("SELECT (SELECT COUNT(*) FROM events),(SELECT COUNT(*) FROM subtasks s JOIN events e ON e.id=s.event_id WHERE e.uid='u1'),(SELECT SUM(minutes) FROM focus_sessions),(SELECT value FROM settings WHERE key='theme')", [], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
            .unwrap();
        assert_eq!(n, (1, 1, 25, "glass".to_string()));
        assert!(import(&mut b, &Backup { app: "other".into(), version: 1, exported_at: 0, events: vec![], subtasks: vec![], sessions: vec![], settings: Default::default() }).is_err());
    }
}
