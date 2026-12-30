'use strict';
// All untrusted text (event titles, descriptions, email) goes through textContent via h().

// Saved theme / transparency / borderless, injected by Rust before the page loads.
if (window.__BOOT) Object.assign(document.documentElement.dataset, window.__BOOT);

const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];

function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) {
    if (kid == null || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

const errText = (e) => (typeof e === 'string' ? e : e?.message || String(e));

/* ---------- dates ---------- */
const DAY = 86400000;
const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
// first day of the week: Monday (weekStart 1) or Sunday (0), from Settings
let weekStart = 1;
const weekStartOf = (d) => addDays(startOfDay(d), -((d.getDay() - weekStart + 7) % 7));
const sameDay = (a, b) => a.toDateString() === b.toDateString();
const key = (d) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
const pad = (n) => String(n).padStart(2, '0');
const isoDate = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const hhmm = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const fmtTime = (ts) => new Date(ts * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
function relative(ts) {
  const s = ts - Date.now() / 1000;
  const a = Math.abs(s);
  if (a < 60) return 'just now';
  if (a < 3600) return rtf.format(Math.round(s / 60), 'minute');
  if (a < 86400) return rtf.format(Math.round(s / 3600), 'hour');
  if (a < 86400 * 7) return rtf.format(Math.round(s / 86400), 'day');
  return new Date(ts * 1000).toLocaleDateString([], { day: 'numeric', month: 'short' });
}


/* Moodle course names look like "MTH214: Linear Algebra...-2026FALL-TUT-05A": show "MTH214 Tutorial". */
const KINDS = { LECT: 'Lecture', TUT: 'Tutorial', LAB: 'Lab', SEM: 'Seminar' };
function shortCourse(c) {
  if (!c) return '';
  const code = c.split(':')[0].trim();
  const kind = (c.match(/-(LECT|TUT|LAB|SEM)-/) || [])[1];
  return code.length < c.length ? `${code}${kind ? ' ' + KINDS[kind] : ''}` : c;
}
window.PixieEvents = (args) => listEvents(args); // used by grades.js
async function listEvents(args) {
  const evs = await invoke('list_events', args);
  for (const ev of evs) {
    ev.short = shortCourse(ev.course);
    // Moodle attendance sessions are really the class itself.
    ev.name = /^attendance\b/i.test(ev.title) && ev.short ? ev.short : ev.title;
  }
  return evs;
}

/* ---------- state ---------- */
let hideWeekends = false, embedOutlook = false, weekStyle = 'list', dragJustEnded = false;
const state = { view: 'today', mode: 'month', cursor: startOfDay(new Date()), events: [], mail: null, mailSel: 0 };

/* ---------- navigation ---------- */
function showView(v) {
  state.view = v;
  $$('.rail-btn').forEach((b) => (b.dataset.view === v ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current')));
  for (const s of $$('.view')) s.hidden = s.id !== `view-${v}`;
  hideWebExcept(v);
  if (v === 'today') { loadToday(); loadTodayWeather(); }
  if (v === 'inbox') loadMail(true);
  if (v === 'whatsapp') loadWhatsApp();
  if (v === 'focus') loadFocus();
  if (v === 'anghami') loadAnghami();
  if (v === 'courses') loadCourses();
  if (v === 'weather') loadWeather();
  if (v === 'grades') window.loadGrades?.();
  if (v === 'settings') loadSettings();
  if (v === 'schedule') loadSchedule();
}
$$('.rail-btn').forEach((b) => b.addEventListener('click', () => showView(b.dataset.view)));

/* ---------- calendar ---------- */
function range() {
  const c = state.cursor;
  if (state.mode === 'month') {
    const start = weekStartOf(new Date(c.getFullYear(), c.getMonth(), 1));
    return [start, addDays(start, 42)];
  }
  if (state.mode === 'week') {
    const start = weekStartOf(c);
    return [start, addDays(start, 7)];
  }
  return [c, addDays(c, 14)];
}

function move(dir) {
  const c = state.cursor;
  if (state.mode === 'month') state.cursor = new Date(c.getFullYear(), c.getMonth() + dir, 1);
  else state.cursor = addDays(c, dir * (state.mode === 'week' ? 7 : 14));
  loadEvents();
}

async function loadEvents() {
  const [from, to] = range();
  try {
    state.events = await listEvents({ from: Math.floor(from / 1000), to: Math.floor(to / 1000) });
  } catch (e) {
    state.events = [];
    $('#cal-body').replaceChildren(h('div', { class: 'empty' }, h('strong', { text: 'Could not load events' }), errText(e)));
    return;
  }
  renderCalendar();
  loadUpNext();
}

function bucket() {
  const map = new Map();
  for (const ev of state.events) {
    let d = startOfDay(new Date(ev.start_time * 1000));
    const end = new Date(ev.end_time * 1000);
    for (let i = 0; i < 42 && d <= end; i++, d = addDays(d, 1)) {
      const k = key(d);
      if (!map.has(k)) map.set(k, []);
      map.get(k).push(ev);
    }
  }
  return map;
}

const isDeadline = (ev) => !ev.all_day && ev.start_time === ev.end_time;
// Colour follows what an event is (class / assignment / all-day), not where it came from.
// Tests and exams are spotted by name (works for Moodle quizzes and for ones you add);
// "final project/report" style deadlines are not tests.
const isExam = (ev) => /\b(exams?|midterms?|mid-terms?|finals?|quiz(zes)?|tests?|lab exam)\b/i.test(ev.title) && !/\b(project|report|assignment|submission|homework|hw)\b/i.test(ev.title);
const kind = (ev) => (isExam(ev) ? 'exam' : isDeadline(ev) ? 'due' : ev.all_day ? 'allday' : 'class');
window.PixieKind = kind; // used by grades.js (attendance)
const timeLabel = (ev) => (ev.all_day ? 'All day' : isDeadline(ev) ? `Due ${fmtTime(ev.start_time)}` : fmtTime(ev.start_time));
const srcLabel = (ev) => (ev.source === 'moodle' ? 'Moodle' : 'Mine');

function chip(ev) {
  const edited = ev.source === 'moodle' && ev.user_edited;
  return h(
    'button',
    {
      class: `chip ${kind(ev)}${ev.done ? ' done' : ''}`,
      title: `${srcLabel(ev)}${edited ? ' (edited)' : ''}: ${ev.name}${ev.short ? ' · ' + ev.short : ''}`,
      onclick: (e) => { e.stopPropagation(); if (!dragJustEnded) openEditor(ev); },
    },
    ev.source === 'moodle' ? h('span', { class: 'src', 'aria-hidden': 'true', text: edited ? 'M*' : 'M' }) : null,
    h('span', { class: 'sr-src', text: `${srcLabel(ev)}${edited ? ', edited' : ''}: ` }),
    h('span', { class: 'time', text: timeLabel(ev) }),
    h('span', { class: 't', text: ev.name }),
  );
}

function tags(ev) {
  return h('span', { class: 'tags' },
    h('span', { class: `tag ${ev.source}`, text: srcLabel(ev) }),
    ev.source === 'moodle' && ev.user_edited ? h('span', { class: 'tag edited', text: 'edited' }) : null);
}

function renderCalendar() {
  const [from] = range();
  const today = startOfDay(new Date());
  const byDay = bucket();
  const body = $('#cal-body');
  const title = $('#cal-title');
  $$('.segmented button[data-mode]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.mode === state.mode)));
  $('#week-style').hidden = state.mode !== 'week';
  $$('#week-style button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.wstyle === weekStyle)));

  if (state.mode === 'month') {
    title.textContent = state.cursor.toLocaleDateString([], { month: 'long', year: 'numeric' });
    const grid = h('div', { class: 'month panel', role: 'grid' });
    for (let i = 0; i < 7; i++) grid.append(h('div', { class: 'dow', role: 'columnheader', text: addDays(from, i).toLocaleDateString([], { weekday: 'short' }) }));
    for (let i = 0; i < 42; i++) {
      const d = addDays(from, i);
      const evs = byDay.get(key(d)) || [];
      const shown = evs;
      grid.append(h('div', {
        'data-day': isoDate(d),
        class: `day${d.getMonth() !== state.cursor.getMonth() ? ' out' : ''}${sameDay(d, today) ? ' today' : ''}`,
        role: 'gridcell',
        onclick: () => openEditor(null, d),
      },
      h('button', { class: 'day-num', 'aria-label': `Add event on ${d.toLocaleDateString([], { dateStyle: 'full' })}`, text: d.getDate(), onclick: (e) => { e.stopPropagation(); openEditor(null, d); } }),
      shown.map(dragChip),
      h('button', { class: 'more chip', hidden: true, onclick: (e) => { e.stopPropagation(); openDay(d, evs); } })));
    }
    body.replaceChildren(grid);
    fitMonth();
  } else if (state.mode === 'week' && weekStyle === 'grid') {
    const end = addDays(from, 6);
    title.textContent = `${from.toLocaleDateString([], { day: 'numeric', month: 'short' })} – ${end.toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' })}`;
    renderSchedule(state.events, from, body, false);
  } else if (state.mode === 'week') {
    const end = addDays(from, 6);
    title.textContent = `${from.toLocaleDateString([], { day: 'numeric', month: 'short' })} – ${end.toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' })}`;
    const wrap = h('div', { class: 'week' });
    const days = hideWeekends ? 5 : 7;
    const skip = hideWeekends && weekStart === 0 ? 1 : 0; // Sunday-first week: start the 5 days on Monday
    wrap.style.setProperty('--week-days', days);
    for (let i = 0; i < days; i++) {
      const d = addDays(from, i + skip);
      const evs = byDay.get(key(d)) || [];
      wrap.append(h('div', { class: `week-col panel${sameDay(d, today) ? ' today' : ''}`, onclick: () => openEditor(null, d) },
        h('h3', {}, d.toLocaleDateString([], { weekday: 'short' }), ' ', h('span', { text: d.getDate() })),
        evs.length ? evs.slice(0, WEEK_MAX).map((ev) => { const c = chip(ev); c.append(h('span', { class: 'time', text: ev.short })); return c; }) : h('span', { class: 'more', text: 'Nothing scheduled' }),
        evs.length > WEEK_MAX ? h('button', { class: 'more-btn', text: `+${evs.length - WEEK_MAX} more`, onclick: (e) => { e.stopPropagation(); openDay(d, evs); } }) : null));
    }
    body.replaceChildren(wrap);
  } else {
    title.textContent = `Next 14 days`;
    const list = h('div', { class: 'agenda' });
    for (let i = 0; i < 14; i++) {
      const d = addDays(from, i);
      const evs = byDay.get(key(d)) || [];
      if (!evs.length) continue;
      list.append(h('section', {},
        h('h3', { text: sameDay(d, today) ? 'Today' : sameDay(d, addDays(today, 1)) ? 'Tomorrow' : d.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' }) }),
        evs.map((ev) => h('button', { class: `agenda-item ${kind(ev)}${ev.done ? ' done' : ''}`, onclick: () => openEditor(ev) },
          h('span', { class: 'time', text: timeLabel(ev) }),
          h('span', {}, h('span', { class: 't', text: ev.name }), ev.short ? h('span', { class: 'course', text: ev.short }) : null),
          tags(ev)))));
    }
    body.replaceChildren(list.childElementCount ? list : h('div', { class: 'empty' },
      h('strong', { text: 'Nothing in the next 14 days' }),
      h('span', { text: 'Press N to add an event, or connect Moodle in Settings.' })));
  }
}

$('#prev').addEventListener('click', () => move(-1));
$('#next').addEventListener('click', () => move(1));
$('#today').addEventListener('click', goToday);
function goToday() { state.cursor = startOfDay(new Date()); loadEvents(); }
function setMode(m) { state.mode = m; if (m === 'agenda') state.cursor = startOfDay(new Date()); loadEvents(); }
$$('.segmented button[data-mode]').forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode)));
$('#add-event').addEventListener('click', () => openEditor(null, state.cursor));

async function refreshSyncLine() {
  const line = $('#sync-line');
  try {
    const s = await invoke('moodle_status');
    if (!s.configured) line.textContent = 'Moodle not connected';
    else if (s.last_sync_error) line.textContent = `Last sync failed: ${s.last_sync_error}`;
    else if (s.last_sync_at) line.textContent = `Synced ${relative(s.last_sync_at)} · ${s.last_sync_count ?? 0} Moodle events`;
    else line.textContent = 'Not synced yet';
  } catch { line.textContent = ''; }
}

function refreshAll() { loadEvents(); if (state.view === 'today') loadToday(); if (isDocked()) loadNextClass(); if (state.view === 'schedule') loadSchedule(); }

/* ---------- up next ---------- */
function countdown(ts) {
  const s = ts - Date.now() / 1000;
  if (s < 0) return 'overdue';
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))} min`;
  if (s < 86400) return `${Math.round(s / 3600)} h`;
  return `${Math.round(s / 86400)} d`;
}
async function loadUpNext() {
  const now = Math.floor(Date.now() / 1000);
  const list = $('#upnext-list');
  let evs = [];
  try { evs = await listEvents({ from: now, to: now + 7 * 86400 }); } catch { /* panel stays empty */ }
  // Done ones sink to the bottom, faded.
  const due = evs.filter(isDeadline).sort((a, b) => a.done - b.done || a.start_time - b.start_time).slice(0, 12);
  const steps = new Map((await invoke('subtask_counts').catch(() => [])).map(([id, d, t]) => [id, [d, t]]));
  state.upnext = due; // pets read this for their mood
  if (!due.length) return list.replaceChildren(h('li', { class: 'empty small', text: 'No deadlines this week.' }));
  list.replaceChildren(...due.map((ev) => dueRow(ev, now, steps)));
}
// one deadline or test with its "done" box (Up next and the Today tab)
function dueRow(ev, now, steps) {
  return h('li', { class: `upnext-row${ev.done ? ' done' : ''}` },
  h('button', { class: 'done-box', 'aria-pressed': String(!!ev.done), 'aria-label': ev.done ? `Mark ${ev.name} not done` : `Mark ${ev.name} done`, title: ev.done ? 'Mark not done' : 'Mark done', text: ev.done ? '✓' : '',
    onclick: async () => { await invoke('set_done', { id: ev.id, done: !ev.done }).catch(() => {}); if (!ev.done) document.dispatchEvent(new Event('pixie:saved')); refreshAll(); } }),
  h('button', {
    class: `upnext-item${ev.start_time - now < 86400 ? ' soon' : ''}`, onclick: () => openEditor(ev),
  },
  h('span', { class: 't', text: ev.name }),
  h('span', { class: 'due', text: countdown(ev.start_time) }),
  steps.has(ev.id) ? h('span', { class: 'steps', title: 'Checklist steps done', text: `${steps.get(ev.id)[0]}/${steps.get(ev.id)[1]}` }) : null,
  h('span', { class: 'sub', text: `${ev.short ? ev.short + ' · ' : ''}${new Date(ev.start_time * 1000).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })}` })));
}

/* ---------- Today: what's now, what's next, what's due and the study plan (plan.rs) ---------- */
const plainName = (s) => s.replace(/\s+is due$/i, '');
async function loadToday() {
  const now = Math.floor(Date.now() / 1000), day0 = startOfDay(new Date()), day1 = Math.floor(addDays(day0, 1) / 1000);
  $('#td-title').textContent = day0.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' });
  let evs;
  const [plan, counts, timer] = await Promise.all([invoke('study_plan').catch(() => []), invoke('subtask_counts').catch(() => []), invoke('focus_get').catch(() => null)]);
  try { evs = await listEvents({ from: Math.floor(day0 / 1000), to: now + 7 * 86400 }); }
  catch (e) { $('#td-next').textContent = 'Could not load today'; $('#td-sub').textContent = errText(e); return; }
  const studying = timer && timer.phase !== 'idle';

  // the day in order: classes, tests and events, with the planned study hours between them
  const items = [
    ...evs.filter((e) => !isDeadline(e) && e.start_time < day1).map((ev) => ({ ev, start: ev.all_day ? 0 : ev.start_time, end: ev.end_time })),
    ...plan.filter((b) => b.start < day1).map((b) => ({ b, start: b.start, end: b.end })),
  ].sort((a, b) => a.start - b.start);
  const timed = items.filter((i) => i.ev && !i.ev.all_day);
  const cur = timed.find((i) => i.start <= now && i.end > now), next = timed.find((i) => i.start > now);
  const label = (i) => { const code = i.ev.short.split(' ')[0]; return code && !i.ev.name.includes(code) ? `${code} ${i.ev.name}` : i.ev.name; };
  $('#td-next').textContent = cur ? `${label(cur)} until ${fmtTime(cur.end)}` : next ? `${label(next)} at ${fmtTime(next.start)}` : timed.length ? 'Done with classes for today' : 'Nothing on your schedule today';
  $('#td-sub').textContent = cur ? (next ? `Then ${label(next)} at ${fmtTime(next.start)}.` : 'That is the last one today.') : next ? `Starts in ${countdown(next.start)}.` : plan.some((b) => b.start < day1) ? 'You still have study time planned below.' : '';
  $('#td-line').replaceChildren(...(items.length ? items.map((i) => i.b
    ? h('li', { class: 'td-item study' }, h('span', { class: 'time', text: fmtTime(i.start) }),
      h('span', { class: 'what' }, h('b', { text: `Study ${i.b.course}`.trim() }), h('span', { text: `for ${plainName(i.b.title)}` })),
      studying ? null : h('button', { class: 'btn', text: 'Start now', 'aria-label': `Start studying ${i.b.course} now`, onclick: () => startBlock(i.b) }))
    : h('li', { class: `td-item ${kind(i.ev)}${i.end <= now && !i.ev.all_day ? ' past' : ''}${i === cur ? ' now' : ''}` }, h('span', { class: 'time', text: i.ev.all_day ? 'All day' : fmtTime(i.start) }),
      h('button', { class: 'what', onclick: () => openEditor(i.ev) }, h('b', { text: i.ev.name }), h('span', { text: [i.ev.short !== i.ev.name && i.ev.short, i.ev.all_day ? '' : `until ${fmtTime(i.end)}`].filter(Boolean).join(' · ') }))))
    : [h('li', { class: 'empty small' }, h('span', { text: 'A free day. Add an event with N, or start a study session.' }))]));

  const due = evs.filter((e) => (isDeadline(e) || kind(e) === 'exam') && e.start_time > now).sort((a, b) => a.done - b.done || a.start_time - b.start_time).slice(0, 6);
  const steps = new Map(counts.map(([id, d, t]) => [id, [d, t]]));
  $('#td-due').replaceChildren(...(due.length ? due.map((ev) => dueRow(ev, now, steps)) : [h('li', { class: 'help', text: 'Nothing due in the next 7 days.' })]));

  const later = plan.filter((b) => b.start >= day1).slice(0, 6);
  $('#td-plan').replaceChildren(...(later.length ? later.map((b) => h('li', {},
    h('span', { class: 'time', text: new Date(b.start * 1000).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' }) }),
    h('span', {}, b.course && !b.title.toUpperCase().includes(b.course) ? h('b', { text: `${b.course} ` }) : null, plainName(b.title)))) : [h('li', { class: 'help', text: $('#plan-on').checked ? 'Nothing else to plan for the next days.' : 'Turned off in Settings → Calendar.' })]));
}
// starts the study timer for a planned hour
async function startBlock(b) {
  $('#focus-course').value = b.course;
  await invoke('set_setting', { key: 'focus_course', value: b.course }).catch(() => {});
  await focusDo('start');
  showView('focus');
}
let tdWxAt = 0;
async function loadTodayWeather() {
  if (state.view !== 'today' || Date.now() - tdWxAt < 30 * 60e3) return;
  tdWxAt = Date.now();
  const r = await invoke('weather_get').catch(() => null), b = $('#td-wx');
  if (!r) { tdWxAt = 0; b.hidden = true; return; } // no city yet, or offline
  const c = r.forecast.current, [icon, desc] = wx(c.weather_code, !c.is_day);
  b.replaceChildren(svg(icon), `${Math.round(c.temperature_2m)}° ${r.warnings[0]?.text || desc}`);
  b.hidden = false;
}
$('#td-wx').addEventListener('click', () => showView('weather'));
invoke('get_setting', { key: 'plan_on' }).then((v) => { $('#plan-on').checked = v !== '0'; }).catch(() => {});
$('#plan-on').addEventListener('change', (e) => invoke('set_setting', { key: 'plan_on', value: e.target.checked ? '1' : '0' }).catch(() => {}));
setInterval(() => { if (state.view === 'today' && !document.hidden) { loadToday(); loadTodayWeather(); } }, 60000);

/* ---------- schedule (weekly timetable) ---------- */
state.week = weekStartOf(new Date());
function moveWeek(dir) { state.week = addDays(state.week, 7 * dir); loadSchedule(); }
$('#sched-prev').addEventListener('click', () => moveWeek(-1));
$('#sched-next').addEventListener('click', () => moveWeek(1));
$('#sched-today').addEventListener('click', () => { state.week = weekStartOf(new Date()); loadSchedule(); });
$('#add-class').addEventListener('click', () => openEditor(null, addDays(state.week, (new Date().getDay() - weekStart + 7) % 7), { repeat: 14, end: '10:30' }));

async function loadSchedule() {
  const from = state.week, to = addDays(from, 7);
  let evs = [];
  try { evs = await listEvents({ from: Math.floor(from / 1000), to: Math.floor(to / 1000) }); }
  catch (e) { return $('#sched-body').replaceChildren(h('div', { class: 'empty' }, h('strong', { text: 'Could not load the schedule' }), errText(e))); }
  renderSchedule(evs);
}

function renderSchedule(evs, from = state.week, body = $('#sched-body'), titled = true) {
  const today = startOfDay(new Date());
  const end = addDays(from, 6);
  if (titled) $('#sched-title').textContent = `Week of ${from.toLocaleDateString([], { day: 'numeric', month: 'short' })} – ${end.toLocaleDateString([], { day: 'numeric', month: 'short' })}`;
  const timed = evs.filter((e) => !e.all_day);
  const hourOf = (ts) => { const d = new Date(ts * 1000); return d.getHours() + d.getMinutes() / 60; };
  let h0 = 8, h1 = 18;
  // Only classes set the visible hours; deadlines (often 23:59) live in the "Due" strip instead.
  for (const e of timed.filter((x) => !isDeadline(x))) { h0 = Math.min(h0, Math.floor(hourOf(e.start_time))); h1 = Math.max(h1, Math.ceil(hourOf(e.end_time)) || 24); }
  h1 = Math.min(24, Math.max(h1, h0 + 6));
  const HOUR = 60;
  const height = (h1 - h0) * HOUR;
  const grid = h('div', { class: 'tt panel' });
  grid.style.setProperty('--days', 7);
  grid.style.setProperty('--hour', `${HOUR}px`);
  grid.append(h('div', { class: 'tt-head' }));
  for (let i = 0; i < 7; i++) {
    const d = addDays(from, i);
    grid.append(h('div', { class: `tt-head${sameDay(d, today) ? ' today' : ''}` }, d.toLocaleDateString([], { weekday: 'short' }), h('span', { text: d.getDate() })));
  }
  grid.append(h('div', { class: 'tt-due-label', text: 'Due' }));
  for (let i = 0; i < 7; i++) {
    const d = addDays(from, i);
    const dues = evs.filter((e) => (isDeadline(e) || e.all_day) && sameDay(new Date(e.start_time * 1000), d));
    grid.append(h('div', { class: 'tt-due-cell' }, dues.map((ev) => h('button', {
      class: `tt-due-chip ${kind(ev)}${ev.done ? ' done' : ''}`, title: ev.name, onclick: () => openEditor(ev),
    }, h('span', { class: 'time', text: ev.all_day ? 'All day' : fmtTime(ev.start_time) }), h('span', { class: 't', text: ev.name })))));
  }
  const hours = h('div', { class: 'tt-hours' });
  hours.style.height = `${height}px`;
  for (let hr = h0 + 1; hr < h1; hr++) {
    const l = h('span', { class: 'tt-hour', text: new Date(2000, 0, 1, hr).toLocaleTimeString([], { hour: 'numeric' }) });
    l.style.top = `${(hr - h0) * HOUR}px`;
    hours.append(l);
  }
  grid.append(hours);
  const top = (ts) => (hourOf(ts) - h0) * HOUR;
  let classes = 0;
  for (let i = 0; i < 7; i++) {
    const d = addDays(from, i);
    const col = h('div', { class: `tt-col${sameDay(d, today) ? ' today' : ''}` });
    col.dataset.day = isoDate(d);
    col.addEventListener('click', (e) => {
      if (e.target !== col) return;
      const hr = Math.min(22, h0 + Math.floor(e.offsetY / HOUR));
      const at = new Date(d); at.setHours(hr);
      openEditor(null, at, { repeat: 14, end: `${pad(hr + 1)}:30` });
      $('#ev-start').value = `${pad(hr)}:00`;
    });
    col.style.height = `${height}px`;
    for (const ev of timed.filter((e) => sameDay(new Date(e.start_time * 1000), d))) {
      if (!isDeadline(ev)) {
        classes++;
        const endTop = sameDay(new Date(ev.end_time * 1000), d) ? top(ev.end_time) : height;
        const b = h('button', { class: `tt-block ${kind(ev)}`, onclick: () => { if (!dragJustEnded) openEditor(ev); } },
          h('span', { class: 't', text: ev.name }),
          h('span', { class: 'time', text: `${fmtTime(ev.start_time)}–${fmtTime(ev.end_time)}` }),
          ev.short && !ev.name.toLowerCase().startsWith(ev.short.split(' ')[0].toLowerCase()) ? h('span', { class: 'course', text: ev.short }) : null);
        b.style.top = `${top(ev.start_time)}px`;
        b.addEventListener('pointerdown', (e) => gridDrag(e, b, ev, { h0, HOUR }));
        b.style.height = `${Math.max(28, endTop - top(ev.start_time) - 2)}px`;
        col.append(b);
      }
    }
    if (sameDay(d, today)) {
      const n = Date.now() / 1000;
      if (hourOf(n) >= h0 && hourOf(n) <= h1) { const line = h('div', { class: 'tt-now', 'aria-hidden': 'true' }); line.style.top = `${top(n)}px`; col.append(line); }
    }
    grid.append(col);
  }
  body.replaceChildren(grid);
  if (!classes && titled) body.prepend(h('p', { class: 'help', text: 'No classes this week. Click an empty slot or "+ Add class" and pick "14 weeks" to add a class for the whole semester.' }));
}

/* ---------- event dialog ---------- */
const dlg = $('#event-dialog');
let editing = null;

function openEditor(ev, date, preset = {}) {
  editing = ev;
  $('#ev-heading').textContent = ev ? 'Edit event' : 'New event';
  $('#ev-error').textContent = '';
  $('#ev-confirm').hidden = true;
  $('#ev-delete').hidden = !ev;
  $('#ev-dup').hidden = !ev;
  $('#ev-done-wrap').hidden = !(ev && isDeadline(ev));
  $('#ev-done').checked = !!ev?.done;
  const meta = $('#ev-meta');
  meta.replaceChildren();
  if (ev) meta.append(tags(ev));
  const start = ev ? new Date(ev.start_time * 1000) : date || new Date();
  const end = ev ? new Date(ev.end_time * 1000) : null;
  $('#ev-title').value = ev?.title || '';
  $('#ev-course').value = ev?.course || '';
  $('#ev-desc').value = ev?.description || '';
  $('#ev-date').value = isoDate(start);
  $('#ev-allday').checked = !!ev?.all_day;
  $('#ev-start').value = ev && !ev.all_day ? hhmm(start) : ev ? '' : '09:00';
  $('#ev-end').value = ev && !ev.all_day && ev.end_time !== ev.start_time ? hhmm(end) : preset.end || '';
  $('#ev-repeat').value = String(preset.repeat || 1);
  $('#ev-repeat-wrap').hidden = !!ev;
  $('#ev-quick-wrap').hidden = !!ev;
  $('#ev-quick').value = '';
  $('#ev-check-wrap').hidden = !ev;
  if (ev) loadChecklist(ev.id);
  syncAllDay();
  dlg.showModal();
  (ev ? $('#ev-title') : $('#ev-quick')).focus();
}

function syncAllDay() {
  const on = $('#ev-allday').checked;
  $('#ev-start').disabled = on;
  $('#ev-end').disabled = on;
}
$('#ev-allday').addEventListener('change', syncAllDay);
$('#ev-cancel').addEventListener('click', () => dlg.close());

$('#event-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const [y, m, d] = $('#ev-date').value.split('-').map(Number);
  if (!y) return ($('#ev-error').textContent = 'Pick a date.');
  const allDay = $('#ev-allday').checked;
  const at = (t) => { const [hh, mm] = t.split(':').map(Number); return new Date(y, m - 1, d, hh, mm).getTime() / 1000; };
  let start, end;
  if (allDay) {
    start = new Date(y, m - 1, d).getTime() / 1000;
    end = start + 86399;
  } else {
    start = at($('#ev-start').value || '23:59');
    end = $('#ev-end').value ? at($('#ev-end').value) : start;
  }
  if (end < start) return ($('#ev-error').textContent = 'End time is before the start time.');
  const input = {
    title: $('#ev-title').value.trim(),
    course: $('#ev-course').value.trim(),
    description: $('#ev-desc').value,
    start_time: start, end_time: end, all_day: allDay,
  };
  try {
    if (editing) {
      await invoke('update_event', { id: editing.id, input });
      if (!!editing.done !== $('#ev-done').checked) await invoke('set_done', { id: editing.id, done: $('#ev-done').checked });
    }
    else {
      // Weekly repeats are stored as separate events so each one can be edited or deleted alone.
      const weeks = Number($('#ev-repeat').value) || 1;
      for (let i = 0; i < weeks; i++) {
        const shift = (t) => { const x = new Date(t * 1000); x.setDate(x.getDate() + 7 * i); return Math.floor(x / 1000); };
        await invoke('create_event', { input: { ...input, start_time: shift(start), end_time: shift(end) } });
      }
    }
    dlg.close();
    refreshAll();
    document.dispatchEvent(new Event('pixie:saved'));
  } catch (err) { $('#ev-error').textContent = errText(err); }
});

// A repeating class = your own events with the same title, course, weekday and times.
let series = [];
async function findSeries(ev) {
  if (ev.source !== 'manual' || ev.all_day) return [ev];
  const s = new Date(ev.start_time * 1000), e = new Date(ev.end_time * 1000);
  const year = 400 * 86400;
  const all = await listEvents({ from: ev.start_time - year, to: ev.start_time + year });
  return all.filter((x) => {
    const xs = new Date(x.start_time * 1000), xe = new Date(x.end_time * 1000);
    return x.source === 'manual' && x.title === ev.title && x.course === ev.course && xs.getDay() === s.getDay()
      && hhmm(xs) === hhmm(s) && hhmm(xe) === hhmm(e);
  });
}

$('#ev-delete').addEventListener('click', async () => {
  series = await findSeries(editing).catch(() => [editing]);
  const many = series.length > 1;
  $('#ev-confirm-text').textContent = editing?.source === 'moodle'
    ? 'Delete this Moodle event? It will not come back on the next sync, even if it is still in Moodle.'
    : many ? `This class repeats ${series.length} times. Delete just this one, or every week?` : 'Delete this event?';
  $('#ev-confirm-yes').textContent = many ? 'Only this one' : 'Delete';
  $('#ev-confirm-all').hidden = !many;
  $('#ev-confirm-all').textContent = `All ${series.length} weeks`;
  $('#ev-confirm').hidden = false;
  $('#ev-confirm-no').focus();
});
$('#ev-confirm-all').addEventListener('click', async () => {
  try { for (const ev of series) await invoke('delete_event', { id: ev.id }); dlg.close(); refreshAll(); }
  catch (err) { $('#ev-error').textContent = errText(err); }
});
$('#ev-confirm-no').addEventListener('click', () => { $('#ev-confirm').hidden = true; });
$('#ev-confirm-yes').addEventListener('click', async () => {
  try { await invoke('delete_event', { id: editing.id }); dlg.close(); refreshAll(); }
  catch (err) { $('#ev-error').textContent = errText(err); }
});

/* ---------- keyboard ---------- */
document.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.altKey || e.metaKey) return;
  if (document.querySelector('dialog[open]')) return; // Esc closes dialogs natively
  if (e.target.closest('input, textarea, select, [contenteditable]')) return;
  const k = e.key;
  if (k === 'n' || k === 'N') { e.preventDefault(); showView('calendar'); openEditor(null, state.cursor); }
  else if (k === 't' || k === 'T') { showView('calendar'); goToday(); }
  else if (k.length === 1 && 'mwaMWA'.includes(k)) { showView('calendar'); setMode({ m: 'month', w: 'week', a: 'agenda' }[k.toLowerCase()]); }
  else if (k === 'g' || k === 'G') { showView('calendar'); gotoDate(); }
  else if (k === '/') { e.preventDefault(); showView('calendar'); $('#search').focus(); }
  else if (/^[1-9]$/.test(k)) { // 1-9: the tabs in sidebar order (hidden tabs skipped)
    const tabs = [...document.querySelectorAll('.rail-btn')].filter((b) => b.offsetParent !== null);
    tabs[+k - 1]?.click();
  }
  else if (k === 'ArrowLeft') { if (state.view === 'schedule') moveWeek(-1); else if (state.view === 'calendar') move(-1); }
  else if (k === 'ArrowRight') { if (state.view === 'schedule') moveWeek(1); else if (state.view === 'calendar') move(1); }
});

/* ---------- inbox ---------- */
const OWA = 'https://outlook.office.com/mail/';
const openExt = (url) => invoke('open_external', { url }).catch(() => {});
const openOutlook = () => invoke('web_open', { id: 0 }).catch(() => openExt(OWA));
$('#open-outlook-big').addEventListener('click', openOutlook);
$('#refresh-mail').addEventListener('click', () => loadMail());

// Without Graph approval the Inbox is a launcher for the Outlook window; with it, the preview list.
function showOutlookCard(on) {
  $('#outlook-card').hidden = !on || embedOutlook;
  $('#outlook-host').hidden = !on || !embedOutlook;
  $('#inbox-panel').hidden = on;
  $('#refresh-mail').hidden = on;
  if (state.view === 'inbox') setDocked(on && embedOutlook);
}

function mailState(title, text, ...actions) {
  $('#mail-list').replaceChildren();
  $('#mail-preview').replaceChildren(h('div', { class: 'empty' }, h('strong', { text: title }), h('span', { text }), actions.length ? h('div', { class: 'row wrap' }, actions) : null));
}

async function loadMail(auto = false) {
  if (!(await invoke('ms_signed_in').catch(() => false))) {
    showOutlookCard(true);
    if (embedOutlook) dockOutlook();
    else if (auto === true) openOutlook(); // clicking the Inbox tab goes straight to Outlook
    return;
  }
  showOutlookCard(false);
  const btn = $('#refresh-mail');
  btn.disabled = true;
  $('#mail-list').replaceChildren(...Array.from({ length: 6 }, () => h('li', { class: 'skeleton', 'aria-hidden': 'true' })));
  $('#mail-preview').replaceChildren(h('p', { class: 'help', text: 'Loading your inbox…' }));
  try {
    state.mail = await invoke('get_recent_emails', { limit: 20 });
    state.mailSel = 0;
    renderMail();
  } catch (e) {
    state.mail = null;
    const msg = errText(e);
    const toSettings = h('button', { class: 'btn primary', text: 'Go to Settings', onclick: () => showView('settings') });
    const owa = h('button', { class: 'btn', text: 'Open Outlook on the web', onclick: () => openExt(OWA) });
    if (msg.startsWith('signed_out') || msg.startsWith('Enter a Client ID'))
      mailState('Not signed in', 'Sign in with your university Microsoft account in Settings to see your latest emails here.', toSettings);
    else if (msg.startsWith('consent_blocked'))
      mailState('Your university blocks this app', 'Your IT admins need to approve the app before it can read mail. Until then, use Outlook on the web.', owa);
    else
      mailState('Could not load email', msg, h('button', { class: 'btn primary', text: 'Try again', onclick: loadMail }), owa);
  } finally { btn.disabled = false; }
}

function renderMail() {
  const list = $('#mail-list');
  if (!state.mail.length) return mailState('Inbox is empty', 'Nothing new. Enjoy it.');
  list.replaceChildren(...state.mail.map((m, i) => h('li', {},
    h('button', {
      class: `mail-item${m.is_read ? '' : ' unread'}`,
      'aria-selected': String(i === state.mailSel),
      onclick: () => { state.mailSel = i; renderMail(); },
    },
    h('span', { class: 'dot', 'aria-label': m.is_read ? null : 'Unread' }),
    h('span', { class: 'from', text: m.from_name || m.from_address }),
    h('span', { class: 'when', text: relative(m.received) }),
    h('span', { class: 'subj', text: m.subject || '(no subject)' })))));
  const m = state.mail[state.mailSel];
  $('#mail-preview').replaceChildren(
    h('h2', { text: m.subject || '(no subject)' }),
    h('p', { class: 'meta', text: `${m.from_name} <${m.from_address}> · ${new Date(m.received * 1000).toLocaleString()}` }),
    h('p', { class: 'body', text: m.preview || '(no preview)' }),
    h('div', {}, h('button', { class: 'btn', text: 'Open in Outlook', onclick: () => openExt(m.link) })));
}

/* ---------- settings ---------- */
const setting = (k) => invoke('get_setting', { key: k });
const saveSetting = (k, v) => invoke('set_setting', { key: k, value: String(v) });

async function loadSettings() {
  const root = document.documentElement;
  $$('.theme-card').forEach((c) => c.setAttribute('aria-checked', String(c.dataset.setTheme === root.dataset.theme)));
  $('#reduce-transparency').checked = root.dataset.reduce === '1';
  $('#close-to-tray').checked = (await setting('close_to_tray')) !== '0';
  $('#autostart').checked = await invoke('get_autostart').catch(() => false);
  $('#ms-client').value = (await setting('ms_client_id')) || '';
  $('#ms-tenant').value = (await setting('ms_tenant_id')) || '';
  await refreshAccount();
  await refreshMoodle();
}

async function refreshMoodle() {
  const s = await invoke('moodle_status');
  const rows = [
    ['URL', s.configured ? s.masked : 'Not set'],
    ['Last sync', s.last_sync_at ? new Date(s.last_sync_at * 1000).toLocaleString() : 'Never'],
    ['Events', s.last_sync_count ?? '—'],
  ];
  const dl = $('#moodle-stats');
  dl.replaceChildren(...rows.flatMap(([k, v]) => [h('dt', { text: k }), h('dd', { text: v })]));
  if (s.last_sync_error) dl.append(h('dt', { text: 'Last error' }), h('dd', { class: 'error', text: s.last_sync_error }));
  $('#moodle-url').placeholder = s.configured ? `Saved (${s.masked}). Paste a new URL to replace it` : 'Paste the export URL';
  $('#moodle-save').textContent = s.configured ? 'Sync now' : 'Test & sync now';
  refreshSyncLine();
}

$('#moodle-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const url = $('#moodle-url').value.trim();
  const msg = $('#moodle-msg');
  const btn = $('#moodle-save');
  btn.disabled = true;
  msg.className = 'msg';
  msg.textContent = 'Syncing…';
  try {
    const n = url ? await invoke('set_moodle_url', { url }) : await invoke('sync_now');
    $('#moodle-url').value = '';
    msg.textContent = `Synced ${n} events.`;
    loadEvents();
  } catch (err) {
    msg.className = 'msg error';
    const t = errText(err);
    msg.textContent = t === 'not_configured' ? 'Paste your Moodle export URL first.' : t;
  } finally { btn.disabled = false; refreshMoodle(); }
});

async function refreshAccount() {
  const signedIn = await invoke('ms_signed_in');
  const acct = (await setting('ms_account')) || '';
  $('#ms-account').textContent = signedIn ? `Signed in as ${acct || 'your Microsoft account'}` : 'Not signed in';
  $('#ms-signout').hidden = !signedIn;
}

$('#ms-client').addEventListener('change', (e) => saveSetting('ms_client_id', e.target.value.trim()));
$('#ms-tenant').addEventListener('change', (e) => saveSetting('ms_tenant_id', e.target.value.trim()));

function msError(e) {
  const t = errText(e);
  const msg = $('#ms-msg');
  msg.className = 'msg error';
  msg.replaceChildren(t.startsWith('consent_blocked')
    ? 'Your university has blocked consent for this app. Ask IT to approve it, or use Outlook on the web. '
    : t.replace(/^signed_out:\s*/, ''));
  if (t.startsWith('consent_blocked')) msg.append(h('button', { class: 'btn', text: 'Open Outlook on the web', onclick: () => openExt(OWA) }));
}

async function afterSignIn() {
  $('#ms-msg').className = 'msg';
  $('#ms-msg').textContent = 'Signed in.';
  state.mail = null;
  await refreshAccount();
}

$('#ms-signin').addEventListener('click', async () => {
  await saveSetting('ms_client_id', $('#ms-client').value.trim());
  await saveSetting('ms_tenant_id', $('#ms-tenant').value.trim());
  $('#ms-msg').className = 'msg';
  $('#ms-msg').textContent = 'Finish signing in in your browser…';
  try { await invoke('ms_sign_in'); await afterSignIn(); } catch (e) { msError(e); }
});

let devicePoll = 0;
$('#ms-device').addEventListener('click', async () => {
  await saveSetting('ms_client_id', $('#ms-client').value.trim());
  await saveSetting('ms_tenant_id', $('#ms-tenant').value.trim());
  try {
    const dc = await invoke('ms_device_start');
    const run = ++devicePoll;
    $('#dc-code').textContent = dc.user_code;
    $('#dc-open').onclick = () => openExt(dc.verification_uri);
    $('#device-dialog').showModal();
    try {
      await invoke('ms_device_poll', { deviceCode: dc.device_code, interval: dc.interval || 5 });
      if (run === devicePoll) { $('#device-dialog').close(); await afterSignIn(); }
    } catch (e) { if (run === devicePoll) { $('#device-dialog').close(); msError(e); } }
  } catch (e) { msError(e); }
});
$('#dc-close').addEventListener('click', () => { devicePoll++; $('#device-dialog').close(); });

$('#ms-signout').addEventListener('click', async () => {
  await invoke('ms_sign_out');
  state.mail = null;
  $('#ms-msg').textContent = 'Signed out.';
  refreshAccount();
});

function applyTheme(theme, reduce) {
  const root = document.documentElement;
  root.dataset.theme = theme;
  root.dataset.reduce = reduce ? '1' : '0';
  $$('.theme-card').forEach((c) => c.setAttribute('aria-checked', String(c.dataset.setTheme === theme)));
  invoke('set_window_effect', { theme, reduce }).catch(() => {});
}
$$('.theme-card').forEach((c) => c.addEventListener('click', () => {
  applyTheme(c.dataset.setTheme, $('#reduce-transparency').checked);
  saveSetting('theme', c.dataset.setTheme);
}));
/* Event colours: '' = follow the theme, otherwise a hex colour. */
const COLOR_KEYS = { class_color: '--c-class', due_color: '--c-due', exam_color: '--c-exam' };
function applyColor(key, value) {
  const prop = COLOR_KEYS[key];
  if (value) document.documentElement.style.setProperty(prop, value);
  else document.documentElement.style.removeProperty(prop);
  const picker = $(`#${key.replace('_', '-')}`);
  const mode = $(`#${key.replace('_', '-')}-mode`);
  if (value) picker.value = value;
  mode.value = value ? 'custom' : 'theme';
  picker.hidden = !value;
}
for (const key of Object.keys(COLOR_KEYS)) {
  const id = key.replace('_', '-');
  setting(key).then((v) => applyColor(key, v || ''));
  $(`#${id}-mode`).addEventListener('change', (e) => {
    const v = e.target.value === 'custom' ? $(`#${id}`).value : '';
    applyColor(key, v); saveSetting(key, v); refreshAll();
  });
  $(`#${id}`).addEventListener('input', (e) => { applyColor(key, e.target.value); saveSetting(key, e.target.value); });
}

$('#reduce-transparency').addEventListener('change', (e) => {
  applyTheme(document.documentElement.dataset.theme, e.target.checked);
  saveSetting('reduce_transparency', e.target.checked ? '1' : '0');
});
$('#autostart').addEventListener('change', (e) => invoke('set_autostart', { enabled: e.target.checked }).catch(() => { e.target.checked = !e.target.checked; }));
$('#close-to-tray').addEventListener('change', (e) => saveSetting('close_to_tray', e.target.checked ? '1' : '0'));

/* ---------- week "+N more" popup ---------- */
const WEEK_MAX = 5;
let dayDate = null;
function openDay(d, evs, heading) {
  dayDate = d;
  $('#day-heading').textContent = heading || d.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' });
  $('#day-list').replaceChildren(...evs.map((ev) => {
    const c = chip(ev);
    c.addEventListener('click', () => $('#day-dialog').close());
    if (ev.short) c.append(h('span', { class: 'time', text: ev.short }));
    if (heading) c.prepend(h('span', { class: 'time', text: new Date(ev.start_time * 1000).toLocaleDateString([], { day: 'numeric', month: 'short' }) }));
    return c;
  }));
  $('#day-dialog').showModal();
}
$('#day-close').addEventListener('click', () => $('#day-dialog').close());
$('#day-add').addEventListener('click', () => { $('#day-dialog').close(); openEditor(null, dayDate); });

/* ---------- glass tint, borderless, test notification ---------- */
function applyTint(v) {
  v = Number(v) || 0;
  // negative = milky/lighter, positive = darker
  const bg = v < 0 ? `rgba(255,255,255,${(-v / 100).toFixed(2)})` : `rgba(8,10,18,${(v / 100).toFixed(2)})`;
  document.documentElement.style.setProperty('--glass-bg', bg);
  $('#glass-tint').value = v;
}
setting('glass_tint').then((v) => applyTint(v ?? 0));
$('#glass-tint').addEventListener('input', (e) => applyTint(e.target.value));
$('#glass-tint').addEventListener('change', (e) => saveSetting('glass_tint', e.target.value));

$('#borderless').checked = document.documentElement.dataset.borderless === '1';
$('#borderless').addEventListener('change', async (e) => {
  const on = e.target.checked;
  try {
    await invoke('set_borderless', { on });
    document.documentElement.dataset.borderless = on ? '1' : '0';
  } catch { e.target.checked = !on; }
});
$$('.win-btn').forEach((b) => b.addEventListener('click', () => invoke('window_action', { action: b.dataset.win })));
$('#titlebar').addEventListener('mousedown', (e) => {
  if (e.button !== 0 || e.target.closest('.win-btn')) return;
  invoke('window_action', { action: e.detail === 2 ? 'maximize' : 'drag' });
});

$('#test-notify').addEventListener('click', async () => {
  const msg = $('#notify-msg');
  try { await invoke('test_notification'); msg.className = 'msg'; msg.textContent = 'Sent. If nothing appeared, check Windows Settings → System → Notifications.'; }
  catch (e) { msg.className = 'msg error'; msg.textContent = errText(e); }
});

/* ---------- boot ---------- */
// Safety net: if the pre-paint theme was lost, restore the saved one.
if (!document.documentElement.dataset.theme) document.documentElement.dataset.theme = 'pumpkin';
setting('theme').then((t) => { if (t && t !== document.documentElement.dataset.theme) document.documentElement.dataset.theme = t; });
listen('schedule-updated', () => { refreshAll(); refreshSyncLine(); });
loadEvents();
refreshSyncLine();
setInterval(refreshSyncLine, 60000);

/* ---------- go to date, search, duplicate, hide weekends ---------- */
function gotoDate() { const i = $('#goto-date'); i.value = isoDate(state.cursor); try { i.showPicker(); } catch { i.focus(); } }
$('#cal-title').addEventListener('click', gotoDate);
$('#goto-date').addEventListener('change', (e) => {
  const [y, m, d] = e.target.value.split('-').map(Number);
  if (y) { state.cursor = new Date(y, m - 1, d); loadEvents(); }
});

$('#search').addEventListener('keydown', async (e) => {
  if (e.key === 'Escape') { e.target.value = ''; e.target.blur(); return; }
  if (e.key !== 'Enter') return;
  const raw = e.target.value.trim(), q = raw.toLowerCase();
  if (!q) return;
  const now = Date.now() / 1000;
  const all = await listEvents({ from: 0, to: Math.floor(now + 5 * 365 * 86400) }).catch(() => []); // everything you have
  const hits = all.filter((ev) => `${ev.name} ${ev.title} ${ev.course} ${ev.description || ''}`.toLowerCase().includes(q))
    .sort((a, b) => Math.abs(a.start_time - now) - Math.abs(b.start_time - now)).slice(0, 50)
    .sort((a, b) => a.start_time - b.start_time);
  openDay(new Date(), hits, hits.length ? `${hits.length} result${hits.length > 1 ? 's' : ''} for "${raw}"` : `Nothing found for "${raw}"`);
});

$('#ev-dup').addEventListener('click', () => {
  const src = editing;
  openEditor(null, new Date(src.start_time * 1000));
  $('#ev-heading').textContent = 'Duplicate event';
  $('#ev-title').value = src.title; $('#ev-course').value = src.course || ''; $('#ev-desc').value = src.description || '';
  $('#ev-allday').checked = !!src.all_day;
  if (!src.all_day) {
    $('#ev-start').value = hhmm(new Date(src.start_time * 1000));
    $('#ev-end').value = src.end_time !== src.start_time ? hhmm(new Date(src.end_time * 1000)) : '';
  }
  syncAllDay();
});

invoke('get_setting', { key: 'hide_weekends' }).then((v) => { hideWeekends = v === '1'; $('#hide-weekends').checked = hideWeekends; if (hideWeekends && state.mode === 'week') renderCalendar(); }).catch(() => {});
$('#hide-weekends').addEventListener('change', (e) => {
  hideWeekends = e.target.checked;
  invoke('set_setting', { key: 'hide_weekends', value: hideWeekends ? '1' : '0' }).catch(() => {});
  if (state.mode === 'week') renderCalendar();
});

/* ---------- Outlook / WhatsApp windows: docked into their tab, hidden when you leave ---------- */
// id 0 = Outlook (Inbox tab), 1 = WhatsApp
const WEB = [{ view: 'inbox', host: '#outlook-host', embed: false }, { view: 'whatsapp', host: '#wa-host', embed: false },
  { view: 'anghami', host: '#ag-host', embed: true }, { view: 'courses', host: '#co-host', embed: true }];
let webLeave = 'hide';
function dockWeb(id) {
  const w = WEB[id], host = $(w.host);
  if (!w.embed || w.out || host.hidden || state.view !== w.view) return;
  // Inside the 2px pixel frame; the window's corners are cut in the same 4px steps (.outlook-host in styles.css).
  const r = host.getBoundingClientRect(), s = devicePixelRatio;
  const x = Math.round((r.left + 2) * s), y = Math.round((r.top + 2) * s);
  invoke('web_dock', { id, x, y, w: Math.round((r.right - 2) * s) - x, h: Math.round((r.bottom - 2) * s) - y, step: Math.round(4 * s) })
    .catch((err) => host.replaceChildren(h('p', { class: 'help', text: `Couldn't show it here: ${errText(err)}` })));
}
const dockOutlook = () => dockWeb(0);
const webName = (id) => ['Outlook', 'WhatsApp', musicName(), 'Moodle'][id];
function dockBack(id) {
  WEB[id].out = false;
  $(WEB[id].host).replaceChildren(h('p', { class: 'help', text: `Opening ${webName(id)}…` }));
  dockWeb(id);
}
// "Open in its own window": the frame stays, with a way to bring the app back.
async function popOut(id) {
  const w = WEB[id], host = $(w.host);
  w.out = w.embed;
  if (w.embed) host.replaceChildren(h('div', { class: 'ds-out' }, h('p', { class: 'help', text: `${webName(id)} is open in its own window.` }), h('button', { class: 'btn', text: 'Show it here', onclick: () => dockBack(id) })));
  try { await invoke('web_open', { id }); }
  catch (e) { w.out = false; (host.hidden ? $('#co-help') : host).replaceChildren(h('span', { class: 'help', text: errText(e) })); }
}
for (const [btn, id] of [['#open-owa', 0], ['#open-wa', 1], ['#ag-open', 2], ['#co-open', 3]]) $(btn).addEventListener('click', () => popOut(id));
function hideWebExcept(view) {
  // Anghami is never closed on leaving: that would stop the music.
  WEB.forEach((w, id) => { if (w.view !== view) invoke('web_hide', { id, mode: id === 2 && webLeave === 'close' ? 'hide' : webLeave }).catch(() => {}); });
  WEB.forEach((w, id) => { if (w.view !== view && w.out) dockBack(id); }); // docks again next time the tab opens
  setDocked(WEB.some((w) => w.view === view && w.embed));
}
function setDocked(on) {
  document.documentElement.dataset.docked = on ? '1' : '0';
  invoke('mini_view', { view: state.view, docked: on }).catch(() => {}); // the strip stands in for the mini player
  if (on) loadNextClass();
}
WEB.forEach((w, id) => new ResizeObserver(() => dockWeb(id)).observe($(w.host)));

/* ---------- the strip under docked apps: next class (the song part is in pollMusic) ---------- */
async function loadNextClass() {
  const now = Math.floor(Date.now() / 1000);
  const evs = await listEvents({ from: now, to: now + 7 * 86400 }).catch(() => []);
  const ev = evs.filter((e) => kind(e) === 'class' && e.start_time > now).sort((a, b) => a.start_time - b.start_time)[0];
  const code = (ev?.short || '').split(' ')[0];
  $('#ds-next').textContent = ev ? `${code && !ev.name.includes(code) ? code + ' ' : ''}${ev.name} at ${fmtTime(ev.start_time)}` : 'No classes this week';
  if (!ev) return ($('#ds-when').textContent = '');
  const at = new Date(ev.start_time * 1000), days = Math.round((startOfDay(at) - startOfDay(new Date())) / 86400000);
  $('#ds-when').textContent = `${ev.course ? 'Next class' : 'Next up'}, ${['today', 'tomorrow'][days] || at.toLocaleDateString([], { weekday: 'long' })}`;
}
const isDocked = () => document.documentElement.dataset.docked === '1';
setInterval(() => { if (isDocked()) loadNextClass(); }, 60000);

function loadWhatsApp() {
  $('#wa-card').hidden = WEB[1].embed;
  $('#wa-host').hidden = !WEB[1].embed;
  if (WEB[1].embed) dockWeb(1); else openWa();
}
const openWa = () => invoke('web_open', { id: 1 }).catch(() => {});
$('#open-wa-big').addEventListener('click', openWa);

for (const [box, key, apply] of [
  ['#outlook-embed', 'outlook_embed', (on) => { WEB[0].embed = embedOutlook = on; if (state.view === 'inbox') hideWebExcept('inbox'); }],
  ['#wa-embed', 'whatsapp_embed', (on) => { WEB[1].embed = on; if (state.view === 'whatsapp') hideWebExcept('whatsapp'); }],
  ['#ag-embed', 'anghami_embed', (on) => { WEB[2].embed = on; if (state.view === 'anghami') { hideWebExcept('anghami'); loadAnghami(); } }, true],
  ['#co-embed', 'moodle_embed', (on) => { WEB[3].embed = on; if (state.view === 'courses') { hideWebExcept('courses'); loadCourses(); } }, true],
]) {
  invoke('get_setting', { key }).then((v) => { const on = v == null ? ['anghami_embed', 'moodle_embed'].includes(key) : v === '1'; apply(on); $(box).checked = on; }).catch(() => {});
  $(box).addEventListener('change', (e) => {
    apply(e.target.checked);
    invoke('set_setting', { key, value: e.target.checked ? '1' : '0' }).catch(() => {});
  });
}

/* ---------- drag to reschedule ---------- */
async function moveEvent(ev, start) {
  start = Math.round(start);
  if (start === ev.start_time) return;
  const input = { title: ev.title, course: ev.course, description: ev.description || '', start_time: start, end_time: start + (ev.end_time - ev.start_time), all_day: !!ev.all_day };
  try { await invoke('update_event', { id: ev.id, input }); } catch (e) { alert(errText(e)); }
  refreshAll();
}

// Week grid / Schedule: drag a class block to another day or time (snaps to 15 min).
function gridDrag(e, block, ev, { h0, HOUR }) {
  if (e.button !== 0) return;
  const sx = e.clientX, sy = e.clientY, top0 = parseFloat(block.style.top);
  const grabOff = e.clientY - block.getBoundingClientRect().top;
  let moving = false, target = null, startTs = null;
  const tip = h('span', { class: 'drag-ghost-time' });
  const onMove = (m) => {
    if (!moving && Math.hypot(m.clientX - sx, m.clientY - sy) < 6) return;
    if (!moving) { moving = true; block.classList.add('dragging'); block.append(tip); }
    block.style.transform = `translate(${m.clientX - sx}px, ${m.clientY - sy}px)`;
    const col = document.elementFromPoint(m.clientX, m.clientY)?.closest('.tt-col');
    $$('.tt-col.drop').forEach((c) => c !== col && c.classList.remove('drop'));
    target = col; startTs = null;
    if (!col) return;
    col.classList.add('drop');
    const y = m.clientY - col.getBoundingClientRect().top - grabOff;
    const mins = Math.max(0, Math.round(((y / HOUR) * 60) / 15) * 15) + h0 * 60;
    const [Y, M, D] = col.dataset.day.split('-').map(Number);
    const at = new Date(Y, M - 1, D, 0, Math.min(mins, 23 * 60 + 45));
    startTs = at.getTime() / 1000;
    tip.textContent = fmtTime(startTs);
  };
  const onUp = () => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    $$('.tt-col.drop').forEach((c) => c.classList.remove('drop'));
    if (!moving) return;
    dragJustEnded = true; setTimeout(() => (dragJustEnded = false), 50);
    block.classList.remove('dragging'); block.style.transform = ''; tip.remove(); block.style.top = `${top0}px`;
    if (target && startTs != null) moveEvent(ev, startTs);
  };
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
}

// Month: drag a chip onto another day (keeps the time of day). Pointer events, since the
// webview's file-drop handling swallows HTML5 drag and drop.
function dragChip(ev) {
  const c = chip(ev);
  c.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    const sx = e.clientX, sy = e.clientY;
    let ghost = null, day = null;
    const onMove = (m) => {
      if (!ghost && Math.hypot(m.clientX - sx, m.clientY - sy) < 6) return;
      if (!ghost) {
        const r = c.getBoundingClientRect();
        ghost = c.cloneNode(true);
        Object.assign(ghost.style, { position: 'fixed', left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, zIndex: 80, pointerEvents: 'none', opacity: 0.9 });
        document.body.append(ghost);
      }
      ghost.style.transform = `translate(${m.clientX - sx}px, ${m.clientY - sy}px)`;
      day = document.elementFromPoint(m.clientX, m.clientY)?.closest('.day[data-day]');
      $$('.day.drop').forEach((d) => d !== day && d.classList.remove('drop'));
      day?.classList.add('drop');
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      $$('.day.drop').forEach((d) => d.classList.remove('drop'));
      if (!ghost) return;
      ghost.remove();
      dragJustEnded = true; setTimeout(() => (dragJustEnded = false), 50);
      if (!day) return;
      const [Y, M, D] = day.dataset.day.split('-').map(Number);
      const st = new Date(ev.start_time * 1000);
      moveEvent(ev, new Date(Y, M - 1, D, st.getHours(), st.getMinutes(), st.getSeconds()).getTime() / 1000);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  });
  return c;
}

/* ---------- week list / grid ---------- */
invoke('get_setting', { key: 'week_style' }).then((v) => { if (v === 'grid') { weekStyle = 'grid'; if (state.mode === 'week') renderCalendar(); } }).catch(() => {});
$$('#week-style button').forEach((b) => b.addEventListener('click', () => {
  weekStyle = b.dataset.wstyle;
  invoke('set_setting', { key: 'week_style', value: weekStyle }).catch(() => {});
  renderCalendar();
}));

/* ---------- class reminders ---------- */
invoke('get_setting', { key: 'class_reminder_min' }).then((v) => { $('#class-reminder').value = v ?? '10'; }).catch(() => {});
$('#class-reminder').addEventListener('change', (e) => invoke('set_setting', { key: 'class_reminder_min', value: e.target.value }).catch(() => {}));

/* ---------- focus: study timer ---------- */
let focus = null, focusTick = null;
const mmss = (s) => `${pad(Math.floor(s / 60))}:${pad(Math.floor(s % 60))}`;
function renderFocus() {
  if (!focus) return;
  const running = focus.phase !== 'idle', paused = focus.left > 0;
  const left = !running ? focus.study * 60 : paused ? focus.left : Math.max(0, focus.ends_at - Date.now() / 1000);
  $('#focus-clock').textContent = mmss(left);
  const ph = $('#focus-phase');
  ph.className = `focus-phase ${focus.phase}`;
  ph.textContent = !running ? 'Ready when you are' : `${focus.phase === 'study' ? 'Studying' : 'On a break'}${paused ? ' (paused)' : ''}`;
  $('#focus-start').hidden = running;
  for (const id of ['#focus-pause', '#focus-skip', '#focus-stop']) $(id).hidden = !running;
  $('#focus-pause').textContent = paused ? 'Resume' : 'Pause';
  $('#focus-skip').textContent = focus.phase === 'study' ? 'Skip to break' : 'Skip break';
  $('#focus-study').value = focus.study; $('#focus-break').value = focus.brk;
  const wm = focus.week_min;
  $('#focus-week').textContent = wm ? `Studied this week: ${Math.floor(wm / 60) ? Math.floor(wm / 60) + ' h ' : ''}${wm % 60} min` : 'Finish a study block to start your weekly total.';
  const pct = Math.min(100, Math.round(wm / 60 / studyGoal * 100));
  $('#goal-fill').style.width = `${pct}%`;
  $('#goal-bar').setAttribute('aria-valuenow', pct);
  $('#goal-bar').classList.toggle('done', pct >= 100);
  if (state.view === 'focus' && running) document.title = `${mmss(left)} · Pixie`; else document.title = 'Pixie';
}
async function loadFocus() {
  focus = await invoke('focus_get').catch(() => null);
  suggestStudy();
  loadCalExams();
  loadHistory();
  renderFocus();
  clearInterval(focusTick);
  focusTick = setInterval(() => state.view === 'focus' && renderFocus(), 1000);
}
async function focusDo(action) {
  const study = Number($('#focus-study').value) || 30, brk = Number($('#focus-break').value) || 10;
  try { focus = await invoke('focus_action', { action, study, brk }); } catch (e) { $('#focus-phase').textContent = errText(e); }
  renderFocus();
  if (action === 'stop' || action === 'skip') loadHistory();
}
$('#focus-start').addEventListener('click', () => focusDo('start'));
$('#focus-pause').addEventListener('click', () => focusDo(focus?.left > 0 ? 'resume' : 'pause'));
$('#focus-skip').addEventListener('click', () => focusDo('skip'));
$('#focus-stop').addEventListener('click', () => focusDo('stop'));
for (const id of ['#focus-study', '#focus-break']) $(id).addEventListener('change', () => focusDo('settings'));
listen('focus', () => { loadFocus(); if (state.view === 'today') loadToday(); }).catch(() => {});

/* ---------- weekly study goal + what to study next ---------- */
let studyGoal = 10;
invoke('get_setting', { key: 'study_goal_h' }).then((v) => { if (+v > 0) { studyGoal = +v; $('#study-goal').value = v; renderFocus(); } }).catch(() => {});
$('#study-goal').addEventListener('change', (e) => {
  studyGoal = Math.min(80, Math.max(1, Math.round(+e.target.value) || 10));
  e.target.value = studyGoal;
  invoke('set_setting', { key: 'study_goal_h', value: String(studyGoal) }).catch(() => {});
  renderFocus();
});
// The nearest test or deadline in the next two weeks, so you know what to study.
async function suggestStudy() {
  const now = Math.floor(Date.now() / 1000);
  const evs = await listEvents({ from: now, to: now + 14 * 86400 }).catch(() => []);
  const next = evs.filter((ev) => !ev.done && (kind(ev) === 'exam' || kind(ev) === 'due')).sort((a, b) => a.start_time - b.start_time)[0];
  const box = $('#focus-suggest');
  if (!next) { box.hidden = true; return; }
  const course = (next.short || next.course || '').split(' ')[0];
  const name = next.name.replace(/\s+is due$/i, '');
  const what = name.toLowerCase().startsWith(course.toLowerCase()) || !course ? name : `${course} ${name}`;
  $('#suggest-text').textContent = `Up next: ${what}, ${kind(next) === 'due' ? 'due ' : ''}${relative(next.start_time)}.`;
  $('#suggest-go').hidden = !course || $('#focus-course').value.trim().toUpperCase() === course.toUpperCase();
  $('#suggest-go').textContent = `Study ${course}`;
  $('#suggest-go').onclick = () => {
    $('#focus-course').value = course;
    $('#focus-course').dispatchEvent(new Event('change'));
    $('#suggest-go').hidden = true;
  };
  box.hidden = false;
}

/* ---------- exam countdown ---------- */
// The timetable format isn't fixed, so: find the records that mention the ID, then read
// course / date / time / room from whatever their fields are called.
const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
const prims = (o) => Object.entries(o).filter(([, v]) => v != null && typeof v !== 'object');
const fieldBy = (o, re, skip = []) => { for (const [k, v] of prims(o)) if (re.test(k) && !skip.some((r) => r.test(k))) return String(v).trim(); return ''; };

function parseWhen(dateStr, timeStr) {
  if (!dateStr) return null;
  let d = null;
  const dmY = dateStr.match(/(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{4})/);
  const Ymd = dateStr.match(/(\d{4})[\/.\-](\d{1,2})[\/.\-](\d{1,2})/);
  if (Ymd) d = new Date(+Ymd[1], +Ymd[2] - 1, +Ymd[3]);
  else if (dmY) d = new Date(+dmY[3], +dmY[2] - 1, +dmY[1]); // day first, as written in Egypt
  else { const p = Date.parse(dateStr); if (!isNaN(p)) d = new Date(p); }
  if (!d || isNaN(d)) return null;
  if (/\dT\d{2}:\d{2}/.test(dateStr)) { const p = new Date(dateStr); if (!isNaN(p)) return p.getTime() / 1000; }
  const t = (timeStr || dateStr).match(/(\d{1,2}):(\d{2})\s*([ap]\.?m\.?)?/i);
  if (t) {
    let hr = +t[1];
    if (t[3]) { const pm = /p/i.test(t[3]); if (pm && hr < 12) hr += 12; if (!pm && hr === 12) hr = 0; }
    d.setHours(hr, +t[2], 0, 0);
  } else d.setHours(9, 0, 0, 0);
  return d.getTime() / 1000;
}
function toExam(o) {
  const date = fieldBy(o, /date|day|يوم|تاريخ/i, [/update|birth/i]);
  const time = fieldBy(o, /time|start|from|period|slot|وقت/i, [/end|to$|until|stamp|update/i]);
  const when = parseWhen(date || time, date ? time : '');
  if (!when) return null;
  const course = fieldBy(o, /course.?(name|title)|subject|module|exam.?name|^title$|^name$/i) || fieldBy(o, /course|code|exam/i, [/date|time|room|id$/i]) || 'Exam';
  const code = fieldBy(o, /code/i);
  return { course: code && !course.includes(code) ? `${code} ${course}` : course, when, room: fieldBy(o, /room|hall|venue|location|place|building|lab|قاعة/i), seat: fieldBy(o, /seat|bench/i) };
}
function examsFor(data, id) {
  const found = [];
  const collect = (node) => {
    if (Array.isArray(node)) node.forEach(collect);
    else if (isObj(node)) { const ex = toExam(node); if (ex) found.push(ex); else Object.values(node).forEach(collect); }
  };
  const walk = (node) => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!isObj(node)) return;
    for (const [k, v] of Object.entries(node)) if (k.trim() === id) collect(v);
    if (prims(node).some(([, v]) => String(v).trim() === id)) {
      const ex = toExam(node);
      if (ex) found.push(ex); // a row: one exam with the student's ID on it
      else Object.values(node).filter((v) => typeof v === 'object').forEach(collect); // a student record holding exams
      return;
    }
    Object.values(node).forEach(walk);
  };
  walk(data);
  const seen = new Set();
  return found.filter((e) => { const k = e.course + e.when; return !seen.has(k) && seen.add(k); }).sort((a, b) => a.when - b.when);
}

let examData = null, exams = [];
$('#exam-pick').addEventListener('click', () => $('#exam-file').click());
$('#exam-file').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  if (!f) return;
  $('#exam-file-name').textContent = f.name;
  try { examData = JSON.parse(await f.text()); $('#exam-msg').textContent = 'File loaded. Now enter your ID.'; $('#exam-msg').className = 'msg'; }
  catch { examData = null; $('#exam-msg').textContent = "That file isn't valid JSON."; $('#exam-msg').className = 'msg error'; }
});
$('#exam-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const id = $('#exam-id').value.trim(), msg = $('#exam-msg');
  if (!examData) { msg.textContent = 'Choose the .json file first.'; msg.className = 'msg error'; return; }
  if (!id) { msg.textContent = 'Enter your student ID.'; msg.className = 'msg error'; return; }
  const list = examsFor(examData, id);
  if (!list.length) { msg.textContent = JSON.stringify(examData).includes(id) ? 'Found your ID but no exam dates next to it. Send the file format to Claude to adjust the reader.' : 'That ID is not in this file.'; msg.className = 'msg error'; return; }
  exams = list;
  await invoke('set_setting', { key: 'exams', value: JSON.stringify(exams) }).catch(() => {});
  msg.textContent = `Saved ${list.length} exam${list.length > 1 ? 's' : ''} for ${id}.`; msg.className = 'msg ok';
  renderExams();
});
function renderExams() {
  const now = Date.now() / 1000;
  // timetable exams (from the .json) plus tests on your calendar, without duplicates
  const all = [...exams, ...calExams.filter((c) => !exams.some((x) => x.course.includes(c.code) && Math.abs(x.when - c.when) < 86400))];
  const left = all.sort((a, b) => a.when - b.when).filter((x) => x.when + 3 * 3600 > now);
  const ol = $('#exam-list');
  if (!all.length) return ol.replaceChildren(h('li', { class: 'help', text: 'No tests yet. Add one above, or load your exam timetable.' }));
  if (!left.length) return ol.replaceChildren(h('li', { class: 'empty small', text: 'All exams done. Enjoy the break!' }));
  ol.replaceChildren(...left.map((x) => {
    const s = x.when - now, d = Math.floor(s / 86400), hr = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
    const txt = s <= 0 ? 'now' : d ? `${d}d ${hr}h` : hr ? `${hr}h ${m}m` : `${m}m`;
    const at = new Date(x.when * 1000).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    return h('li', { class: `exam-item${s < 3 * 86400 ? ' soon' : ''}` },
      h('span', { class: 't', text: x.course }),
      h('span', { class: 'left' }, txt, h('small', { text: s <= 0 ? 'good luck!' : 'to go' })),
      h('span', { class: 'sub', text: [at, x.room && `Room ${x.room}`, x.seat && `Seat ${x.seat}`].filter(Boolean).join(' · ') }));
  }));
}
invoke('get_setting', { key: 'exams' }).then((v) => { try { exams = JSON.parse(v || '[]'); } catch { exams = []; } renderExams(); }).catch(() => {});
setInterval(() => { if (state.view === 'focus') renderExams(); }, 30000);

/* ---------- weather (Open-Meteo, via the backend) ---------- */
// Weather icons: one stroke family, same as the sidebar icons (static SVG, no user data).
const SUN = '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4"/>';
const CLOUD = '<path d="M7 18h10a4 4 0 0 0 .4-8 6 6 0 0 0-11.6 1.6A3.3 3.3 0 0 0 7 18z"/>';
const WXI = {
  sun: SUN,
  moon: '<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/>',
  part: '<circle cx="8.5" cy="8.5" r="3"/><path d="M8.5 2.5v1.5M2.5 8.5H4M4.3 4.3l1 1M12.7 4.3l-1 1"/><path d="M9 19h8.5a3.5 3.5 0 0 0 .3-7 5 5 0 0 0-9.6 1.4A2.8 2.8 0 0 0 9 19z"/>',
  cloud: CLOUD,
  fog: '<path d="M4 9h16M6 13h12M4 17h16"/>',
  rain: CLOUD.replace('18h10', '15h10').replace('0 0 7 18z', '0 0 7 15z') + '<path d="M9 18l-1 3M13 18l-1 3M17 18l-1 3"/>',
  snow: CLOUD.replace('18h10', '15h10').replace('0 0 7 18z', '0 0 7 15z') + '<path d="M9 19v.01M13 20v.01M17 19v.01"/>',
  storm: CLOUD.replace('18h10', '15h10').replace('0 0 7 18z', '0 0 7 15z') + '<path d="M13 15l-2.5 4h3l-2 3.5"/>',
  wind: '<path d="M3 9h11a3 3 0 1 0-3-3M3 15h15a3 3 0 1 1-3 3M3 12h8"/>',
  heat: '<path d="M10 14.5V5a2 2 0 1 1 4 0v9.5a4 4 0 1 1-4 0z"/><path d="M12 10v6"/>',
  ok: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
};
const svg = (k, cls = 'wx-svg') => { const s = h('span', { class: cls, 'aria-hidden': 'true' }); s.innerHTML = `<svg viewBox="0 0 24 24">${WXI[k]}</svg>`; return s; };
const WX = [[[0], 'sun', 'Clear'], [[1], 'part', 'Mostly clear'], [[2], 'part', 'Partly cloudy'], [[3], 'cloud', 'Overcast'],
  [[45, 48], 'fog', 'Fog'], [[51, 53, 55, 56, 57], 'rain', 'Drizzle'], [[61, 63, 65, 66, 67], 'rain', 'Rain'],
  [[71, 73, 75, 77, 85, 86], 'snow', 'Snow'], [[80, 81, 82], 'rain', 'Showers'], [[95, 96, 99], 'storm', 'Thunderstorm']];
const wx = (code, night) => { const m = WX.find(([cs]) => cs.includes(code)) || [[], 'cloud', 'Unknown']; return [night && code <= 1 ? 'moon' : m[1], m[2]]; };
const WARN_ICON = { storm: 'storm', rain: 'rain', snow: 'snow', wind: 'wind', heat: 'heat', fog: 'fog' };

async function loadWeather() {
  const body = $('#wx-body'), msg = $('#wx-msg');
  msg.textContent = '';
  if (!body.childElementCount) body.replaceChildren(h('p', { class: 'help', text: 'Loading the weather…' }));
  let r;
  try { r = await invoke('weather_get'); }
  catch (e) {
    const t = errText(e);
    if (t === 'no_city') {
      // first run: ask right where the question is (the form moves back to the toolbar once a city is set)
      $('#wx-refresh').hidden = true; $('#wx-alerts').closest('label').hidden = true;
      body.replaceChildren(h('div', { class: 'empty' }, h('strong', { text: 'Which city do you live in?' }), h('span', { text: 'Pixie shows its weather and warns you about rain and storms.' }), $('#wx-form')));
      return $('#wx-city').focus();
    }
    return body.replaceChildren(h('div', { class: 'empty' }, h('strong', { text: "Couldn't load the weather" }), h('span', { text: t })));
  }
  if (!$('#wx-form').closest('.toolbar')) $('#wx-refresh').before($('#wx-form'));
  $('#wx-refresh').hidden = false; $('#wx-alerts').closest('label').hidden = false;
  $('#wx-place').textContent = r.place;
  const f = r.forecast, c = f.current, [icon, desc] = wx(c.weather_code, !c.is_day);
  const nowIdx = Math.max(0, f.hourly.time.findIndex((t) => t >= c.time.slice(0, 13)));
  const hours = f.hourly.time.slice(nowIdx, nowIdx + 12).map((t, k) => {
    const i = nowIdx + k, [ic] = wx(f.hourly.weather_code[i], false), p = f.hourly.precipitation_probability[i];
    return h('div', { class: 'wx-hour' }, h('small', { text: k ? t.slice(11, 16) : 'Now' }), svg(ic), h('b', { text: `${Math.round(f.hourly.temperature_2m[i])}°` }), h('small', { class: p >= 30 ? 'rain' : '', text: `${p}%` }));
  });
  const days = f.daily.time.map((t, i) => {
    const [ic, d] = wx(f.daily.weather_code[i], false), p = f.daily.precipitation_probability_max[i];
    const name = i === 0 ? 'Today' : new Date(`${t}T12:00`).toLocaleDateString([], { weekday: 'short' });
    return h('div', { class: 'wx-day', title: d }, svg(ic), h('small', { text: name }), h('b', { text: `${Math.round(f.daily.temperature_2m_max[i])}° / ${Math.round(f.daily.temperature_2m_min[i])}°` }), h('small', { class: p >= 30 ? 'rain' : '', text: `${p}% rain` }));
  });
  body.replaceChildren(
    h('section', { class: 'card wx-now' },
      svg(icon, 'wx-icon'),
      h('div', {}, h('div', { class: 'wx-temp', text: `${Math.round(c.temperature_2m)}°C` }), h('div', { class: 'wx-desc', text: desc }),
        h('div', { class: 'wx-meta', text: `Feels like ${Math.round(c.apparent_temperature)}° · Humidity ${c.relative_humidity_2m}% · Wind ${Math.round(c.wind_speed_10m)} km/h` }),
        h('div', { class: 'wx-meta', text: `Sunrise ${f.daily.sunrise[0].slice(11)} · Sunset ${f.daily.sunset[0].slice(11)}` }))),
    ...(r.warnings.length ? r.warnings.map((w) => h('div', { class: 'wx-warn', role: 'alert' }, svg(WARN_ICON[w.kind] || 'cloud'), w.text)) : [h('div', { class: 'wx-ok' }, svg('ok'), 'No rain, storms or other warnings in the next 24 hours.')]),
    h('section', { class: 'card wx-hours', 'aria-label': 'Next 12 hours' }, hours),
    h('section', { class: 'card wx-days', 'aria-label': 'Next days' }, days));
}
$('#wx-refresh').addEventListener('click', loadWeather);
$('#wx-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const msg = $('#wx-msg');
  try { const name = await invoke('weather_set_city', { city: $('#wx-city').value }); msg.textContent = `City set to ${name}.`; msg.className = 'msg ok'; $('#wx-city').value = ''; loadWeather(); }
  catch (err) { msg.textContent = errText(err); msg.className = 'msg error'; }
});
invoke('get_setting', { key: 'weather_alerts' }).then((v) => { $('#wx-alerts').checked = v !== '0'; }).catch(() => {});
$('#wx-alerts').addEventListener('change', (e) => invoke('set_setting', { key: 'weather_alerts', value: e.target.checked ? '1' : '0' }).catch(() => {}));

// When leaving the Inbox / WhatsApp tab: hide, close or keep (older builds stored a yes/no).
Promise.all([invoke('get_setting', { key: 'web_leave' }), invoke('get_setting', { key: 'web_hide_on_leave' })])
  .then(([v, old]) => { webLeave = v || (old === '0' ? 'keep' : 'hide'); $('#web-leave').value = webLeave; }).catch(() => {});
$('#web-leave').addEventListener('change', (e) => { webLeave = e.target.value; invoke('set_setting', { key: 'web_leave', value: webLeave }).catch(() => {}); });

/* ---------- study history ---------- */
let sessions = [], histWeek = weekStartOf(new Date());
const fmtMins = (m) => (m >= 60 ? `${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ''}` : `${m}m`);
async function loadHistory() {
  sessions = await invoke('focus_sessions').catch(() => []);
  // courses you have, for the "Studying for" suggestions
  const names = [...new Set(state.events.map((e) => e.short).filter(Boolean))].sort();
  $('#course-list').replaceChildren(...names.map((n) => h('option', { value: n })));
  renderHistory();
}
function renderHistory() {
  const day = (ts) => startOfDay(new Date(ts * 1000)).getTime();
  const byDay = new Map();
  for (const s of sessions) byDay.set(day(s.started_at), (byDay.get(day(s.started_at)) || 0) + s.minutes);
  const today = startOfDay(new Date()).getTime();
  const wk0 = histWeek.getTime(), wk1 = addDays(histWeek, 7).getTime();
  const inWeek = sessions.filter((s) => s.started_at * 1000 >= wk0 && s.started_at * 1000 < wk1);
  const weekMin = inWeek.reduce((a, s) => a + s.minutes, 0);
  const all = sessions.reduce((a, s) => a + s.minutes, 0);
  let streak = 0;
  for (let d = startOfDay(new Date()); byDay.get(d.getTime()) || (streak === 0 && d.getTime() === today); d = addDays(d, -1)) if (byDay.get(d.getTime())) streak++;
  const longest = sessions.reduce((a, s) => Math.max(a, s.minutes), 0);
  const thisWeek = sameDay(histWeek, weekStartOf(new Date()));
  $('#hist-week').textContent = thisWeek ? 'This week' : `${histWeek.toLocaleDateString([], { day: 'numeric', month: 'short' })} – ${addDays(histWeek, 6).toLocaleDateString([], { day: 'numeric', month: 'short' })}`;
  $('#hist-next').disabled = thisWeek;
  const stat = (k, v) => h('div', {}, h('dt', { text: k }), h('dd', { text: v }));
  $('#hist-stats').replaceChildren(
    stat('Today', fmtMins(byDay.get(today) || 0)),
    stat(thisWeek ? 'This week' : 'That week', fmtMins(weekMin)),
    stat('Daily average', fmtMins(Math.round(weekMin / 7))),
    stat('All time', fmtMins(all)),
    stat('Longest session', fmtMins(longest)),
    stat('Day streak', `${streak} day${streak === 1 ? '' : 's'}`));
  // bar chart: one bar per day of the selected week
  const days = Array.from({ length: 7 }, (_, i) => addDays(histWeek, i));
  const vals = days.map((d) => byDay.get(d.getTime()) || 0);
  const max = Math.max(60, ...vals);
  const chart = $('#hist-chart');
  chart.setAttribute('aria-label', days.map((d, i) => `${d.toLocaleDateString([], { weekday: 'long' })}: ${fmtMins(vals[i])}`).join(', '));
  chart.replaceChildren(...days.map((d, i) => {
    const b = h('div', { class: `hist-bar${vals[i] ? '' : ' zero'}${d.getTime() === today ? ' today' : ''}`, title: `${d.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' })}: ${fmtMins(vals[i])}` },
      h('span', { class: 'v', text: vals[i] ? fmtMins(vals[i]) : '' }), h('span', { class: 'b' }),
      h('span', { class: 'd', text: `${d.toLocaleDateString([], { weekday: 'short' })}\n${d.getDate()}` }));
    b.querySelector('.b').style.height = `${Math.round((vals[i] / max) * 120)}px`;
    b.querySelector('.d').style.whiteSpace = 'pre';
    return b;
  }));
  const empty = !vals.some(Boolean);
  chart.classList.toggle('none', empty);
  if (empty) {
    chart.removeAttribute('role');
    chart.replaceChildren(h('p', { class: 'help', text: thisWeek ? 'No study time this week yet. Start the timer and each block shows up here by day.' : 'No study time that week.' }));
  } else chart.setAttribute('role', 'img');
  // per-course totals for the week
  const per = new Map();
  for (const s of inWeek) per.set(s.course || 'General', (per.get(s.course || 'General') || 0) + s.minutes);
  $('#hist-courses').replaceChildren(...[...per].sort((a, b) => b[1] - a[1]).map(([c, m]) => h('span', {}, `${c} `, h('b', { text: fmtMins(m) }))));
  // sessions list, grouped by day (newest first)
  const list = $('#hist-list');
  if (!sessions.length) return list.replaceChildren(h('li', { class: 'empty small', text: 'No study sessions yet. Start the timer and your sessions will show up here.' }));
  const out = [];
  let lastDay = null;
  for (const s of sessions.slice(0, 200)) {
    const d = day(s.started_at);
    if (d !== lastDay) {
      lastDay = d;
      const label = d === today ? 'Today' : d === addDays(new Date(today), -1).getTime() ? 'Yesterday' : new Date(d).toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
      out.push(h('li', { class: 'hist-day' }, label, h('span', { text: `Total ${fmtMins(byDay.get(d) || 0)}` })));
    }
    const st = new Date(s.started_at * 1000), en = new Date((s.started_at + s.minutes * 60) * 1000);
    out.push(h('li', { class: 'hist-row' },
      h('span', { class: 'when', text: `${fmtTime(s.started_at)}–${fmtTime(Math.floor(en / 1000))}` }),
      h('span', { text: s.course || 'General' }),
      h('span', { class: 'mins', text: fmtMins(s.minutes) }),
      h('button', { class: 'del', 'aria-label': `Delete the ${fmtMins(s.minutes)} session at ${st.toLocaleString()}`, title: 'Delete', text: '✕',
        onclick: async () => { await invoke('focus_delete', { id: s.id }).catch(() => {}); loadHistory(); loadFocus(); } })));
  }
  list.replaceChildren(...out);
}
$('#hist-prev').addEventListener('click', () => { histWeek = addDays(histWeek, -7); renderHistory(); });
$('#hist-next').addEventListener('click', () => { histWeek = addDays(histWeek, 7); renderHistory(); });
listen('focus', loadHistory).catch(() => {});
invoke('get_setting', { key: 'focus_course' }).then((v) => { $('#focus-course').value = v || ''; }).catch(() => {});
$('#focus-course').addEventListener('change', (e) => invoke('set_setting', { key: 'focus_course', value: e.target.value.trim() }).catch(() => {}));

/* ---------- Music: Anghami + the pixel mini player ---------- */
// The player is drawn at native pixel size (290x134) and scaled by --s; text uses a 5x7 pixel font.
const PFONT = window.PFONT; // 5x7 pixel font, shared with the mini player (pixelfont.js)
const PCOL = { label: '#605650', title: '#ece4da', artist: '#968c84', time: '#605650', track: '#3e3732', fill: '#e66e28' };
const ag = { now: null, poll: 0, beat: 0, scale: 3, lastTitle: '' };
const plCanvas = $('#pl-canvas'), plCtx = plCanvas.getContext('2d');

function fitPlayer() {
  // 3x when there's room (leaving space for Anghami underneath), otherwise 2x
  const v = $('#view-anghami');
  ag.scale = v.clientWidth - 48 >= 290 * 3 && v.clientHeight - 134 * 3 >= 380 ? 3 : 2;
  $('#player').style.setProperty('--s', ag.scale);
  plCanvas.width = 290 * ag.scale; plCanvas.height = 134 * ag.scale;
  drawPlayer();
}
const ascii = (t) => /^[\x20-\x7e]*$/.test(t);
let ptextTarget = null, ptextScale = null;
function ptext(t, x, y, col, maxW) {
  // pixel font for Latin text; other scripts (e.g. Arabic) fall back to a small system font
  const plCtx = ptextTarget || plCanvas.getContext('2d');
  const s = ptextScale || ag.scale;
  plCtx.fillStyle = col;
  if (!ascii(t)) {
    plCtx.font = `600 ${8 * s}px "Segoe UI", system-ui, sans-serif`;
    plCtx.textBaseline = 'top';
    let str = t;
    while (str.length > 1 && plCtx.measureText(str).width > maxW * s) str = str.slice(0, -2) + '…';
    plCtx.direction = /[\u0590-\u08ff]/.test(t) ? 'rtl' : 'ltr';
    plCtx.textAlign = plCtx.direction === 'rtl' ? 'right' : 'left';
    plCtx.fillText(str, (plCtx.direction === 'rtl' ? x + maxW : x) * s, (y - 1) * s);
    plCtx.direction = 'ltr'; plCtx.textAlign = 'left';
    return;
  }
  let str = t.toUpperCase();
  const fit = Math.floor(maxW / 6);
  if (str.length > fit) str = str.slice(0, fit - 1) + '.';
  let cx = x;
  for (const ch of str) {
    const bits = PFONT[ch] || PFONT[' '];
    for (let i = 0; i < 35; i++) if (bits[i] === '1') plCtx.fillRect((cx + (i % 5)) * s, (y + Math.floor(i / 5)) * s, s, s);
    cx += 6;
  }
}
const mmss2 = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
function drawPlayer() {
  const s = ag.scale, n = ag.now;
  plCtx.clearRect(0, 0, plCanvas.width, plCanvas.height);
  const X = 132, END = 276;
  ptext(musicName(), X, 30, PCOL.label, 140);
  if (!n || !n.found || !n.title) {
    ptext('NOTHING PLAYING', X, 46, PCOL.title, 144);
    ptext(`PICK A SONG IN ${musicName()}`, X, 57, PCOL.artist, 144);
  } else {
    ptext(n.title, X, 46, PCOL.title, 144);
    ptext(n.artist || '', X, 57, PCOL.artist, 144);
  }
  const dur = n?.duration || 0, pos = Math.min(dur, n?.position || 0);
  plCtx.fillStyle = PCOL.track; plCtx.fillRect(X * s, 76 * s, (END - X) * s, 2 * s);
  const fx = dur ? Math.round(X + ((END - X) * pos) / dur) : X;
  plCtx.fillStyle = PCOL.fill; plCtx.fillRect(X * s, 76 * s, (fx - X) * s, 2 * s);
  $('#pl-knob').style.left = `${(fx - 4) * s}px`;
  ptext(dur ? mmss2(pos) : '0:00', X, 83, PCOL.time, 40);
  const tot = dur ? mmss2(dur) : '0:00';
  ptext(tot, END - tot.length * 6 + 1, 83, PCOL.time, 40);
}

async function pollMusic() {
  const n = await invoke('media_now').catch(() => null);
  const was = ag.now;
  ag.now = n;
  if (n && was && n.position < (was.position || 0) && n.title === was.title && n.playing) n.position = was.position; // no jitter backwards
  const playing = !!(n && n.found && n.playing);
  $('#player').classList.toggle('playing', playing);
  $('#pl-fox').src = playing ? 'sprites/music/stage_shut.png' : 'sprites/music/stage_open.png';
  $('#pl-play-img').src = playing ? 'sprites/music/btn_pause.png' : 'sprites/music/btn_play.png';
  $('#pl-play').setAttribute('aria-label', playing ? 'Pause' : 'Play');
  const t = n?.found && n.title ? `${n.title}${n.artist ? ' by ' + n.artist : ''}` : 'Nothing playing';
  $('#ds-title').textContent = n?.found && n.title ? n.title : 'Nothing playing';
  $('#ds-artist').textContent = n?.found && n.title ? n.artist || '' : '';
  $('#ds-btns').hidden = !(n?.found && n.title);
  $('#ds-fox').src = $('#pl-fox').src;
  $('#ds-play').setAttribute('aria-label', playing ? 'Pause' : 'Play');
  $('#ds-play img').src = $('#pl-play-img').src;
  if (t !== ag.lastTitle) { ag.lastTitle = t; $('#pl-live').textContent = t; }
  window.pixieMusic?.(playing);
  if (n?.found && n.title) ag.lastSeen = Date.now();
  const key = n?.found ? `${n.title}|${n.artist}` : '';
  if (key && key !== ag.coverKey) { ag.coverKey = key; loadCover(); }
  setStage();
  if (state.view === 'anghami') drawPlayer();
}
// Smooth progress between polls, and the head bob + notes while playing.
setInterval(() => {
  if (state.view !== 'anghami' || !ag.now?.playing) return;
  ag.now.position = Math.min(ag.now.duration || Infinity, ag.now.position + 0.25);
  drawPlayer();
}, 250);
setInterval(() => {
  if (state.view !== 'anghami' || !ag.now?.playing) return;
  $('#pl-fox').classList.toggle('up');
  if (++ag.beat % 4 === 0 && !document.hidden) {
    const note = h('img', { class: 'pl-note', alt: '', src: `sprites/music/note${1 + (ag.beat % 8 === 0)}.png` });
    note.style.left = `calc(${56 + Math.random() * 40}px * var(--s))`;
    note.style.top = `calc(${40 + Math.random() * 20}px * var(--s))`;
    note.style.setProperty('--dx', `${(Math.random() - 0.5) * 30}px`);
    $('#player').append(note);
    note.addEventListener('animationend', () => note.remove());
  }
}, 420);
// Poll: every 1.5 s when a player is on screen, every 5 s otherwise (for the sidebar Pixie's headphones).
(function loop() { pollMusic().finally(() => setTimeout(loop, state.view === 'anghami' || isDocked() ? 1500 : 5000)); })();

const musicDo = async (action) => { await invoke('media_control', { action }).catch(() => {}); setTimeout(pollMusic, 350); };
$('#pl-play').addEventListener('click', () => musicDo('toggle'));
$('#pl-next').addEventListener('click', () => musicDo('next'));
$('#pl-prev').addEventListener('click', () => musicDo('prev'));
for (const b of $$('#ds-btns button')) b.addEventListener('click', () => musicDo(b.dataset.do));
// Which service the Music tab opens (Settings → Web apps).
const musicName = () => $('#music-app').selectedOptions[0].text;
const nameMusic = () => {
  for (const el of $$('[data-music-name]')) el.textContent = musicName();
  for (const b of $$('#music-switch button')) b.setAttribute('aria-pressed', b.dataset.music === $('#music-app').value);
  drawPlayer();
};
invoke('get_setting', { key: 'music_app' }).then((v) => { if (v) { $('#music-app').value = v; nameMusic(); } }).catch(() => {});
$('#music-app').addEventListener('change', async (e) => {
  nameMusic();
  await invoke('set_setting', { key: 'music_app', value: e.target.value }).catch(() => {});
  await invoke('web_hide', { id: 2, mode: 'close' }).catch(() => {}); // one service at a time
  dockBack(2);
});
for (const b of $$('#music-switch button')) b.addEventListener('click', () => {
  if ($('#music-app').value === b.dataset.music) return;
  $('#music-app').value = b.dataset.music;
  $('#music-app').dispatchEvent(new Event('change'));
});
const openAnghami = () => invoke('web_open', { id: 2 }).catch(() => {});
$('#ag-open-big').addEventListener('click', openAnghami);
function loadAnghami() {
  $('#ag-host').hidden = !WEB[2].embed;
  $('#ag-card').hidden = WEB[2].embed;
  $('.player-wrap').hidden = WEB[2].embed;
  fitPlayer();
  pollMusic();
  if (WEB[2].embed) requestAnimationFrame(() => dockWeb(2));
}
new ResizeObserver(() => { if (state.view === 'anghami') { fitPlayer(); dockWeb(2); } }).observe($('#view-anghami'));

/* ---------- corner mini player + Pixie / album cover ---------- */
ag.stage = 'pixie'; ag.cover = null; ag.coverKey = ''; ag.lastSeen = 0;
invoke('get_setting', { key: 'music_stage' }).then((v) => { ag.stage = v === 'cover' ? 'cover' : 'pixie'; $('#music-stage').value = ag.stage; setStage(); }).catch(() => {});
$('#music-stage').addEventListener('change', (e) => { ag.stage = e.target.value; invoke('set_setting', { key: 'music_stage', value: ag.stage }).then(() => invoke('mini_refresh')).catch(() => {}); setStage(); });

// The cover is cropped square at 256px and drawn smooth (sharp at any player size).
async function loadCover() {
  ag.cover = null;
  const url = await invoke('media_cover').catch(() => null);
  if (!url) return setStage();
  const img = new Image();
  img.onload = () => {
    const c = document.createElement('canvas'); c.width = c.height = 256;
    const x = c.getContext('2d');
    const side = Math.min(img.width, img.height);
    x.imageSmoothingQuality = 'high';
    x.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, 256, 256);
    ag.cover = c.toDataURL();
    setStage();
  };
  img.src = url;
}
function setStage() {
  const useCover = ag.stage === 'cover' && ag.cover;
  const pix = ag.now?.playing ? 'sprites/music/stage_shut.png' : 'sprites/music/stage_open.png';
  for (const el of [$('#pl-fox')]) {
    el.src = useCover ? ag.cover : pix;
    el.classList.toggle('cover', !!useCover);
  }
}


/* ---------- mini player settings (the player itself is its own window: mini.html) ---------- */
const MINI_DEFAULT = { mini_body: '#201c1a', mini_accent: '#e66e28' };
const miniSet = (key, value) => invoke('set_setting', { key, value }).then(() => invoke('mini_refresh')).catch(() => {});
Promise.all(['mini_scale', 'mini_desktop', 'mini_theme', 'mini_body', 'mini_accent'].map((key) => invoke('get_setting', { key }).catch(() => null)))
  .then(([scale, desk, theme, body, accent]) => {
    $('#mini-scale').value = scale || '2'; $('#mini-scale-out').textContent = `${scale || 2}x`;
    $('#mini-desktop').checked = desk === '1';
    $('#mini-theme').value = theme || 'fox';
    $('#mini-body').value = body || MINI_DEFAULT.mini_body;
    $('#mini-accent').value = accent || MINI_DEFAULT.mini_accent;
  });
$('#mini-scale').addEventListener('input', (e) => { $('#mini-scale-out').textContent = `${e.target.value}x`; });
$('#mini-scale').addEventListener('change', (e) => miniSet('mini_scale', e.target.value));
$('#mini-desktop').addEventListener('change', (e) => miniSet('mini_desktop', e.target.checked ? '1' : '0'));
$('#mini-theme').addEventListener('change', (e) => miniSet('mini_theme', e.target.value));
$('#mini-body').addEventListener('change', (e) => miniSet('mini_body', e.target.value));
$('#mini-accent').addEventListener('change', (e) => miniSet('mini_accent', e.target.value));
$('#mini-reset').addEventListener('click', () => {
  $('#mini-body').value = MINI_DEFAULT.mini_body; $('#mini-accent').value = MINI_DEFAULT.mini_accent;
  miniSet('mini_body', MINI_DEFAULT.mini_body); miniSet('mini_accent', MINI_DEFAULT.mini_accent);
});
listen('goto', (e) => showView(e.payload)).catch(() => {});

/* Month cells share the height evenly; hide the events that don't fit and say how many. */
function fitMonth() {
  for (const cell of $$('.month .day')) {
    const chips = [...cell.querySelectorAll('.chip:not(.more)')], more = cell.querySelector('.more');
    chips.forEach((c) => (c.hidden = false));
    more.hidden = true;
    let hiddenN = 0;
    while (cell.scrollHeight > cell.clientHeight + 1 && hiddenN < chips.length) {
      chips[chips.length - 1 - hiddenN].hidden = true;
      hiddenN++;
      more.hidden = false;
      more.textContent = `+${hiddenN} more`;
    }
    // the "+N more" line itself may need one more slot
    if (hiddenN && cell.scrollHeight > cell.clientHeight + 1 && hiddenN < chips.length) {
      chips[chips.length - 1 - hiddenN].hidden = true;
      more.textContent = `+${++hiddenN} more`;
    }
  }
}
new ResizeObserver(() => { if (state.mode === 'month' && state.view === 'calendar') fitMonth(); }).observe($('#cal-body'));

/* ---------- desktop pets (pets.js) ---------- */
const petLayer = $('#pets');
const pet = { on: true, chars: ['pixie'], scale: 2, activity: 'normal', focus: true, phase: null, where: 'both' };
const petWorld = window.Pets.World(petLayer, {
  scale: 2, activity: 'normal', maxPets: 5,
  // stay out of the bottom-right corner while the attached mini player covers it
  bounds: () => {
    const miniUp = ag.now?.found && ag.now.title && state.view !== 'anghami' && !$('#mini-desktop').checked;
    return { w: petLayer.clientWidth - (miniUp ? 170 * Number($('#mini-scale').value || 2) + 24 : 0), h: petLayer.clientHeight };
  },
  floor: () => petLayer.clientHeight - 1,
  // they can hop onto the tops of panels and cards on the current tab
  platforms: () => {
    const base = petLayer.getBoundingClientRect();
    return [...document.querySelectorAll('.view:not([hidden]) :is(.card, .panel, .upnext, .wx-now, .hist-stats)')]
      .map((el) => el.getBoundingClientRect())
      .filter((r) => r.width > 80 && r.height > 30 && r.top - base.top > 60 && r.top < base.bottom - 40)
      .map((r) => ({ x0: r.left - base.left + 6, x1: r.right - base.left - 6, y: r.top - base.top }));
  },
  focus: () => (pet.focus ? pet.phase : null),
});
function applyPets() {
  petWorld.update({ scale: pet.scale, activity: pet.activity });
  if (pet.on && pet.chars.length && pet.where !== 'mini') { petWorld.setPets(pet.chars); petWorld.start(); }
  else { petWorld.clear(); petWorld.stop(); }
}
Promise.all(['pets_on', 'pets_chars', 'pets_scale', 'pets_activity', 'pets_mini', 'pets_focus', 'pets_where'].map((key) => invoke('get_setting', { key }).catch(() => null)))
  .then(([on, chars, scale, act, mini, foc, where]) => {
    pet.where = ['both', 'mini', 'app'].includes(where) ? where : mini === '0' ? 'app' : 'both';
    pet.on = on !== '0';
    pet.chars = (chars || 'pixie').split(',').filter((c) => window.PET_META.chars.includes(c));
    pet.scale = Number(scale) || 2;
    pet.activity = ['calm', 'normal', 'goofy'].includes(act) ? act : 'normal';
    pet.focus = foc !== '0';
    $('#pets-on').checked = pet.on;
    $$('.pet-chars input').forEach((b) => (b.checked = pet.chars.includes(b.value)));
    $('#pets-scale').value = pet.scale; $('#pets-scale-out').textContent = `${pet.scale}x`;
    $('#pets-activity').value = pet.activity;
    $('#pets-where').value = pet.where;
    $('#pets-focus').checked = pet.focus;
    applyPets();
  });
const petSave = (key, value) => invoke('set_setting', { key, value }).then(() => invoke('mini_refresh')).catch(() => {});
$('#pets-on').addEventListener('change', (e) => { pet.on = e.target.checked; petSave('pets_on', pet.on ? '1' : '0'); applyPets(); });
$$('.pet-chars input').forEach((b) => b.addEventListener('change', () => {
  pet.chars = $$('.pet-chars input').filter((x) => x.checked).map((x) => x.value);
  petSave('pets_chars', pet.chars.join(',')); applyPets();
}));
$('#pets-scale').addEventListener('input', (e) => { $('#pets-scale-out').textContent = `${e.target.value}x`; });
$('#pets-scale').addEventListener('change', (e) => { pet.scale = Number(e.target.value); petSave('pets_scale', e.target.value); applyPets(); });
$('#pets-activity').addEventListener('change', (e) => { pet.activity = e.target.value; petSave('pets_activity', pet.activity); applyPets(); });
$('#pets-where').addEventListener('change', (e) => { pet.where = e.target.value; petSave('pets_where', pet.where); applyPets(); });
$('#pets-focus').addEventListener('change', (e) => { pet.focus = e.target.checked; petSave('pets_focus', pet.focus ? '1' : '0'); });
// Study with me: follow the Focus timer (running study block -> study, break -> coffee/rest)
setInterval(async () => {
  const f = await invoke('focus_get').catch(() => null);
  pet.phase = f && f.phase !== 'idle' && !(f.left > 0) ? f.phase : null;
}, 4000);

/* ---------- quick add (quickadd.js) ---------- */
$('#ev-quick').addEventListener('input', (e) => {
  const t = e.target.value.trim();
  if (!t) return;
  const q = window.QuickAdd.parse(t);
  $('#ev-title').value = q.title;
  $('#ev-course').value = q.course;
  $('#ev-date').value = isoDate(q.date);
  $('#ev-allday').checked = q.allDay;
  $('#ev-start').value = q.start || '';
  $('#ev-end').value = q.end || '';
  syncAllDay();
  const when = q.date.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' });
  $('#ev-quick-hint').textContent = `${q.deadline ? 'Deadline' : q.allDay ? 'All day' : 'Event'}: ${q.title || '(no title yet)'}${q.course ? ' · ' + q.course : ''} · ${when}${q.start ? ' ' + q.start : ''}${q.end ? '–' + q.end : ''}`;
});
$('#ev-quick').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  e.preventDefault();
  if ($('#ev-title').value.trim()) $('#event-form').requestSubmit();
});

/* ---------- checklists inside events ---------- */
async function loadChecklist(id) {
  const items = await invoke('list_subtasks', { eventId: id }).catch(() => []);
  const done = items.filter((x) => x.done).length;
  $('#ev-check-count').textContent = items.length ? `(${done}/${items.length} done)` : '';
  $('#ev-checklist').replaceChildren(...items.map((it) => {
    const box = h('input', { type: 'checkbox', 'aria-label': it.text });
    box.checked = it.done;
    box.addEventListener('change', async () => {
      await invoke('set_subtask', { id: it.id, done: box.checked }).catch(() => {});
      const all = await invoke('list_subtasks', { eventId: id }).catch(() => []);
      if (box.checked) document.dispatchEvent(new Event('pixie:saved')); // the fox cheers every step
      if (all.length && all.every((x) => x.done) && editing && isDeadline(editing) && !editing.done) {
        await invoke('set_done', { id, done: true }).catch(() => {}); // last step ticks the deadline off
        editing.done = true; $('#ev-done').checked = true;
      }
      loadChecklist(id); loadUpNext();
    });
    return h('li', { class: it.done ? 'done' : '' }, box, h('span', { text: it.text }),
      h('button', { type: 'button', class: 'del', 'aria-label': `Remove step: ${it.text}`, text: '✕',
        onclick: async () => { await invoke('delete_subtask', { id: it.id }).catch(() => {}); loadChecklist(id); loadUpNext(); } }));
  }));
}
async function addStep() {
  const inp = $('#ev-check-new');
  if (!editing || !inp.value.trim()) return;
  try { await invoke('add_subtask', { eventId: editing.id, text: inp.value }); inp.value = ''; loadChecklist(editing.id); loadUpNext(); }
  catch (e) { $('#ev-error').textContent = errText(e); }
}
$('#ev-check-add').addEventListener('click', addStep);
$('#ev-check-new').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addStep(); } });

/* ---------- morning briefing ---------- */
Promise.all(['briefing_on', 'briefing_time'].map((key) => invoke('get_setting', { key }).catch(() => null))).then(([on, at]) => {
  $('#brief-on').checked = on !== '0';
  $('#brief-time').value = at || '08:00';
});
$('#brief-on').addEventListener('change', (e) => invoke('set_setting', { key: 'briefing_on', value: e.target.checked ? '1' : '0' }).catch(() => {}));
$('#brief-time').addEventListener('change', (e) => e.target.value && invoke('set_setting', { key: 'briefing_time', value: e.target.value }).catch(() => {}));
$('#brief-test').addEventListener('click', () => invoke('test_briefing').catch((e) => alert(errText(e))));

/* ---------- Courses: Moodle docked like Outlook ---------- */
const openMoodle = () => invoke('web_open', { id: 3 }).catch((e) => { $('#co-help').textContent = errText(e); });
$('#co-open-big').addEventListener('click', openMoodle);
function loadCourses() {
  $('#co-card').hidden = WEB[3].embed;
  $('#co-host').hidden = !WEB[3].embed;
  if (WEB[3].embed) requestAnimationFrame(() => dockWeb(3));
}

/* ---------- pets react to your day ---------- */
function petMood() {
  const now = Date.now() / 1000, hr = new Date().getHours();
  const due = state.upnext || [];
  const urgent = due.filter((e) => !e.done && e.start_time - now < 86400).length;
  if (hr >= 0 && hr < 5) return 'sleepy';
  if (urgent >= 3) return 'worried';
  if (due.length && due.every((e) => e.done)) return 'party';
  const streakDays = new Set((sessions || []).filter((s) => now - s.started_at < 4 * 86400).map((s) => new Date(s.started_at * 1000).toDateString())).size;
  if (streakDays >= 3) return 'proud';
  return null;
}
setInterval(() => petWorld.update({ mood: petMood() }), 20000);
setTimeout(async () => { sessions = await invoke("focus_sessions").catch(() => []); petWorld.update({ mood: petMood() }); }, 3000);

/* ---------- add a test (Focus tab): type it, or click through the boxes ---------- */
let calExams = [];
async function loadCalExams() {
  const now = Math.floor(Date.now() / 1000);
  const evs = await listEvents({ from: now - 86400, to: now + 200 * 86400 }).catch(() => []);
  calExams = evs.filter(isExam).map((e) => ({
    course: e.short && !e.name.startsWith(e.short) ? `${e.short} ${e.name}` : e.name, code: e.short || e.name, when: e.start_time,
    room: (e.description || '').match(/room\s*:?\s*(\S+)/i)?.[1] || '',
  }));
  renderExams();
}
const test = { type: 'Midterm', day: null };
function testDays() {
  const today = startOfDay(new Date());
  $('#test-days').replaceChildren(...Array.from({ length: 14 }, (_, i) => {
    const d = addDays(today, i);
    const on = test.day && sameDay(d, test.day);
    return h('button', { type: 'button', class: 'pick', role: 'radio', 'aria-checked': String(!!on),
      'aria-label': d.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' }),
      onclick: () => { test.day = d; $('#test-date').value = isoDate(d); testDays(); } },
      h('small', { text: i === 0 ? 'Today' : i === 1 ? 'Tmrw' : d.toLocaleDateString([], { weekday: 'short' }) }),
      h('b', { text: d.getDate() }));
  }));
}
function pickType(name) {
  test.type = name;
  $$('#test-type .pick').forEach((b) => b.setAttribute('aria-checked', String(b.textContent === name)));
}
$$('#test-type .pick').forEach((b) => b.addEventListener('click', () => pickType(b.textContent)));
$('#test-date').addEventListener('change', (e) => {
  const [y, m, d] = e.target.value.split('-').map(Number);
  test.day = y ? new Date(y, m - 1, d) : null;
  testDays();
});
// typing fills in the boxes
$('#test-quick').addEventListener('input', (e) => {
  const t = e.target.value.trim();
  if (!t) return;
  const q = window.QuickAdd.parse(t);
  const ty = t.match(/\b(quiz|midterm|mid-term|final|lab exam|test|exam)\b/i)?.[1].toLowerCase();
  if (ty) pickType({ quiz: 'Quiz', midterm: 'Midterm', 'mid-term': 'Midterm', final: 'Final', 'lab exam': 'Lab exam', test: 'Test', exam: 'Test' }[ty]);
  // the subject: a course code, or else the words left over ("statistics quiz tue 2:30" -> Statistics)
  const subject = q.course || q.title.replace(/\b(quiz|mid-?term|final|lab exam|exam|test|room\s+\S+)\b/gi, ' ').replace(/\s+/g, ' ').trim();
  $('#test-course').value = subject ? subject.replace(/\b\w/g, (c) => c.toUpperCase()) : '';
  test.day = q.date; $('#test-date').value = isoDate(q.date);
  $('#test-time').value = q.start && q.start !== '23:59' ? q.start : '';
  const room = t.match(/\broom\s+(\S+)/i)?.[1];
  if (room) $('#test-room').value = room;
  testDays();
});
async function addTest() {
  const msg = $('#test-msg');
  if (!test.day) { msg.textContent = 'Pick a day.'; msg.className = 'msg error'; return; }
  const raw = $('#test-course').value.trim();
  const course = /^[A-Za-z]{3,4}\s?\d{3}$/.test(raw) ? raw.replace(/\s/g, '').toUpperCase() : raw, time = $('#test-time').value, room = $('#test-room').value.trim();
  const d = test.day;
  let start, end, allDay = !time;
  if (time) {
    const [hh, mm] = time.split(':').map(Number);
    start = new Date(d.getFullYear(), d.getMonth(), d.getDate(), hh, mm).getTime() / 1000;
    end = start + (test.type === 'Quiz' ? 3600 : 2 * 3600); // shortcut: fixed length (quiz 1h, others 2h); edit the event to change it
  } else {
    start = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() / 1000;
    end = start + 86399;
  }
  try {
    // named "Statistics Quiz" so the calendar shows what it's for, not just "Quiz"
    await invoke('create_event', { input: { title: course ? `${course} ${test.type}` : test.type, course, description: room ? `Room: ${room}` : '', start_time: start, end_time: end, all_day: allDay } });
  } catch (e) { msg.textContent = errText(e); msg.className = 'msg error'; return; }
  msg.textContent = `Added ${course ? course + ' ' : ''}${test.type} on ${d.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })}${time ? ' at ' + time : ''}.`;
  msg.className = 'msg ok';
  $('#test-quick').value = ''; $('#test-room').value = '';
  document.dispatchEvent(new Event('pixie:saved'));
  refreshAll(); loadCalExams();
}
$('#test-add').addEventListener('click', addTest);
for (const id of ['#test-quick', '#test-room', '#test-course']) $(id).addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addTest(); } });
testDays();

/* ---------- week starts on Monday or Sunday ---------- */
function applyWeekStart(v) {
  weekStart = v === '0' ? 0 : 1;
  $('#week-start').value = String(weekStart);
  state.week = weekStartOf(new Date());
  histWeek = weekStartOf(new Date());
  loadEvents();
  if (state.view === 'schedule') loadSchedule();
  if (state.view === 'focus') loadFocus();
}
invoke('get_setting', { key: 'week_start' }).then((v) => { if (v === '0') applyWeekStart('0'); }).catch(() => {});
$('#week-start').addEventListener('change', (e) => { invoke('set_setting', { key: 'week_start', value: e.target.value }).catch(() => {}); applyWeekStart(e.target.value); });

/* ---------- a new day while Pixie stays open ---------- */
// "Today" is worked out when things are drawn, so after midnight (or after hours in the tray)
// move every view that was showing the old today/week over to the new one.
let shownDay = startOfDay(new Date()).getTime();
function checkNewDay() {
  const today = startOfDay(new Date());
  if (today.getTime() === shownDay) return;
  const old = new Date(shownDay);
  shownDay = today.getTime();
  if (sameDay(state.cursor, old) || state.mode !== 'month' || state.cursor.getMonth() === old.getMonth()) state.cursor = today;
  if (sameDay(state.week, weekStartOf(old))) state.week = weekStartOf(today);
  if (sameDay(histWeek, weekStartOf(old))) histWeek = weekStartOf(today);
  refreshAll();
  testDays();
  if (state.view === 'focus') loadFocus();
}
setInterval(checkNewDay, 60000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) checkNewDay(); });
window.addEventListener('focus', checkNewDay);

/* ---------- settings: one section at a time ---------- */
{
  const tabs = $$('.settings-nav [role="tab"]');
  const pick = (t, focus) => {
    for (const b of tabs) {
      const on = b === t;
      b.setAttribute('aria-selected', String(on));
      b.tabIndex = on ? 0 : -1;
      $('#' + b.getAttribute('aria-controls')).hidden = !on;
    }
    if (focus) t.focus();
  };
  tabs.forEach((t, i) => {
    t.addEventListener('click', () => pick(t));
    t.addEventListener('keydown', (e) => {
      const d = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
      if (d) { e.preventDefault(); pick(tabs[(i + d + tabs.length) % tabs.length], true); }
      else if (e.key === 'Home') { e.preventDefault(); pick(tabs[0], true); }
      else if (e.key === 'End') { e.preventDefault(); pick(tabs[tabs.length - 1], true); }
    });
  });
}

/* ---------- turn tabs off and on (Settings → Tabs) ---------- */
{
  const APP_OF = { inbox: 0, whatsapp: 1, anghami: 2, courses: 3 };
  const boxes = $$('#tab-toggles input');
  const apply = (off) => {
    for (const b of $$('.rail-btn')) b.hidden = off.includes(b.dataset.view);
    for (const x of boxes) x.checked = !off.includes(x.dataset.tab);
    if (off.includes(state.view)) showView(['today', 'calendar', 'schedule', 'focus', 'weather', 'settings'].find((v) => !off.includes(v)));
  };
  invoke('get_setting', { key: 'hidden_tabs' }).then((v) => apply((v || '').split(',').filter(Boolean))).catch(() => {});
  for (const x of boxes) x.addEventListener('change', () => {
    const off = boxes.filter((b) => !b.checked).map((b) => b.dataset.tab);
    invoke('set_setting', { key: 'hidden_tabs', value: off.join(',') }).catch(() => {});
    if (!x.checked && x.dataset.tab in APP_OF) invoke('web_hide', { id: APP_OF[x.dataset.tab], mode: 'close' }).catch(() => {});
    apply(off);
  });
}

/* ---------- backup: save and restore (Settings → General) ---------- */
{
  const msg = (text, ok) => { const m = $('#backup-msg'); m.textContent = text; m.className = ok ? 'msg ok' : 'msg error'; };
  $('#backup-save').addEventListener('click', async () => {
    try {
      const r = await invoke('backup_export');
      if (r && r.json) { // web demo: hand the file to the browser
        const a = h('a', { href: URL.createObjectURL(new Blob([r.json], { type: 'application/json' })), download: r.name });
        a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
        msg(`Saved ${r.name} to your downloads.`, true);
      } else msg(`Saved to ${r}`, true);
    } catch (e) { msg(errText(e)); }
  });
  $('#backup-load').addEventListener('click', () => $('#backup-file').click());
  let pending = null;
  const ask = $('#restore-confirm');
  $('#backup-file').addEventListener('change', (e) => {
    pending = e.target.files[0] || null;
    e.target.value = '';
    if (!pending) return;
    $('#restore-q').textContent = `Restore "${pending.name}"? This replaces all your events, checklists and study history with the ones in the backup.`;
    ask.hidden = false;
    $('#restore-no').focus();
  });
  $('#restore-no').addEventListener('click', () => { ask.hidden = true; pending = null; $('#backup-load').focus(); });
  $('#restore-yes').addEventListener('click', async () => {
    if (!pending) return;
    ask.hidden = true;
    try {
      await invoke('backup_import', { json: await pending.text() });
      msg('Restored. Reloading…', true);
      setTimeout(() => location.reload(), 600);
    } catch (err) { msg(errText(err)); }
    pending = null;
  });
}

/* ---------- updates (Windows app only) ---------- */
invoke('app_version').then((v) => {
  if (!v) { $$('.desktop-only').forEach((el) => (el.hidden = true)); return; }
  $('#app-version').textContent = `Pixie ${v}`;
  const bar = $('#update-bar');
  const offer = (u) => { $('#update-text').textContent = `Pixie ${u.version} is ready.`; bar.hidden = false; };
  const check = async (quiet) => {
    const m = $('#update-msg');
    if (!quiet) { m.className = 'msg'; m.textContent = 'Checking…'; }
    try {
      const u = await invoke('update_check');
      if (u) { offer(u); if (!quiet) m.textContent = `Pixie ${u.version} is available.`; }
      else if (!quiet) m.textContent = 'Pixie is up to date.';
    } catch (e) { if (!quiet) { m.className = 'msg error'; m.textContent = `Couldn't check: ${errText(e)}`; } }
  };
  $('#update-check').addEventListener('click', () => check(false));
  $('#update-later').addEventListener('click', () => { bar.hidden = true; });
  $('#update-install').addEventListener('click', async () => {
    $('#update-install').disabled = true; $('#update-text').textContent = 'Downloading the update…';
    try { await invoke('update_install'); } catch (e) { $('#update-text').textContent = `Update failed: ${errText(e)}`; $('#update-install').disabled = false; }
  });
  setTimeout(() => check(true), 15000); // quietly, a little after launch
}).catch(() => {});

// a fresh window starts undocked, whatever tab the last one closed on
invoke('mini_view', { view: state.view, docked: isDocked() }).catch(() => {});
loadToday();
loadTodayWeather();
// opened from a notification click while Pixie had no window: start on that tab
if (window.__BOOT?.goto) showView(window.__BOOT.goto);
