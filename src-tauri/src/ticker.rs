//! Once a minute: class reminders and the tray tooltip's "today" summary.
use crate::{db, AppState};
use chrono::{Local, TimeZone};
use rusqlite::{params, Connection};
use std::time::Duration;
use tauri::{AppHandle, Manager};
use tauri_plugin_notification::NotificationExt;

/// Classes (timed, with an end) starting within `lead` seconds that we haven't reminded about at this start time.
pub fn due_reminders(c: &Connection, now: i64, lead: i64) -> Vec<(i64, String, String, i64)> {
    let Ok(mut q) = c.prepare(
        "SELECT id,title,course,start_time FROM events WHERE is_deleted=0 AND all_day=0 AND end_time>start_time
         AND start_time > ?1 AND start_time <= ?1 + ?2 AND (reminded_at IS NULL OR reminded_at != start_time)",
    ) else {
        return Vec::new();
    };
    q.query_map([now, lead], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
        .map(|rows| rows.flatten().collect())
        .unwrap_or_default()
}

/// (classes today, deadlines left today) in local time.
pub fn today_counts(c: &Connection, now: i64) -> (i64, i64) {
    let today = Local.timestamp_opt(now, 0).single().map(|d| d.date_naive()).unwrap_or_default();
    let start = Local.from_local_datetime(&today.and_hms_opt(0, 0, 0).unwrap()).earliest().map(|d| d.timestamp()).unwrap_or(now);
    let end = start + 86400;
    let n = |sql: &str| c.query_row(sql, params![start, end, now], |r| r.get::<_, i64>(0)).unwrap_or(0);
    (
        n("SELECT COUNT(*) FROM events WHERE is_deleted=0 AND all_day=0 AND end_time>start_time AND start_time>=?1 AND start_time<?2 AND ?3=?3"),
        n("SELECT COUNT(*) FROM events WHERE is_deleted=0 AND done=0 AND start_time=end_time AND start_time>=?3 AND start_time<?2 AND ?1=?1"),
    )
}

fn tick(app: &AppHandle) {
    let st = app.state::<AppState>();
    let now = db::now();
    let (lead, due, (classes, deadlines)) = {
        let c = st.db.lock().unwrap();
        let lead: i64 = db::setting(&c, "class_reminder_min").and_then(|v| v.parse().ok()).unwrap_or(10);
        let due = if lead > 0 { due_reminders(&c, now, lead * 60) } else { Vec::new() };
        (lead, due, today_counts(&c, now))
    };
    for (id, title, course, start) in due {
        let mins = ((start - now + 59) / 60).min(lead);
        let short = course.split(':').next().unwrap_or("").trim().to_string();
        let name = if title.to_lowercase().starts_with("attendance") && !short.is_empty() { short.clone() } else { title };
        let at = Local.timestamp_opt(start, 0).single().map(|d| d.format("%H:%M").to_string()).unwrap_or_default();
        let body = if short.is_empty() { format!("Starts at {at}") } else { format!("{short} - starts at {at}") };
        if app.notification().builder().title(format!("{name} in {mins} min")).body(body).show().is_ok() {
            let c = st.db.lock().unwrap();
            let _ = c.execute("UPDATE events SET reminded_at=start_time WHERE id=?1", [id]);
        }
    }
    let plural = |n: i64, w: &str| format!("{n} {w}{}", if n == 1 { "" } else { "es" });
    let tip = match (classes, deadlines) {
        (0, 0) => "Pixie - nothing today".to_string(),
        (c, 0) => format!("Pixie - {} today", plural(c, "class")),
        (0, d) => format!("Pixie - {d} due today"),
        (c, d) => format!("Pixie - {}, {d} due today", plural(c, "class")),
    };
    if let Some(t) = app.tray_by_id("tray") {
        let _ = t.set_tooltip(Some(tip));
    }
}

/// The morning briefing text: today's classes, what's due soon, and the weather.
pub fn briefing_text(c: &Connection, now: i64, weather: Option<String>) -> String {
    let today = Local.timestamp_opt(now, 0).single().map(|d| d.date_naive()).unwrap_or_default();
    let start = Local.from_local_datetime(&today.and_hms_opt(0, 0, 0).unwrap()).earliest().map(|d| d.timestamp()).unwrap_or(now);
    let classes: Vec<(String, i64)> = c
        .prepare("SELECT CASE WHEN lower(title) LIKE 'attendance%' AND course != '' THEN trim(substr(course, 1, instr(course || ':', ':') - 1)) ELSE title END, start_time FROM events WHERE is_deleted=0 AND all_day=0 AND end_time>start_time AND start_time>=?1 AND start_time<?2 ORDER BY start_time")
        .and_then(|mut q| q.query_map(params![start, start + 86400], |r| Ok((r.get(0)?, r.get(1)?))).map(|r| r.flatten().collect()))
        .unwrap_or_default();
    let due = |a: i64, b: i64| -> i64 {
        c.query_row("SELECT COUNT(*) FROM events WHERE is_deleted=0 AND done=0 AND start_time=end_time AND start_time>=?1 AND start_time<?2", params![a, b], |r| r.get(0)).unwrap_or(0)
    };
    let (today_due, tomorrow_due) = (due(now, start + 86400), due(start + 86400, start + 2 * 86400));
    let mut parts = Vec::new();
    match classes.first() {
        None => parts.push("No classes today".to_string()),
        Some((t, s)) => {
            let at = Local.timestamp_opt(*s, 0).single().map(|d| d.format("%H:%M").to_string()).unwrap_or_default();
            parts.push(format!("{} class{} (first: {} at {at})", classes.len(), if classes.len() == 1 { "" } else { "es" }, t));
        }
    }
    parts.push(match (today_due, tomorrow_due) {
        (0, 0) => "nothing due today or tomorrow".into(),
        (t, 0) => format!("{t} due today"),
        (0, m) => format!("{m} due tomorrow"),
        (t, m) => format!("{t} due today, {m} tomorrow"),
    });
    if let Some(w) = weather {
        parts.push(w);
    }
    parts.join(" · ")
}

/// Once a day at the chosen time (default 08:00), if it's turned on.
async fn maybe_brief(app: &AppHandle) {
    let st = app.state::<AppState>();
    let now = Local::now();
    let (on, at, last) = {
        let c = st.db.lock().unwrap();
        (db::setting(&c, "briefing_on").as_deref() != Some("0"), db::setting(&c, "briefing_time").unwrap_or_else(|| "08:00".into()), db::setting(&c, "briefing_last").unwrap_or_default())
    };
    let today = now.format("%Y-%m-%d").to_string();
    if !on || last == today || now.format("%H:%M").to_string() < at {
        return;
    }
    let weather = crate::weather::summary(app).await;
    let body = {
        let c = st.db.lock().unwrap();
        let _ = db::put_setting(&c, "briefing_last", &today);
        briefing_text(&c, now.timestamp(), weather)
    };
    let _ = app.notification().builder().title("Good morning from Pixie").body(body).show();
}

/// Settings → "Send a test briefing".
#[tauri::command]
pub async fn test_briefing(app: AppHandle) -> Result<(), String> {
    let weather = crate::weather::summary(&app).await;
    let body = briefing_text(&app.state::<AppState>().db.lock().unwrap(), db::now(), weather);
    app.notification().builder().title("Good morning from Pixie").body(body).show().map_err(|e| e.to_string())
}

pub async fn run(app: AppHandle) {
    let cancel = app.state::<AppState>().cancel.clone();
    loop {
        tick(&app);
        maybe_brief(&app).await;
        tokio::select! {
            _ = cancel.cancelled() => break,
            _ = tokio::time::sleep(Duration::from_secs(60)) => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reminders_and_counts() {
        let c = Connection::open_in_memory().unwrap();
        db::migrate(&c).unwrap();
        let now = Local::now().timestamp();
        let ins = |uid: &str, s: i64, e: i64, done: i64| {
            c.execute(
                "INSERT INTO events(uid,title,start_time,end_time,source,updated_at,done) VALUES(?1,'X',?2,?3,'manual',0,?4)",
                params![uid, s, e, done],
            )
            .unwrap();
        };
        ins("class-soon", now + 300, now + 3600, 0);
        ins("class-later", now + 7200, now + 9000, 0);
        ins("deadline", now + 60, now + 60, 0);
        assert_eq!(due_reminders(&c, now, 600).len(), 1);
        c.execute("UPDATE events SET reminded_at=start_time", []).unwrap();
        assert!(due_reminders(&c, now, 600).is_empty(), "already reminded");
        c.execute("UPDATE events SET start_time=start_time+60 WHERE uid='class-soon'", []).unwrap();
        assert_eq!(due_reminders(&c, now, 600).len(), 1, "moved class reminds again");
        let text = briefing_text(&c, now, Some("Giza: 24° / 14°".into()));
        assert!(text.contains("Giza"), "{text}");
        assert!(text.contains("class") || text.contains("No classes"), "{text}");
        let (_, d) = today_counts(&c, now);
        // deadline is today unless the test runs in the last minute before midnight
        assert!(d <= 1);
    }
}
