//! Plans study time on its own: spreads 1-hour blocks over the free hours before each deadline and
//! test, and reminds you about both. Worked out fresh each time, so it always fits the calendar.
//! web/backend.js has the same rules for the web demo.
use crate::{db, AppState};
use chrono::{Duration, Local, NaiveDate, TimeZone, Timelike};
use rusqlite::{params, Connection};
use serde::Serialize;
use std::collections::HashMap;
use tauri::{AppHandle, Manager, State};

const HOUR: i64 = 3600;
const DAY: i64 = 86400;
const MAX_A_DAY: usize = 3;
/// Best hours first: early evening, then the afternoon, then late morning.
const HOURS: [u32; 12] = [17, 18, 19, 20, 16, 15, 14, 21, 13, 12, 11, 10];

#[derive(Serialize, Debug, Clone)]
pub struct Block {
    pub event_id: i64,
    #[serde(skip)]
    pub uid: String,
    pub title: String,
    pub course: String,
    pub due: i64,
    pub start: i64,
    pub end: i64,
}

fn date(ts: i64) -> NaiveDate {
    Local.timestamp_opt(ts, 0).single().map(|d| d.date_naive()).unwrap_or_default()
}
fn clock(ts: i64, f: &str) -> String {
    Local.timestamp_opt(ts, 0).single().map(|d| d.format(f).to_string()).unwrap_or_default()
}
/// "MTH214: Linear Algebra" and "mth214 Tutorial" are both MTH214.
fn code(course: &str) -> String {
    course.split([':', ' ']).next().unwrap_or("").to_uppercase()
}

/// Minutes to plan for a test (same words as isExam in app.js), or None if it isn't one.
fn test_minutes(title: &str) -> Option<i64> {
    let t = title.to_lowercase();
    let has = |list: &[&str]| t.split(|c: char| !c.is_alphanumeric()).any(|w| list.contains(&w));
    if has(&["project", "report", "assignment", "submission", "homework", "hw"]) {
        None
    } else if has(&["quiz", "quizzes"]) {
        Some(120)
    } else if has(&["exam", "exams", "midterm", "midterms", "final", "finals", "test", "tests"]) || t.contains("mid-term") {
        Some(240)
    } else {
        None
    }
}

pub fn plan(c: &Connection, now: i64) -> Vec<Block> {
    type Ev = (i64, String, String, String, i64, i64, bool, bool);
    let evs: Vec<Ev> = c
        .prepare("SELECT id,uid,title,course,start_time,end_time,all_day,done FROM events WHERE is_deleted=0 AND end_time>?1 AND start_time<=?1+?2 ORDER BY start_time")
        .and_then(|mut q| {
            q.query_map([now, 14 * DAY], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?, r.get(7)?)))
                .map(|r| r.flatten().collect())
        })
        .unwrap_or_default();
    // time already studied for a course this week counts towards its nearest deadline
    let mut studied: HashMap<String, i64> = HashMap::new();
    if let Ok(mut q) = c.prepare("SELECT course,minutes FROM focus_sessions WHERE started_at>?1") {
        if let Ok(rows) = q.query_map([now - 7 * DAY], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?))) {
            for (course, m) in rows.flatten().filter(|(course, _)| !course.is_empty()) {
                *studied.entry(code(&course)).or_default() += m;
            }
        }
    }
    let mut busy: Vec<(i64, i64)> = evs.iter().filter(|e| !e.6 && e.5 > e.4).map(|e| (e.4, e.5)).collect();
    let today = date(now);
    let mut per_day: HashMap<i64, usize> = HashMap::new();
    let mut out: Vec<Block> = Vec::new();
    for (id, uid, title, course, due, end, all_day, done) in evs {
        let test = test_minutes(&title);
        // Moodle also lists when a quiz opens: nothing to hand in then
        if done || due <= now || title.to_lowercase().ends_with(" opens") || !(test.is_some() || (!all_day && due == end)) {
            continue;
        }
        let mut need = test.unwrap_or(120);
        if let Some(m) = studied.get_mut(&code(&course)) {
            let used = need.min(*m);
            need -= used;
            *m -= used;
        }
        let blocks = (need + 59) / 60;
        let last = (date(due) - today).num_days();
        let first = (last - if test.is_some() { 7 } else { 5 }).max(0);
        let mut mine: Vec<i64> = Vec::new();
        for k in 0..blocks {
            let want = first + k * (last - first) / blocks;
            let days: Vec<i64> = (want..=last).chain((first..want).rev()).collect();
            // one block a day for the same thing, unless there's no other room
            let slot = [true, false].iter().find_map(|&spread| {
                days.iter().filter(|d| !(spread && mine.contains(d)) && per_day.get(d).copied().unwrap_or(0) < MAX_A_DAY).find_map(|&d| {
                    HOURS.iter().find_map(|&hr| {
                        let s = Local.from_local_datetime(&(today + Duration::days(d)).and_hms_opt(hr, 0, 0)?).earliest()?.timestamp();
                        (s > now && s + HOUR <= due && !busy.iter().any(|b| s < b.1 && s + HOUR > b.0)).then_some((d, s))
                    })
                })
            });
            let Some((d, s)) = slot else { break };
            busy.push((s, s + HOUR));
            *per_day.entry(d).or_default() += 1;
            mine.push(d);
            out.push(Block { event_id: id, uid: uid.clone(), title: title.clone(), course: code(&course), due, start: s, end: s + HOUR });
        }
    }
    out.sort_by_key(|b| b.start);
    out
}

fn on(c: &Connection) -> bool {
    db::setting(c, "plan_on").as_deref() != Some("0")
}

#[tauri::command]
pub fn study_plan(st: State<AppState>) -> Vec<Block> {
    let c = st.db.lock().unwrap();
    if on(&c) { plan(&c, db::now()) } else { Vec::new() }
}

/// (key that marks it as sent, title, body, tab to open)
type Note = (String, String, String, &'static str);

/// What to remind about right now: 3 days and 3 hours before a deadline or test (24 hours ahead is
/// moodle_sync::notify_due), and when a planned study hour is about to start.
fn notes(c: &Connection, now: i64, sent: &[&str]) -> Vec<Note> {
    let name = |t: &str| t.trim_end_matches(" is due").to_string();
    let hour = Local.timestamp_opt(now, 0).single().map(|d| d.hour()).unwrap_or(12);
    let blocks = plan(c, now);
    let mut out: Vec<Note> = Vec::new();
    let due: Vec<(i64, String, String, String, i64, bool)> = c
        .prepare("SELECT id,uid,title,course,start_time,(all_day=0 AND start_time=end_time) FROM events WHERE is_deleted=0 AND done=0 AND start_time>?1 AND start_time<=?1+?2 ORDER BY start_time")
        .and_then(|mut q| q.query_map(params![now, 3 * DAY], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?))).map(|r| r.flatten().collect()))
        .unwrap_or_default();
    let mut early: Vec<Note> = Vec::new();
    for (id, uid, title, course, at, point) in due {
        let test = test_minutes(&title).is_some();
        if !(point || test) || title.to_lowercase().ends_with(" opens") {
            continue;
        }
        let left = at - now;
        let key = |stage: &str| format!("{uid}@{at}@{stage}");
        let verb = if test { "is" } else { "is due" };
        let from = if course.is_empty() { String::new() } else { format!("{} - ", code(&course)) };
        if left <= 3 * HOUR {
            let k = key("3h");
            if !sent.contains(&k.as_str()) {
                let away = if left < HOUR { format!("{} min", (left / 60).max(1)) } else { format!("{} h {} min", left / HOUR, left % HOUR / 60) };
                out.push((k, format!("{} {verb} very soon", name(&title)), format!("{from}{}, {away} left", clock(at, "%H:%M")), "today"));
            }
        } else if left > DAY && (9..21).contains(&hour) {
            let k = key("3d");
            if !sent.contains(&k.as_str()) {
                let h = blocks.iter().filter(|b| b.event_id == id).count();
                let planned = if h > 0 { format!(". I planned {h} h of study for it") } else { String::new() };
                early.push((k, format!("Hey, {} {verb} soon", name(&title)), format!("{from}{}{planned}", clock(at, "%A %H:%M")), "today"));
            }
        }
    }
    // several at once (e.g. the first time) become one notification
    if early.len() > 1 {
        let keys = early.iter().map(|n| n.0.as_str()).collect::<Vec<_>>().join("\n");
        let list = early.iter().take(3).map(|n| n.1.trim_start_matches("Hey, ").trim_end_matches(" soon").trim_end_matches(" is due").trim_end_matches(" is")).collect::<Vec<_>>().join(", ");
        let more = if early.len() > 3 { ", ..." } else { "" };
        out.push((keys, format!("Hey, {} things are coming up in 3 days", early.len()), format!("{list}{more}. Your study plan is on the Today tab"), "today"));
    } else {
        out.append(&mut early);
    }
    let studying = db::setting(c, "focus_phase").as_deref() == Some("study");
    if let Some(b) = blocks.iter().find(|b| b.start - now <= 300).filter(|_| !studying) {
        let k = format!("{}@{}@study", b.uid, date(now));
        if !sent.contains(&k.as_str()) {
            let what = if b.course.is_empty() || b.title.to_uppercase().starts_with(&b.course) { name(&b.title) } else { format!("{} {}", b.course, name(&b.title)) };
            out.push((k, format!("Study time: {what}"), format!("1 hour planned at {}. It's on {}", clock(b.start, "%H:%M"), clock(b.due, "%A %H:%M")), "focus"));
        }
    }
    out
}

/// Called once a minute by the ticker.
pub fn remind(app: &AppHandle) {
    let st = app.state::<AppState>();
    let (list, mut sent) = {
        let c = st.db.lock().unwrap();
        if !on(&c) {
            return;
        }
        let sent = db::setting(&c, "plan_sent").unwrap_or_default();
        (notes(&c, db::now(), &sent.lines().collect::<Vec<_>>()), sent)
    };
    if list.is_empty() {
        return;
    }
    for (key, title, body, tab) in list {
        if crate::notify::show(app, &title, &body, tab).is_ok() {
            sent = format!("{sent}\n{key}");
        }
    }
    let lines: Vec<&str> = sent.lines().filter(|l| !l.is_empty()).collect();
    let keep = lines[lines.len().saturating_sub(300)..].join("\n");
    let _ = db::put_setting(&st.db.lock().unwrap(), "plan_sent", &keep);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(day: i64, h: u32, m: u32) -> i64 {
        let d = NaiveDate::from_ymd_opt(2026, 3, 2).unwrap() + Duration::days(day); // a Monday
        Local.from_local_datetime(&d.and_hms_opt(h, m, 0).unwrap()).earliest().unwrap().timestamp()
    }
    fn setup(rows: &[(&str, &str, i64, i64)]) -> Connection {
        let c = Connection::open_in_memory().unwrap();
        db::migrate(&c).unwrap();
        for (i, (t, course, s, e)) in rows.iter().enumerate() {
            c.execute("INSERT INTO events(uid,title,course,start_time,end_time,source,updated_at) VALUES(?1,?2,?3,?4,?5,'manual',0)", params![format!("u{i}"), t, course, s, e]).unwrap();
        }
        c
    }

    #[test]
    fn plans_free_hours_before_the_deadline() {
        let due = at(3, 23, 59);
        let c = setup(&[("Problem set is due", "MTH214: Algebra", due, due), ("Lab", "PHY201", at(0, 16, 30), at(0, 18, 30)), ("Quiz 2 opens", "MTH214", at(2, 9, 0), at(2, 9, 0))]);
        let p = plan(&c, at(0, 9, 0));
        assert_eq!(p.len(), 2, "2 h for an assignment, nothing for 'opens': {p:?}");
        assert_eq!(p[0].start, at(0, 19, 0), "after the lab");
        assert!(date(p[1].start) > date(p[0].start) && p[1].end <= due);
        c.execute("INSERT INTO focus_sessions(started_at,minutes,course) VALUES(?1,60,'mth214')", [at(0, 7, 0)]).unwrap();
        assert_eq!(plan(&c, at(0, 9, 0)).len(), 1, "an hour already studied");
        c.execute("UPDATE events SET done=1", []).unwrap();
        assert!(plan(&c, at(0, 9, 0)).is_empty());
    }

    #[test]
    fn never_overlaps_or_overfills_a_day() {
        let rows: Vec<_> = (0..8).map(|i| ("CSE231 Midterm", "CSE231", at(4 + i % 3, 10, 0), at(4 + i % 3, 12, 0))).collect();
        let p = plan(&setup(&rows), at(0, 9, 0));
        assert!(p.windows(2).all(|w| w[0].end <= w[1].start), "{p:?}");
        for b in &p {
            assert!(b.end <= b.due && p.iter().filter(|x| date(x.start) == date(b.start)).count() <= MAX_A_DAY);
        }
    }

    #[test]
    fn reminds_once_per_stage() {
        let due = at(2, 23, 59);
        let c = setup(&[("Lab report is due", "PHY201", due, due)]);
        let n = notes(&c, at(0, 10, 0), &[]);
        assert_eq!(n.len(), 1);
        assert!(n[0].1 == "Hey, Lab report is due soon" && n[0].2.contains("2 h"), "{n:?}");
        assert!(notes(&c, at(0, 10, 0), &[&n[0].0]).is_empty(), "already sent");
        assert!(notes(&c, at(0, 3, 0), &[]).is_empty(), "not at night");
        assert!(notes(&c, at(2, 22, 0), &[]).iter().any(|n| n.1.contains("very soon")));
        assert!(notes(&c, at(0, 16, 56), &[&n[0].0]).iter().any(|n| n.3 == "focus"), "planned hour is starting");
        let c = setup(&[("A is due", "X", due, due), ("B is due", "Y", due, due)]);
        assert_eq!(notes(&c, at(0, 10, 0), &[]).len(), 1, "grouped");
    }
}
