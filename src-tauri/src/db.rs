use crate::AppState;
use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};
use tauri::State;

#[derive(Serialize, Debug, Clone)]
pub struct Event {
    pub id: i64,
    pub uid: String,
    pub title: String,
    pub description: String,
    pub course: String,
    pub start_time: i64,
    pub end_time: i64,
    pub all_day: bool,
    pub source: String,
    pub user_edited: bool,
    pub done: bool,
}

#[derive(Deserialize)]
pub struct EventInput {
    pub title: String,
    pub description: String,
    pub course: String,
    pub start_time: i64,
    pub end_time: i64,
    pub all_day: bool,
}

pub fn open(path: &std::path::Path) -> rusqlite::Result<Connection> {
    let c = Connection::open(path)?;
    migrate(&c)?;
    Ok(c)
}

/// Each step bumps user_version; add new steps below, never edit old ones.
pub fn migrate(c: &Connection) -> rusqlite::Result<()> {
    let v: i64 = c.pragma_query_value(None, "user_version", |r| r.get(0))?;
    if v < 1 {
        c.execute_batch(
            "BEGIN;
            CREATE TABLE events (
                id INTEGER PRIMARY KEY,
                uid TEXT UNIQUE NOT NULL,
                title TEXT NOT NULL,
                description TEXT NOT NULL DEFAULT '',
                course TEXT NOT NULL DEFAULT '',
                start_time INTEGER NOT NULL,
                end_time INTEGER NOT NULL,
                all_day INTEGER NOT NULL DEFAULT 0,
                source TEXT NOT NULL CHECK (source IN ('moodle','manual')),
                user_edited INTEGER NOT NULL DEFAULT 0,
                is_deleted INTEGER NOT NULL DEFAULT 0,
                notified_at INTEGER NULL,
                updated_at INTEGER NOT NULL
            );
            CREATE INDEX events_start ON events(start_time);
            CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
            PRAGMA user_version = 1;
            COMMIT;",
        )?;
    }
    if v < 2 {
        // done: assignment ticked off; reminded_at: start_time of the class we last sent a reminder for
        c.execute_batch(
            "BEGIN;
            ALTER TABLE events ADD COLUMN done INTEGER NOT NULL DEFAULT 0;
            ALTER TABLE events ADD COLUMN reminded_at INTEGER NULL;
            PRAGMA user_version = 2;
            COMMIT;",
        )?;
    }
    if v < 3 {
        c.execute_batch(
            "BEGIN;
            CREATE TABLE focus_sessions (
                id INTEGER PRIMARY KEY,
                started_at INTEGER NOT NULL,
                minutes INTEGER NOT NULL,
                course TEXT NOT NULL DEFAULT ''
            );
            CREATE INDEX focus_sessions_start ON focus_sessions(started_at);
            PRAGMA user_version = 3;
            COMMIT;",
        )?;
    }
    if v < 4 {
        c.execute_batch(
            "BEGIN;
            CREATE TABLE subtasks (
                id INTEGER PRIMARY KEY,
                event_id INTEGER NOT NULL,
                text TEXT NOT NULL,
                done INTEGER NOT NULL DEFAULT 0,
                ord INTEGER NOT NULL DEFAULT 0
            );
            CREATE INDEX subtasks_event ON subtasks(event_id);
            PRAGMA user_version = 4;
            COMMIT;",
        )?;
    }
    Ok(())
}

pub fn now() -> i64 {
    chrono::Utc::now().timestamp()
}

pub fn setting(c: &Connection, key: &str) -> Option<String> {
    c.query_row("SELECT value FROM settings WHERE key=?1", [key], |r| r.get(0))
        .optional()
        .ok()
        .flatten()
}

pub fn put_setting(c: &Connection, key: &str, value: &str) -> rusqlite::Result<()> {
    c.execute(
        "INSERT INTO settings(key,value) VALUES(?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        [key, value],
    )
    .map(|_| ())
}

const COLS: &str = "id,uid,title,description,course,start_time,end_time,all_day,source,user_edited,done";

fn row(r: &Row) -> rusqlite::Result<Event> {
    Ok(Event {
        id: r.get(0)?,
        uid: r.get(1)?,
        title: r.get(2)?,
        description: r.get(3)?,
        course: r.get(4)?,
        start_time: r.get(5)?,
        end_time: r.get(6)?,
        all_day: r.get(7)?,
        source: r.get(8)?,
        user_edited: r.get(9)?,
        done: r.get(10)?,
    })
}

fn get(c: &Connection, id: i64) -> rusqlite::Result<Event> {
    c.query_row(&format!("SELECT {COLS} FROM events WHERE id=?1"), [id], row)
}

fn validate(e: &EventInput) -> Result<(), String> {
    if e.title.trim().is_empty() {
        return Err("Title is required".into());
    }
    if e.end_time < e.start_time {
        return Err("End must be after start".into());
    }
    Ok(())
}

fn es(e: impl std::fmt::Display) -> String {
    e.to_string()
}

#[tauri::command]
pub fn list_events(st: State<AppState>, from: i64, to: i64) -> Result<Vec<Event>, String> {
    let c = st.db.lock().unwrap();
    let mut q = c
        .prepare(&format!(
            "SELECT {COLS} FROM events WHERE is_deleted=0 AND start_time < ?2 AND end_time >= ?1 ORDER BY start_time"
        ))
        .map_err(es)?;
    let v = q.query_map([from, to], row).map_err(es)?.collect::<Result<Vec<_>, _>>();
    v.map_err(es)
}

#[tauri::command]
pub fn create_event(st: State<AppState>, input: EventInput) -> Result<Event, String> {
    validate(&input)?;
    let c = st.db.lock().unwrap();
    let uid = format!("manual-{:032x}", rand::random::<u128>());
    c.execute(
        "INSERT INTO events(uid,title,description,course,start_time,end_time,all_day,source,updated_at)
         VALUES(?1,?2,?3,?4,?5,?6,?7,'manual',?8)",
        params![uid, input.title.trim(), input.description, input.course.trim(), input.start_time, input.end_time, input.all_day, now()],
    )
    .map_err(es)?;
    get(&c, c.last_insert_rowid()).map_err(es)
}

#[tauri::command]
pub fn update_event(st: State<AppState>, id: i64, input: EventInput) -> Result<Event, String> {
    validate(&input)?;
    let c = st.db.lock().unwrap();
    c.execute(
        "UPDATE events SET title=?2,description=?3,course=?4,start_time=?5,end_time=?6,all_day=?7,
         user_edited=1, updated_at=?8,
         notified_at = CASE WHEN start_time=?5 THEN notified_at ELSE NULL END
         WHERE id=?1",
        params![id, input.title.trim(), input.description, input.course.trim(), input.start_time, input.end_time, input.all_day, now()],
    )
    .map_err(es)?;
    get(&c, id).map_err(es)
}

#[tauri::command]
pub fn delete_event(st: State<AppState>, id: i64) -> Result<(), String> {
    let c = st.db.lock().unwrap();
    c.execute("UPDATE events SET is_deleted=1, updated_at=?2 WHERE id=?1", params![id, now()])
        .map(|_| ())
        .map_err(es)
}

#[tauri::command]
pub fn get_setting(st: State<AppState>, key: String) -> Option<String> {
    setting(&st.db.lock().unwrap(), &key)
}

#[tauri::command]
pub fn set_setting(st: State<AppState>, key: String, value: String) -> Result<(), String> {
    put_setting(&st.db.lock().unwrap(), &key, &value).map_err(es)
}

/// Ticks an assignment off (or back on). Done items get no more notifications.
#[tauri::command]
pub fn set_done(st: State<AppState>, id: i64, done: bool) -> Result<(), String> {
    let c = st.db.lock().unwrap();
    c.execute("UPDATE events SET done=?2 WHERE id=?1", params![id, done]).map(|_| ()).map_err(es)
}

/* ---------- checklists inside events ---------- */
#[derive(Serialize)]
pub struct Subtask {
    id: i64,
    event_id: i64,
    text: String,
    done: bool,
}

#[tauri::command]
pub fn list_subtasks(st: State<AppState>, event_id: i64) -> Result<Vec<Subtask>, String> {
    let c = st.db.lock().unwrap();
    let mut q = c.prepare("SELECT id,event_id,text,done FROM subtasks WHERE event_id=?1 ORDER BY ord, id").map_err(es)?;
    let v = q.query_map([event_id], |r| Ok(Subtask { id: r.get(0)?, event_id: r.get(1)?, text: r.get(2)?, done: r.get(3)? })).map_err(es)?;
    v.collect::<Result<Vec<_>, _>>().map_err(es)
}

/// (event_id, done, total) for every event that has a checklist; Up next shows "2/3".
#[tauri::command]
pub fn subtask_counts(st: State<AppState>) -> Result<Vec<(i64, i64, i64)>, String> {
    let c = st.db.lock().unwrap();
    let mut q = c.prepare("SELECT event_id, SUM(done), COUNT(*) FROM subtasks GROUP BY event_id").map_err(es)?;
    let v = q.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).map_err(es)?;
    v.collect::<Result<Vec<_>, _>>().map_err(es)
}

#[tauri::command]
pub fn add_subtask(st: State<AppState>, event_id: i64, text: String) -> Result<(), String> {
    let text = text.trim();
    if text.is_empty() || text.len() > 200 {
        return Err("Write a step (up to 200 characters)".into());
    }
    let c = st.db.lock().unwrap();
    c.execute(
        "INSERT INTO subtasks(event_id,text,ord) VALUES(?1,?2,(SELECT COALESCE(MAX(ord),0)+1 FROM subtasks WHERE event_id=?1))",
        params![event_id, text],
    )
    .map(|_| ())
    .map_err(es)
}

#[tauri::command]
pub fn set_subtask(st: State<AppState>, id: i64, done: bool) -> Result<(), String> {
    st.db.lock().unwrap().execute("UPDATE subtasks SET done=?2 WHERE id=?1", params![id, done]).map(|_| ()).map_err(es)
}

#[tauri::command]
pub fn delete_subtask(st: State<AppState>, id: i64) -> Result<(), String> {
    st.db.lock().unwrap().execute("DELETE FROM subtasks WHERE id=?1", [id]).map(|_| ()).map_err(es)
}
