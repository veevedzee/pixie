'use strict';
// Pixie web demo: stands in for the Rust backend (src-tauri) so the real frontend runs in a browser.
// Everything is saved in this browser's localStorage. Desktop-only commands are no-ops.
(() => {
  const KEY = 'pixie-web-v1';
  const now = () => Math.floor(Date.now() / 1000);
  const fail = (msg) => { throw msg; };
  let db = JSON.parse(localStorage.getItem(KEY) || 'null') || seed();
  const save = () => localStorage.setItem(KEY, JSON.stringify(db));
  save();

  /* ---------- first visit: example week so the demo isn't empty (made-up courses) ---------- */
  function seed() {
    const d = { events: [], subtasks: [], sessions: [], next: 1, settings: { fox_mode: '1', week_start: '1', hidden_tabs: '' } };
    const at = (days, h = 0, m = 0) => { const x = new Date(); x.setHours(0, 0, 0, 0); x.setDate(x.getDate() + days); x.setHours(h, m); return Math.floor(x / 1000); };
    const add = (title, course, days, h, m, mins, o = {}) => d.events.push({
      id: d.next++, uid: 'demo-' + d.next, title, description: o.desc || '', course, start_time: at(days, h, m), end_time: at(days, h, m) + mins * 60,
      all_day: !!o.allDay, source: 'manual', user_edited: false, done: false, deleted: false,
    });
    const mon = -((new Date().getDay() + 6) % 7); // this week's Monday
    for (let w = -2; w < 6; w++) {
      const b = mon + w * 7;
      add('Lecture', 'ECE212', b, 9, 0, 90); add('Lab', 'PHY201', b + 1, 11, 0, 120); add('Lecture', 'MTH214', b + 2, 10, 30, 90);
      add('Tutorial', 'ECE212', b + 3, 13, 0, 60); add('Lecture', 'CSE231', b + 4, 9, 0, 90);
    }
    add('Problem set 6 is due', 'MTH214', 2, 23, 59, 0);
    add('Lab report 4 is due', 'PHY201', 4, 23, 59, 0, { desc: 'Upload the PDF to Moodle.' });
    add('ECE212 Quiz', 'ECE212', 3, 14, 30, 60, { desc: 'Room: B12' });
    add('CSE231 Midterm', 'CSE231', 9, 10, 0, 120);
    add('Study group', '', 1, 17, 0, 90);
    const lab = d.events.find((e) => e.title.startsWith('Lab report'));
    ['Run the experiment', 'Write the analysis', 'Export to PDF'].forEach((text, i) => d.subtasks.push({ id: d.next++, event_id: lab.id, text, done: i === 0 }));
    const courses = ['ECE212', 'MTH214', 'CSE231', 'PHY201'];
    for (let i = 1; i < 15; i++) d.sessions.push({ id: d.next++, started_at: at(-i, 10), minutes: 25 + ((i * 13) % 50), course: courses[i % 4] });
    return d;
  }

  /* ---------- events ---------- */
  const pub = (e) => { const { deleted, ...rest } = e; return rest; };
  const find = (id) => db.events.find((e) => e.id === id && !e.deleted) || fail('Event not found');
  function check(input) {
    if (!input.title || !input.title.trim()) fail('Title is required');
    if (input.end_time < input.start_time) fail('End must be after start');
  }

  /* ---------- study timer (same rules as src-tauri/src/focus.rs) ---------- */
  let S = db.settings;
  const num = (k, d) => (S[k] !== undefined && S[k] !== null && S[k] !== '' ? Number(S[k]) : d);
  function weekStart() {
    const t = new Date(); t.setHours(0, 0, 0, 0);
    const from = S.week_start === '0' ? t.getDay() : (t.getDay() + 6) % 7;
    t.setDate(t.getDate() - from);
    return Math.floor(t / 1000);
  }
  function focus() {
    const ws = weekStart();
    return {
      phase: S.focus_phase || 'idle', ends_at: num('focus_ends', 0), left: num('focus_left', 0),
      study: num('focus_study', 30), brk: num('focus_break', 10),
      week_min: db.sessions.filter((s) => s.started_at >= ws).reduce((a, s) => a + s.minutes, 0),
    };
  }
  const write = (phase, ends, left) => Object.assign(S, { focus_phase: phase, focus_ends: String(ends), focus_left: String(left) });
  function logSession(start, secs) {
    if (secs >= 60) db.sessions.push({ id: db.next++, started_at: start, minutes: Math.floor((secs + 30) / 60), course: S.focus_course || '' });
  }
  const studied = (f, t) => Math.max(0, num('focus_block_len', f.study * 60) - (f.left > 0 ? f.left : Math.max(0, f.ends_at - t)));
  function beginStudy(t, mins) { write('study', t + mins * 60, 0); S.focus_block_start = String(t); S.focus_block_len = String(mins * 60); }
  function focusAction({ action, study, brk }) {
    if (study) S.focus_study = String(Math.min(240, Math.max(1, study)));
    if (brk) S.focus_break = String(Math.min(120, Math.max(1, brk)));
    const f = focus(), t = now();
    if (action === 'start') beginStudy(t, f.study);
    else if (action === 'pause' && f.left === 0 && f.phase !== 'idle') write(f.phase, 0, Math.max(1, f.ends_at - t));
    else if (action === 'resume' && f.left > 0) write(f.phase, t + f.left, 0);
    else if (action === 'skip' && f.phase !== 'idle') {
      if (f.phase === 'study') { logSession(num('focus_block_start', t), studied(f, t)); write('break', t + f.brk * 60, 0); } else beginStudy(t, f.study);
    } else if (action === 'stop') { if (f.phase === 'study') logSession(num('focus_block_start', t), studied(f, t)); write('idle', 0, 0); }
    else if (action !== 'settings' && !['pause', 'resume', 'skip'].includes(action)) fail('bad action');
    save();
    return focus();
  }
  // the timer keeps going while the page is open; phase changes fire the same 'focus' event as the app
  setInterval(() => {
    const f = focus(), t = now();
    if (f.phase === 'idle' || f.left > 0 || f.ends_at > t) return;
    if (f.phase === 'study') { logSession(num('focus_block_start', t), studied(f, t)); write('break', t + f.brk * 60, 0); notify('Study block done', `Take a ${f.brk} minute break.`); }
    else { write('idle', 0, 0); notify('Break over', 'Ready for another round?'); }
    save(); emit('focus');
  }, 1000);

  function notify(title, body) {
    if ('Notification' in window && Notification.permission === 'granted') new Notification(title, { body, icon: 'logo.png' });
  }

  /* ---------- weather (Open-Meteo allows browser requests) ---------- */
  async function getJSON(url) {
    const r = await fetch(url);
    if (!r.ok) fail(`Weather service error (${r.status})`);
    return r.json();
  }
  function warnings(h, nowLocal) {
    const out = [], add = (kind, at, text) => { if (!out.some((w) => w.kind === kind)) out.push({ kind, at, text }); };
    const time = h.time || [], start = Math.max(0, time.findIndex((t) => t >= nowLocal.slice(0, 13)));
    for (let i = start; i < Math.min(start + 24, time.length); i++) {
      const at = time[i], hour = at.slice(11, 16), day = at.slice(0, 10) === nowLocal.slice(0, 10) ? 'today' : 'tomorrow';
      const c = h.weather_code[i] || 0, p = h.precipitation_probability[i] || 0, g = h.wind_gusts_10m[i] || 0, tt = h.temperature_2m[i] || 0;
      if (c >= 95 && c <= 99) add('storm', at, `Thunderstorm expected ${day} around ${hour}`);
      if ((c >= 51 && c <= 67) || (c >= 80 && c <= 82) || p >= 60) add('rain', at, `Rain likely ${day} from about ${hour} (${p}% chance)`);
      if ((c >= 71 && c <= 77) || c === 85 || c === 86) add('snow', at, `Snow expected ${day} around ${hour}`);
      if (g >= 60) add('wind', at, `Strong wind gusts up to ${Math.round(g)} km/h ${day} around ${hour}`);
      if (tt >= 40) add('heat', at, `Extreme heat: ${Math.round(tt)}°C ${day} around ${hour}`);
      if (c === 45 || c === 48) add('fog', at, `Fog ${day} around ${hour}, take care on the road`);
    }
    return out;
  }

  /* ---------- study plan (same rules as src-tauri/src/plan.rs) ---------- */
  const codeOf = (c) => (c || '').split(/[: ]/)[0].toUpperCase();
  function testMinutes(title) {
    if (/\b(project|report|assignment|submission|homework|hw)\b/i.test(title)) return null;
    return /\bquiz(zes)?\b/i.test(title) ? 120 : /\b(exams?|midterms?|mid-terms?|finals?|tests?)\b/i.test(title) ? 240 : null;
  }
  function plan(t) {
    const HOURS = [17, 18, 19, 20, 16, 15, 14, 21, 13, 12, 11, 10];
    const evs = db.events.filter((e) => !e.deleted && e.end_time > t - 1 && e.start_time <= t + 14 * 86400).sort((a, b) => a.start_time - b.start_time);
    const studied = {};
    for (const s of db.sessions) if (s.course && s.started_at > t - 7 * 86400) studied[codeOf(s.course)] = (studied[codeOf(s.course)] || 0) + s.minutes;
    const busy = evs.filter((e) => !e.all_day && e.end_time > e.start_time).map((e) => [e.start_time, e.end_time]);
    const today = new Date(t * 1000); today.setHours(0, 0, 0, 0);
    const at = (d, hr) => Math.floor(new Date(today.getFullYear(), today.getMonth(), today.getDate() + d, hr) / 1000);
    const perDay = {}, out = [];
    for (const e of evs) {
      const test = testMinutes(e.title), due = e.start_time;
      if (e.done || due <= t || / opens$/i.test(e.title) || !(test || (!e.all_day && due === e.end_time))) continue;
      const code = codeOf(e.course), all = test || 120, used = Math.min(all, studied[code] || 0);
      if (used) studied[code] -= used;
      const n = Math.ceil((all - used) / 60), dd = new Date(due * 1000);
      const last = Math.round((new Date(dd.getFullYear(), dd.getMonth(), dd.getDate()) - today) / 86400000), first = Math.max(0, last - (test ? 7 : 5)), mine = [];
      for (let k = 0; k < n; k++) {
        const want = first + Math.floor(k * (last - first) / n), days = [];
        for (let d = want; d <= last; d++) days.push(d);
        for (let d = want - 1; d >= first; d--) days.push(d);
        let slot = null;
        for (const spread of [true, false]) for (const d of days) {
          if (slot || (spread && mine.includes(d)) || (perDay[d] || 0) >= 3) continue;
          const hr = HOURS.find((x) => { const s = at(d, x); return s > t && s + 3600 <= due && !busy.some(([a, b]) => s < b && s + 3600 > a); });
          if (hr) slot = [d, at(d, hr)];
        }
        if (!slot) break;
        busy.push([slot[1], slot[1] + 3600]); perDay[slot[0]] = (perDay[slot[0]] || 0) + 1; mine.push(slot[0]);
        out.push({ event_id: e.id, title: e.title, course: code, due, start: slot[1], end: slot[1] + 3600 });
      }
    }
    return out.sort((a, b) => a.start - b.start);
  }

  /* ---------- the command table ---------- */
  const R = {
    list_events: ({ from, to }) => db.events.filter((e) => !e.deleted && e.start_time < to && e.end_time >= from).sort((a, b) => a.start_time - b.start_time).map(pub),
    create_event: ({ input }) => {
      check(input);
      const e = { id: db.next++, uid: 'manual-' + Date.now(), title: input.title.trim(), description: input.description || '', course: (input.course || '').trim(),
        start_time: input.start_time, end_time: input.end_time, all_day: !!input.all_day, source: 'manual', user_edited: false, done: false, deleted: false };
      db.events.push(e); save(); return pub(e);
    },
    update_event: ({ id, input }) => {
      check(input);
      const e = find(id);
      Object.assign(e, { title: input.title.trim(), description: input.description || '', course: (input.course || '').trim(), start_time: input.start_time,
        end_time: input.end_time, all_day: !!input.all_day, user_edited: true });
      save(); return pub(e);
    },
    delete_event: ({ id }) => { find(id).deleted = true; save(); return null; },
    set_done: ({ id, done }) => { find(id).done = !!done; save(); return null; },
    list_subtasks: ({ eventId }) => db.subtasks.filter((s) => s.event_id === eventId),
    subtask_counts: () => {
      const m = new Map();
      for (const s of db.subtasks) { const c = m.get(s.event_id) || [0, 0]; c[0] += s.done ? 1 : 0; c[1]++; m.set(s.event_id, c); }
      return [...m].map(([id, [d, n]]) => [id, d, n]);
    },
    add_subtask: ({ eventId, text }) => {
      text = (text || '').trim();
      if (!text || text.length > 200) fail('Write a step (up to 200 characters)');
      db.subtasks.push({ id: db.next++, event_id: eventId, text, done: false }); save(); return null;
    },
    set_subtask: ({ id, done }) => { const s = db.subtasks.find((x) => x.id === id); if (s) s.done = !!done; save(); return null; },
    delete_subtask: ({ id }) => { db.subtasks = db.subtasks.filter((x) => x.id !== id); save(); return null; },
    study_plan: () => (S.plan_on === '0' ? [] : plan(now())),
    get_setting: ({ key }) => S[key] ?? null,
    set_setting: ({ key, value }) => { S[key] = value; save(); return null; },
    focus_get: () => focus(),
    focus_action: focusAction,
    focus_sessions: () => [...db.sessions].sort((a, b) => b.started_at - a.started_at),
    focus_delete: ({ id }) => { db.sessions = db.sessions.filter((s) => s.id !== id); save(); return null; },
    weather_set_city: async ({ city }) => {
      city = (city || '').trim();
      if (!city || city.length > 80) fail('Enter a city name');
      const r = await getJSON(`https://geocoding-api.open-meteo.com/v1/search?count=1&language=en&name=${encodeURIComponent(city)}`);
      const hit = r.results?.[0] || fail(`Couldn't find "${city}"`);
      const name = [hit.name, hit.country].filter(Boolean).join(', ');
      Object.assign(S, { weather_place: name, weather_lat: String(hit.latitude), weather_lon: String(hit.longitude) }); save();
      return name;
    },
    weather_get: async () => {
      if (!S.weather_lat) fail('no_city');
      const forecast = await getJSON(`https://api.open-meteo.com/v1/forecast?latitude=${S.weather_lat}&longitude=${S.weather_lon}`
        + '&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m,is_day'
        + '&hourly=temperature_2m,precipitation_probability,weather_code,wind_gusts_10m'
        + '&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,sunrise,sunset&forecast_days=4&timezone=auto');
      return { place: S.weather_place, forecast, warnings: warnings(forecast.hourly || {}, forecast.current?.time || '') };
    },
    test_notification: async () => {
      if (!('Notification' in window)) fail('This browser has no notifications.');
      if ((await Notification.requestPermission()) !== 'granted') fail('Notifications are blocked for this site.');
      notify('Pixie', 'Notifications work.');
      return null;
    },
    // same file format as src-tauri/src/backup.rs, so a Windows backup opens here and the other way round
    backup_export: () => {
      const byId = new Map(db.events.map((e) => [e.id, e.uid]));
      const b = {
        app: 'pixie', version: 1, exported_at: now(),
        events: db.events.map(({ id, deleted, ...e }) => ({ ...e, deleted: !!deleted })),
        subtasks: db.subtasks.filter((s) => byId.has(s.event_id)).map((s) => ({ event_uid: byId.get(s.event_id), text: s.text, done: s.done })),
        sessions: db.sessions.map(({ started_at, minutes, course }) => ({ started_at, minutes, course })),
        settings: Object.fromEntries(Object.entries(S).filter(([k]) => !/^(focus_(phase|ends|left|block_)|web_hwnd_)/.test(k))),
      };
      return { json: JSON.stringify(b, null, 2), name: `pixie-backup-${new Date().toLocaleDateString('sv')}.json` };
    },
    backup_import: ({ json }) => {
      let b;
      try { b = JSON.parse(json); } catch { fail("That file isn't a Pixie backup."); }
      if (b?.app !== 'pixie' || b.version !== 1 || !Array.isArray(b.events)) fail("That file isn't a Pixie backup.");
      const fresh = { events: [], subtasks: [], sessions: [], next: 1, settings: { ...S } };
      const idOf = new Map();
      for (const e of b.events) {
        if (idOf.has(e.uid)) continue;
        const id = fresh.next++; idOf.set(e.uid, id);
        fresh.events.push({ id, uid: String(e.uid), title: String(e.title), description: e.description || '', course: e.course || '', start_time: +e.start_time,
          end_time: Math.max(+e.end_time, +e.start_time), all_day: !!e.all_day, source: e.source === 'moodle' ? 'moodle' : 'manual', user_edited: !!e.user_edited, done: !!e.done, deleted: !!e.deleted });
      }
      for (const s of b.subtasks || []) if (idOf.has(s.event_uid)) fresh.subtasks.push({ id: fresh.next++, event_id: idOf.get(s.event_uid), text: String(s.text).slice(0, 200), done: !!s.done });
      for (const s of b.sessions || []) fresh.sessions.push({ id: fresh.next++, started_at: +s.started_at, minutes: Math.max(0, +s.minutes), course: s.course || '' });
      Object.assign(fresh.settings, b.settings || {});
      db = fresh; S = db.settings; save();
      return null;
    },
    app_version: () => null,
    moodle_status: () => ({ configured: false }),
    ms_signed_in: () => false,
    get_autostart: () => false,
    media_now: () => ({ found: false }),
    open_external: ({ url }) => { window.open(url, '_blank', 'noopener'); return null; },
  };
  const DESKTOP_ONLY = 'Only in the Windows app.';

  /* ---------- the same shape as window.__TAURI__ ---------- */
  const bus = new Map();
  function emit(name, payload) { for (const f of bus.get(name) || []) f({ event: name, payload }); }
  window.__TAURI__ = {
    core: {
      invoke: async (cmd, args = {}) => {
        if (R[cmd]) return R[cmd](args);
        if (/^(sync_now|set_moodle_url|ms_|get_recent_emails|test_briefing)/.test(cmd)) fail(DESKTOP_ONLY);
        return null; // window, docking, mini player, tray: nothing to do in a browser
      },
    },
    event: {
      listen: async (name, f) => { if (!bus.has(name)) bus.set(name, new Set()); bus.get(name).add(f); return () => bus.get(name).delete(f); },
    },
  };
})();
