use crate::{db, secret_get, secret_set, AppState};
use chrono::{Local, TimeZone};
use icalendar::{Calendar, CalendarComponent, CalendarDateTime, Component, DatePerhapsTime};
use rusqlite::{params, Connection};
use serde::Serialize;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_notification::NotificationExt;

#[derive(Debug, Clone)]
pub struct FeedEvent {
    pub uid: String,
    pub title: String,
    pub description: String,
    pub course: String,
    pub start: i64,
    pub end: i64,
    pub all_day: bool,
}

/// Strip tags and decode the common entities. Output is only ever shown via textContent.
pub fn html_to_text(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut in_tag = false;
    let mut tag = String::new();
    for ch in s.chars() {
        match (in_tag, ch) {
            (false, '<') => {
                in_tag = true;
                tag.clear();
            }
            (true, '>') => {
                in_tag = false;
                let t = tag.trim_start_matches('/').to_ascii_lowercase();
                if t.starts_with("br") || t.starts_with("p") || t.starts_with("div") || t.starts_with("li") {
                    out.push('\n');
                }
            }
            (true, c) => tag.push(c),
            (false, c) => out.push(c),
        }
    }
    let out = out
        .replace("&nbsp;", " ")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&amp;", "&");
    // collapse runs of blank lines / trailing spaces
    let lines: Vec<&str> = out.lines().map(str::trim).collect();
    let mut res = String::new();
    let mut blank = false;
    for l in lines {
        if l.is_empty() {
            if !blank && !res.is_empty() {
                res.push('\n');
            }
            blank = true;
        } else {
            if !res.is_empty() && !res.ends_with('\n') {
                res.push('\n');
            }
            res.push_str(l);
            blank = false;
        }
    }
    res.trim().to_string()
}

fn ts(d: DatePerhapsTime) -> Option<(i64, bool)> {
    // shortcut: TZID/floating times are read as system-local; Moodle exports UTC so this rarely matters.
    let local = |n: chrono::NaiveDateTime| Local.from_local_datetime(&n).earliest().map(|d| d.timestamp());
    match d {
        DatePerhapsTime::DateTime(CalendarDateTime::Utc(u)) => Some((u.timestamp(), false)),
        DatePerhapsTime::DateTime(CalendarDateTime::Floating(n)) => local(n).map(|t| (t, false)),
        DatePerhapsTime::DateTime(CalendarDateTime::WithTimezone { date_time, .. }) => local(date_time).map(|t| (t, false)),
        DatePerhapsTime::Date(d) => local(d.and_hms_opt(0, 0, 0)?).map(|t| (t, true)),
    }
}

fn unescape(s: &str) -> String {
    s.replace("\\n", "\n").replace("\\N", "\n").replace("\\,", ",").replace("\\;", ";")
}

pub fn parse(ics: &str) -> Result<Vec<FeedEvent>, String> {
    let cal: Calendar = ics.parse().map_err(|e: String| format!("Invalid calendar: {e}"))?;
    let mut out = Vec::new();
    for c in &cal.components {
        let CalendarComponent::Event(e) = c else { continue };
        let (Some(uid), Some((start, all_day))) = (e.get_uid(), e.get_start().and_then(ts)) else { continue };
        let end = e.get_end().and_then(ts).map(|x| x.0).unwrap_or(start);
        // all-day DTEND is exclusive; store the last second of the final day
        let end = if all_day && end > start { end - 1 } else { end.max(start) };
        out.push(FeedEvent {
            uid: uid.to_string(),
            title: unescape(e.get_summary().unwrap_or("(untitled)")),
            description: html_to_text(&unescape(e.get_description().unwrap_or(""))),
            course: unescape(
                e.property_value("CATEGORIES")
                    .or_else(|| e.multi_properties().get("CATEGORIES")?.first().map(|p| p.value()))
                    .unwrap_or(""),
            ),
            start,
            end,
            all_day,
        });
    }
    Ok(out)
}

/// Upsert rules: new -> insert; untouched -> update; edited or deleted -> leave; missing -> keep.
/// Returns how many rows actually changed.
pub fn apply(c: &Connection, items: &[FeedEvent], now: i64) -> rusqlite::Result<usize> {
    let mut q = c.prepare(
        "INSERT INTO events(uid,title,description,course,start_time,end_time,all_day,source,updated_at)
         VALUES(?1,?2,?3,?4,?5,?6,?7,'moodle',?8)
         ON CONFLICT(uid) DO UPDATE SET
           title=excluded.title, description=excluded.description, course=excluded.course,
           start_time=excluded.start_time, end_time=excluded.end_time, all_day=excluded.all_day,
           updated_at=excluded.updated_at,
           notified_at = CASE WHEN start_time=excluded.start_time THEN notified_at ELSE NULL END
         WHERE user_edited=0 AND is_deleted=0 AND source='moodle' AND (
           title IS NOT excluded.title OR description IS NOT excluded.description OR course IS NOT excluded.course
           OR start_time IS NOT excluded.start_time OR end_time IS NOT excluded.end_time OR all_day IS NOT excluded.all_day)",
    )?;
    let mut changed = 0;
    for e in items {
        changed += q.execute(params![e.uid, e.title, e.description, e.course, e.start, e.end, e.all_day, now])?;
    }
    Ok(changed)
}

/// Feed items whose UID we've never stored. Empty on the very first import (no toast for 70 old events).
pub fn new_items<'a>(c: &Connection, items: &'a [FeedEvent]) -> Vec<&'a FeedEvent> {
    let any: bool = c.query_row("SELECT EXISTS(SELECT 1 FROM events WHERE source='moodle')", [], |r| r.get(0)).unwrap_or(true);
    if !any {
        return Vec::new();
    }
    let Ok(mut q) = c.prepare("SELECT 1 FROM events WHERE uid=?1") else { return Vec::new() };
    items.iter().filter(|e| !q.exists([&e.uid]).unwrap_or(true)).collect()
}

fn notify_new(app: &AppHandle, fresh: &[&FeedEvent]) {
    let short = |c: &str| c.split(':').next().unwrap_or(c).trim().to_string();
    let (title, body) = match fresh {
        [] => return,
        [e] => (format!("New on Moodle: {}", e.title), short(&e.course)),
        many => (
            format!("{} new items on Moodle", many.len()),
            many.iter().take(3).map(|e| e.title.as_str()).collect::<Vec<_>>().join(", ")
                + if many.len() > 3 { ", ..." } else { "" },
        ),
    };
    let _ = app.notification().builder().title(&title).body(&body).show();
}

pub async fn sync(app: &AppHandle) -> Result<usize, String> {
    let st = app.state::<AppState>();
    let url = secret_get("moodle_url").ok_or("not_configured")?;
    let result = async {
        let body = st
            .http
            .get(&url)
            .send()
            .await
            .and_then(|r| r.error_for_status())
            .map_err(|e| format!("Download failed: {}", e.without_url()))?
            .text()
            .await
            .map_err(|e| e.to_string())?;
        let items = parse(&body)?;
        let c = st.db.lock().unwrap();
        let fresh = new_items(&c, &items);
        let changed = apply(&c, &items, db::now()).map_err(|e| e.to_string())?;
        drop(c);
        notify_new(app, &fresh);
        Ok::<_, String>((items.len(), changed))
    }
    .await;
    let c = st.db.lock().unwrap();
    let _ = db::put_setting(&c, "last_sync_at", &db::now().to_string());
    match result {
        Ok((count, changed)) => {
            let _ = db::put_setting(&c, "last_sync_count", &count.to_string());
            let _ = db::put_setting(&c, "last_sync_error", "");
            drop(c);
            if changed > 0 {
                let _ = app.emit("schedule-updated", ());
            }
            Ok(count)
        }
        Err(e) => {
            let _ = db::put_setting(&c, "last_sync_error", &e);
            Err(e)
        }
    }
}

pub async fn sync_if_stale(app: &AppHandle, max_age: i64) {
    let last = {
        let st = app.state::<AppState>();
        let c = st.db.lock().unwrap();
        db::setting(&c, "last_sync_at").and_then(|v| v.parse::<i64>().ok()).unwrap_or(0)
    };
    if db::now() - last >= max_age {
        let _ = sync(app).await;
    }
}

/// Toast each point-in-time deadline due in the next 24 h exactly once.
pub fn notify_due(app: &AppHandle) {
    let st = app.state::<AppState>();
    let now = db::now();
    let due: Vec<(i64, String, String, i64)> = {
        let c = st.db.lock().unwrap();
        let Ok(mut q) = c.prepare(
            "SELECT id,title,course,start_time FROM events WHERE is_deleted=0 AND done=0 AND notified_at IS NULL
             AND start_time=end_time AND start_time BETWEEN ?1 AND ?1 + 86400",
        ) else { return };
        q.query_map([now], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
            .map(|rows| rows.flatten().collect())
            .unwrap_or_default()
    };
    for (id, title, course, start) in due {
        let when = Local.timestamp_opt(start, 0).single().map(|d| d.format("%a %H:%M").to_string()).unwrap_or_default();
        let body = if course.is_empty() { format!("Due {when}") } else { format!("{course} - due {when}") };
        if app.notification().builder().title(&title).body(&body).show().is_ok() {
            let c = st.db.lock().unwrap();
            let _ = c.execute("UPDATE events SET notified_at=?2 WHERE id=?1", params![id, now]);
        }
    }
}

pub async fn background_loop(app: AppHandle) {
    let cancel = app.state::<AppState>().cancel.clone();
    loop {
        let _ = sync(&app).await;
        notify_due(&app);
        tokio::select! {
            _ = cancel.cancelled() => break,
            _ = tokio::time::sleep(Duration::from_secs(1800)) => {}
        }
    }
}

#[derive(Serialize)]
pub struct MoodleStatus {
    configured: bool,
    masked: String,
    last_sync_at: Option<i64>,
    last_sync_count: Option<i64>,
    last_sync_error: String,
}

#[tauri::command]
pub fn moodle_status(st: State<AppState>) -> MoodleStatus {
    let url = secret_get("moodle_url");
    let masked = url
        .as_deref()
        .and_then(|u| reqwest::Url::parse(u).ok())
        .map(|u| format!("{}/...(hidden)", u.host_str().unwrap_or("")))
        .unwrap_or_default();
    let c = st.db.lock().unwrap();
    let num = |k| db::setting(&c, k).and_then(|v| v.parse().ok());
    MoodleStatus {
        configured: url.is_some(),
        masked,
        last_sync_at: num("last_sync_at"),
        last_sync_count: num("last_sync_count"),
        last_sync_error: db::setting(&c, "last_sync_error").unwrap_or_default(),
    }
}

#[tauri::command]
pub async fn set_moodle_url(app: AppHandle, url: String) -> Result<usize, String> {
    let url = url.trim();
    let parsed = reqwest::Url::parse(url).map_err(|_| "That doesn't look like a URL")?;
    if parsed.scheme() != "https" {
        return Err("The Moodle URL must start with https://".into());
    }
    secret_set("moodle_url", url)?;
    sync(&app).await
}

#[tauri::command]
pub async fn sync_now(app: AppHandle) -> Result<usize, String> {
    let r = sync(&app).await;
    notify_due(&app);
    r
}

#[cfg(test)]
mod tests {
    use super::*;

    const FEED: &str = include_str!("../../tests/fixtures/moodle.ics");

    fn mem() -> Connection {
        let c = Connection::open_in_memory().unwrap();
        db::migrate(&c).unwrap();
        c
    }

    #[test]
    fn parses_fixture() {
        let v = parse(FEED).unwrap();
        assert_eq!(v.len(), 4);
        let deadline = v.iter().find(|e| e.uid == "deadline-1@moodle").unwrap();
        assert_eq!(deadline.start, deadline.end);
        assert_eq!(deadline.course, "ENG201");
        let class = v.iter().find(|e| e.uid == "class-1@moodle").unwrap();
        assert_eq!(class.end - class.start, 5400);
        let allday = v.iter().find(|e| e.uid == "allday-1@moodle").unwrap();
        assert!(allday.all_day && allday.end > allday.start);
        let html = v.iter().find(|e| e.uid == "html-1@moodle").unwrap();
        assert!(!html.description.contains('<'), "{}", html.description);
        assert!(html.description.contains("Submit via Turnitin & email"));
    }

    #[test]
    fn edited_and_deleted_survive_resync() {
        let c = mem();
        let items = parse(FEED).unwrap();
        assert!(new_items(&c, &items).is_empty(), "first import never toasts");
        assert_eq!(apply(&c, &items, 1).unwrap(), 4);
        let mut extra = items.clone();
        extra.push(FeedEvent { uid: "brand-new@moodle".into(), ..items[0].clone() });
        let fresh = new_items(&c, &extra);
        assert_eq!(fresh.len(), 1);
        assert_eq!(fresh[0].uid, "brand-new@moodle");
        assert_eq!(apply(&c, &items, 2).unwrap(), 0, "no-op resync changes nothing");

        c.execute("UPDATE events SET title='My title', user_edited=1 WHERE uid='deadline-1@moodle'", []).unwrap();
        c.execute("UPDATE events SET is_deleted=1 WHERE uid='class-1@moodle'", []).unwrap();

        let mut changed: Vec<FeedEvent> = items.clone();
        for e in &mut changed {
            e.title = format!("{} v2", e.title);
        }
        changed.retain(|e| e.uid != "allday-1@moodle"); // dropped from the rolling window
        assert_eq!(apply(&c, &changed, 3).unwrap(), 1, "only html-1 is updatable");

        let get = |uid: &str| -> (String, i64) {
            c.query_row("SELECT title,is_deleted FROM events WHERE uid=?1", [uid], |r| Ok((r.get(0)?, r.get(1)?))).unwrap()
        };
        assert_eq!(get("deadline-1@moodle").0, "My title");
        assert_eq!(get("class-1@moodle").1, 1);
        assert!(get("html-1@moodle").0.ends_with(" v2"));
        assert_eq!(get("allday-1@moodle").1, 0, "missing from feed is kept");
    }

    #[test]
    fn strips_html() {
        assert_eq!(html_to_text("<p>a &amp; b</p><p><script>x</script>c</p>"), "a & b\nxc");
    }
}
