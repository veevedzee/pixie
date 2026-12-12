//! Study timer (study / break cycles). Runs in the backend so it keeps going, and notifies,
//! while the window is closed to the tray. State lives in settings so a reopened window resumes it.
use crate::{db, AppState};
use serde::Serialize;
use std::sync::atomic::{AtomicU64, Ordering};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_notification::NotificationExt;

/// Bumped on every change; a waiter whose generation is stale just exits.
static GEN: AtomicU64 = AtomicU64::new(0);

#[derive(Serialize, Clone)]
pub struct Focus {
    phase: String, // idle | study | break
    ends_at: i64,  // when running
    left: i64,     // seconds left when paused (0 = running)
    study: i64,    // minutes
    brk: i64,      // minutes
    week_min: i64, // minutes studied this week
}

fn get_s(c: &rusqlite::Connection, k: &str, d: i64) -> i64 {
    db::setting(c, k).and_then(|v| v.parse().ok()).unwrap_or(d)
}
fn put(c: &rusqlite::Connection, k: &str, v: impl ToString) {
    let _ = db::put_setting(c, k, &v.to_string());
}
/// Local Monday 00:00 of this week, as a unix timestamp.
fn week_start(c: &rusqlite::Connection) -> i64 {
    use chrono::{Datelike, Local, TimeZone};
    let today = Local::now().date_naive();
    // the week starts on Monday, or Sunday if chosen in Settings (same as the calendars)
    let from_start = |c: &rusqlite::Connection| if db::setting(c, "week_start").as_deref() == Some("0") { today.weekday().num_days_from_sunday() } else { today.weekday().num_days_from_monday() };
    let monday = today - chrono::Duration::days(from_start(c) as i64);
    Local.from_local_datetime(&monday.and_hms_opt(0, 0, 0).unwrap()).earliest().map(|d| d.timestamp()).unwrap_or(0)
}

/// Saves a study block. Blocks shorter than a minute aren't worth a row.
fn log_session(c: &rusqlite::Connection, started_at: i64, secs: i64) {
    if secs >= 60 {
        let course = db::setting(c, "focus_course").unwrap_or_default();
        let _ = c.execute(
            "INSERT INTO focus_sessions(started_at, minutes, course) VALUES(?1, ?2, ?3)",
            rusqlite::params![started_at, (secs + 30) / 60, course],
        );
    }
}

/// Seconds actually studied in the current study block (pauses don't count).
fn studied_so_far(c: &rusqlite::Connection, f: &Focus, now: i64) -> i64 {
    let len = get_s(c, "focus_block_len", f.study * 60);
    let left = if f.left > 0 { f.left } else { (f.ends_at - now).max(0) };
    (len - left).max(0)
}

fn begin_study(c: &rusqlite::Connection, now: i64, mins: i64) {
    write(c, "study", now + mins * 60, 0);
    put(c, "focus_block_start", now);
    put(c, "focus_block_len", mins * 60);
}

fn read(c: &rusqlite::Connection) -> Focus {
    Focus {
        phase: db::setting(c, "focus_phase").unwrap_or_else(|| "idle".into()),
        ends_at: get_s(c, "focus_ends", 0),
        left: get_s(c, "focus_left", 0),
        study: get_s(c, "focus_study", 30),
        brk: get_s(c, "focus_break", 10),
        week_min: c
            .query_row("SELECT COALESCE(SUM(minutes),0) FROM focus_sessions WHERE started_at >= ?1", [week_start(c)], |r| r.get(0))
            .unwrap_or(0),
    }
}

fn write(c: &rusqlite::Connection, phase: &str, ends: i64, left: i64) {
    put(c, "focus_phase", phase);
    put(c, "focus_ends", ends);
    put(c, "focus_left", left);
}

/// Sleeps until the current phase ends, then notifies and starts the next phase.
fn spawn_waiter(app: AppHandle) {
    let my_gen = GEN.fetch_add(1, Ordering::SeqCst) + 1;
    tauri::async_runtime::spawn(async move {
        loop {
            let f = read(&app.state::<AppState>().db.lock().unwrap());
            if f.phase == "idle" || f.left > 0 {
                return;
            }
            let wait = (f.ends_at - db::now()).max(0) as u64;
            tokio::time::sleep(std::time::Duration::from_secs(wait)).await;
            if GEN.load(Ordering::SeqCst) != my_gen {
                return;
            }
            let (title, body, next, mins) = if f.phase == "study" {
                ("Break time", format!("Nice work. {} minute break.", f.brk), "break", f.brk)
            } else {
                ("Back to studying", format!("{} minutes of focus. You've got this.", f.study), "study", f.study)
            };
            {
                let st = app.state::<AppState>();
                let c = st.db.lock().unwrap();
                if f.phase == "study" {
                    let secs = get_s(&c, "focus_block_len", f.study * 60);
                    log_session(&c, get_s(&c, "focus_block_start", f.ends_at - secs), secs);
                    write(&c, next, db::now() + mins * 60, 0);
                } else {
                    begin_study(&c, db::now(), mins);
                }
            }
            let _ = app.notification().builder().title(title).body(body).show();
            let _ = app.emit("focus", ());
        }
    });
}

/// On launch: resume a running timer, or drop one that ended while Pixie wasn't running.
pub fn resume_on_launch(app: &AppHandle) {
    let f = read(&app.state::<AppState>().db.lock().unwrap());
    if f.phase != "idle" && f.left == 0 {
        if f.ends_at > db::now() {
            spawn_waiter(app.clone());
        } else {
            write(&app.state::<AppState>().db.lock().unwrap(), "idle", 0, 0);
        }
    }
}

#[tauri::command]
pub fn focus_get(st: State<AppState>) -> Focus {
    read(&st.db.lock().unwrap())
}

/// action: start | pause | resume | stop | skip
#[tauri::command]
pub fn focus_action(app: AppHandle, st: State<AppState>, action: String, study: Option<i64>, brk: Option<i64>) -> Result<Focus, String> {
    let c = st.db.lock().unwrap();
    if let Some(s) = study {
        put(&c, "focus_study", s.clamp(1, 240));
    }
    if let Some(b) = brk {
        put(&c, "focus_break", b.clamp(1, 120));
    }
    let f = read(&c);
    let now = db::now();
    let run = match action.as_str() {
        "start" => { begin_study(&c, now, f.study); true }
        "pause" if f.left == 0 && f.phase != "idle" => { write(&c, &f.phase, 0, (f.ends_at - now).max(1)); false }
        "resume" if f.left > 0 => { write(&c, &f.phase, now + f.left, 0); true }
        "skip" if f.phase != "idle" => {
            if f.phase == "study" {
                log_session(&c, get_s(&c, "focus_block_start", now), studied_so_far(&c, &f, now));
                write(&c, "break", now + f.brk * 60, 0);
            } else {
                begin_study(&c, now, f.study);
            }
            true
        }
        "stop" => {
            if f.phase == "study" {
                log_session(&c, get_s(&c, "focus_block_start", now), studied_so_far(&c, &f, now));
            }
            write(&c, "idle", 0, 0);
            false
        }
        "settings" => false,
        _ => return Err("bad action".into()),
    };
    GEN.fetch_add(1, Ordering::SeqCst); // cancels any old waiter
    let out = read(&c);
    drop(c);
    if run {
        spawn_waiter(app);
    }
    Ok(out)
}

#[derive(Serialize)]
pub struct Session {
    id: i64,
    started_at: i64,
    minutes: i64,
    course: String,
}

#[tauri::command]
pub fn focus_sessions(st: State<AppState>) -> Result<Vec<Session>, String> {
    let c = st.db.lock().unwrap();
    let mut q = c
        .prepare("SELECT id, started_at, minutes, course FROM focus_sessions ORDER BY started_at DESC LIMIT 5000")
        .map_err(|e| e.to_string())?;
    let rows = q
        .query_map([], |r| Ok(Session { id: r.get(0)?, started_at: r.get(1)?, minutes: r.get(2)?, course: r.get(3)? }))
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn focus_delete(st: State<AppState>, id: i64) -> Result<(), String> {
    st.db.lock().unwrap().execute("DELETE FROM focus_sessions WHERE id=?1", [id]).map(|_| ()).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn logs_only_real_sessions_and_counts_the_week() {
        let c = rusqlite::Connection::open_in_memory().unwrap();
        db::migrate(&c).unwrap();
        let now = db::now();
        log_session(&c, now - 600, 30); // under a minute: ignored
        log_session(&c, now - 600, 25 * 60 + 10);
        log_session(&c, week_start(&c) - 3600, 40 * 60); // last week
        let f = read(&c);
        assert_eq!(f.week_min, 25);
        let n: i64 = c.query_row("SELECT COUNT(*) FROM focus_sessions", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 2);
        // paused mid-block: 30 min block with 12 min left = 18 min studied
        put(&c, "focus_block_len", 1800);
        let paused = Focus { phase: "study".into(), ends_at: 0, left: 720, study: 30, brk: 10, week_min: 0 };
        assert_eq!(studied_so_far(&c, &paused, now), 1080);
    }
}
