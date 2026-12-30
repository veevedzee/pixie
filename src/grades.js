'use strict';
// Grades & attendance (the Grades tab). Kept in settings (grades_v1, attendance_v1, absence_limit),
// so they are in backups and work the same in the web demo.
// Pure helpers are on window.PixieGrades so they can be tested in node (see the self-test at the end).
(() => {
  /* ---------- the maths ---------- */
  // Common 4.0 scale: lowest percentage for each letter.
  const SCALE = [[93, 'A', 4.0], [90, 'A-', 3.7], [87, 'B+', 3.3], [83, 'B', 3.0], [80, 'B-', 2.7], [77, 'C+', 2.3],
    [73, 'C', 2.0], [70, 'C-', 1.7], [67, 'D+', 1.3], [60, 'D', 1.0], [0, 'F', 0]];
  const letter = (pct) => SCALE.find(([min]) => pct >= min);
  const num = (v) => (v === '' || v == null || Number.isNaN(+v) ? null : +v);

  // Every course is 60% coursework and 40% final.
  const CW = 60, FINAL = 40;
  const simple = (course) => num(course.cw) != null || num(course.final) != null;
  /** Where a course stands: graded weight, % so far, letter, and the weight still to come. */
  function standing(course) {
    let w = 0, earned = 0, total = 0;
    // coursework out of 60 and final out of 40 are used as they are; single marks only count without them
    const items = simple(course) ? [[CW, course.cw], [FINAL, course.final]].map(([of, got]) => ({ weight: of, score: num(got) == null ? null : num(got) / of * 100 })) : course.items;
    for (const it of items) {
      const wt = num(it.weight) ?? 0;
      total += wt;
      if (num(it.score) != null) { w += wt; earned += wt * num(it.score); }
    }
    const pct = w > 0 ? earned / w : null;
    return { pct, graded: w, total, left: Math.max(0, 100 - w), earned: earned / 100, letter: pct == null ? null : letter(pct) };
  }
  /** Average needed on everything not graded yet to finish the course on `target` %. */
  function needed(course, target) {
    const s = standing(course);
    if (s.left <= 0) return null;
    return (target - s.earned) / s.left * 100;
  }
  /** Marks out of 40 needed on the final for each letter, given the coursework out of 60. Rounded up to 0.5. */
  function finalNeeded(cw) {
    return SCALE.filter(([min]) => min > 0).map(([min, l]) => {
      const need = Math.max(0, Math.ceil((min - cw) * 2 - 1e-9) / 2);
      return { letter: l, need, ok: need <= FINAL };
    });
  }
  /** Credit-weighted GPA over courses that have at least one mark. */
  function gpa(courses) {
    let pts = 0, cr = 0;
    for (const c of courses) {
      const s = standing(c), credits = num(c.credits) ?? 0;
      if (s.pct == null || credits <= 0) continue;
      pts += s.letter[2] * credits; cr += credits;
    }
    return cr ? { gpa: pts / cr, credits: cr } : null;
  }
  /** Missed share per course from {key: 1 attended | 0 missed}, keyed "course|start". */
  function attendance(marks) {
    const by = {};
    for (const [k, v] of Object.entries(marks)) {
      const course = k.split('|')[0];
      const b = (by[course] ||= { course, attended: 0, missed: 0 });
      if (v) b.attended++; else b.missed++;
    }
    return Object.values(by).map((b) => ({ ...b, share: b.missed / Math.max(1, b.attended + b.missed) * 100 })).sort((a, b) => b.share - a.share);
  }
  const api = { standing, needed, finalNeeded, gpa, attendance, letter, SCALE };
  if (typeof window !== 'undefined') window.PixieGrades = api;

  /* ---------- self-test: node src/grades.js ---------- */
  if (typeof window === 'undefined') {
    const assert = require('assert');
    const c = { credits: 3, items: [{ weight: 30, score: 80 }, { weight: 20, score: 90 }, { weight: 50, score: null }] };
    const s = standing(c);
    assert.strictEqual(s.graded, 50); assert.strictEqual(s.pct, 84); assert.strictEqual(s.left, 50); assert.strictEqual(s.letter[1], 'B');
    assert.strictEqual(Math.round(needed(c, 90)), 96); // 42 earned so far, 48 more from 50 weight
    assert.strictEqual(gpa([c, { credits: 4, items: [{ weight: 100, score: 95 }] }]).gpa.toFixed(2), ((3 * 3 + 4 * 4) / 7).toFixed(2));
    assert.strictEqual(gpa([{ credits: 3, items: [] }]), null);
    const u = { credits: 3, cw: 48, items: [{ weight: 100, score: 10 }] }; // coursework wins over single marks
    assert.strictEqual(standing(u).pct, 80); assert.strictEqual(standing(u).left, 40);
    assert.strictEqual(Math.round(standing({ ...u, final: 30 }).pct * 10) / 10, 78);
    const f = Object.fromEntries(finalNeeded(48).map((x) => [x.letter, x]));
    assert.ok(!f.A.ok); assert.strictEqual(f['B+'].need, 39); assert.strictEqual(f.D.need, 12);
    assert.strictEqual(finalNeeded(60).at(-1).need, 0); assert.strictEqual(finalNeeded(50.2).find((x) => x.letter === 'A-').need, 40);
    const a = attendance({ 'ECE212|1': 1, 'ECE212|2': 0, 'ECE212|3': 1, 'ECE212|4': 1, 'MTH214|1': 1 });
    assert.strictEqual(a[0].course, 'ECE212'); assert.strictEqual(a[0].share, 25);
    console.log('grades ok');
    return;
  }

  /* ---------- UI ---------- */
  const { invoke } = window.__TAURI__.core;
  const $ = (s) => document.querySelector(s);
  const el = (tag, props = {}, ...kids) => {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (v == null || v === false) continue;
      if (k === 'class') e.className = v; else if (k === 'text') e.textContent = v;
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else e.setAttribute(k, v === true ? '' : v);
    }
    e.append(...kids.filter((x) => x != null));
    return e;
  };
  const fmt = (n, d = 1) => (Math.round(n * 10 ** d) / 10 ** d).toString();
  let data = { courses: [] }, marks = {}, limit = 25;
  const save = () => invoke('set_setting', { key: 'grades_v1', value: JSON.stringify(data) }).catch(() => {});
  const saveMarks = () => invoke('set_setting', { key: 'attendance_v1', value: JSON.stringify(marks) }).catch(() => {});
  const uid = () => Math.random().toString(36).slice(2, 9);

  function renderGpa() {
    const g = gpa(data.courses);
    $('#gpa').textContent = g ? `GPA ${g.gpa.toFixed(2)} · ${fmt(g.credits)} credits` : '';
  }

  // An input for marks out of `max`; anything outside 0..max is refused with a message, not saved.
  const markInput = (c, field, max, label) => el('label', { class: 'mark' }, el('span', { text: label }),
    el('span', { class: 'mark-box' }, el('input', { type: 'number', min: 0, max, step: 'any', value: c[field] ?? '', placeholder: '–', 'data-f': field, 'aria-label': `${c.code} ${label.toLowerCase()}, out of ${max}`, onchange: (e) => {
      if (!e.target.reportValidity()) return;
      c[field] = num(e.target.value); save(); render();
      document.querySelector(`[data-course="${c.id}"] [data-f="${field}"]`)?.focus();
    } }), el('span', { text: `/ ${max}` })));

  function finalTable(c) {
    const cw = num(c.cw), fin = num(c.final);
    if (cw == null) return el('p', { class: 'help', text: fin == null ? 'Type your coursework mark and Pixie shows what you need on the final for each grade.' : 'Add your coursework mark too to get the course grade.' });
    if (fin != null) {
      const total = cw + fin, l = letter(total);
      return el('p', { class: 'final-line' }, 'You finished with ', el('b', { text: `${fmt(total)}%, ${l[1]}` }), '.');
    }
    const rows = finalNeeded(cw), best = rows.find((r) => r.ok);
    return el('div', { class: 'final-need' },
      el('p', { class: 'final-line' }, ...(best ? ['Best grade you can still get: ', el('b', { text: best.letter }), best.need > 0 ? `, with ${fmt(best.need)}/${FINAL} on the final.` : ', already safe.'] : ['A pass is out of reach, even with full marks on the final.'])),
      el('ul', { class: 'need-list', 'aria-label': 'Needed on the final for each grade' }, ...rows.map((r) => el('li', { class: r.ok ? '' : 'no' },
        el('b', { text: r.letter }), el('span', { text: !r.ok ? 'Out of reach' : r.need <= 0 ? 'Safe' : `${fmt(r.need)}/${FINAL}` })))));
  }

  function courseCard(c) {
    const s = standing(c), isSimple = simple(c);
    const rows = c.items.map((it) => el('tr', {},
      el('td', {}, el('input', { value: it.name, 'aria-label': 'Name', maxlength: 40, onchange: (e) => { it.name = e.target.value.trim() || 'Untitled'; save(); } })),
      el('td', {}, el('input', { type: 'number', min: 0, max: 100, step: 'any', value: it.weight ?? '', 'aria-label': `${it.name} weight %`, onchange: (e) => { it.weight = num(e.target.value); save(); render(); } })),
      el('td', {}, el('input', { type: 'number', min: 0, max: 100, step: 'any', value: it.score ?? '', placeholder: '–', 'aria-label': `${it.name} mark %`, onchange: (e) => { it.score = num(e.target.value); save(); render(); } })),
      el('td', {}, el('button', { class: 'icon-btn', type: 'button', 'aria-label': `Remove ${it.name}`, text: '×', onclick: () => { c.items = c.items.filter((x) => x !== it); save(); render(); } }))));
    const add = el('form', { class: 'row wrap grade-add', onsubmit: (e) => {
      e.preventDefault();
      const f = e.target;
      c.items.push({ id: uid(), name: f.n.value.trim() || 'Untitled', weight: num(f.w.value), score: num(f.s.value) });
      save(); render();
      document.querySelector(`[data-course="${c.id}"] input[name=n]`)?.focus();
    } },
    el('input', { name: 'n', placeholder: 'Midterm', maxlength: 40, 'aria-label': 'New mark: name', required: true }),
    el('input', { name: 'w', type: 'number', min: 0, max: 100, step: 'any', placeholder: 'Weight %', 'aria-label': 'Weight %', required: true }),
    el('input', { name: 's', type: 'number', min: 0, max: 100, step: 'any', placeholder: 'Mark % (later)', 'aria-label': 'Mark % (leave empty until you get it)' }),
    el('button', { class: 'btn', type: 'submit', text: 'Add' }));
    // what's needed for each grade on the rest of the course
    let need = null;
    if (!isSimple && s.left > 0 && s.graded > 0) {
      const targets = [['A', 93], ['B', 83], ['C', 73]].map(([l, t]) => {
        const n = needed(c, t);
        return n > 100 ? `${l}: out of reach` : n <= 0 ? `${l}: already safe` : `${l}: ${fmt(n, 0)}%`;
      });
      need = el('p', { class: 'help need', text: `To finish on… ${targets.join(' · ')} average on the remaining ${fmt(s.left, 0)}%.` });
    }
    const weightWarn = !isSimple && s.total > 100 ? el('p', { class: 'msg error', text: `Weights add up to ${fmt(s.total)}%, more than 100%.` }) : null;
    return el('article', { class: 'course-card', 'data-course': c.id },
      el('header', {},
        el('div', {}, el('h3', { text: c.code }), el('span', { class: 'help', text: `${fmt(num(c.credits) ?? 0)} credits` })),
        el('div', { class: 'course-grade' },
          s.pct == null ? el('span', { class: 'help', text: 'No marks yet' }) : [el('b', { text: s.letter[1] }), el('span', { text: `${fmt(s.pct)}%` })].reduce((f, x) => (f.append(x), f), document.createDocumentFragment())),
        el('button', { class: 'icon-btn', type: 'button', 'aria-label': `Remove ${c.code}`, text: '×', onclick: () => {
          if ((!c.items.length && !simple(c)) || confirmRemove(c)) { data.courses = data.courses.filter((x) => x !== c); save(); render(); }
        } })),
      el('div', { class: 'marks' }, markInput(c, 'cw', CW, 'Coursework'), markInput(c, 'final', FINAL, 'Final')),
      isSimple || !c.items.length ? finalTable(c) : null,
      el('details', { class: 'single-marks', open: !isSimple && c.items.length > 0 },
      el('summary', { text: 'Or add quizzes and midterms one by one' }),
      isSimple && c.items.length ? el('p', { class: 'help', text: 'Not counted while a coursework or final mark is filled in above.' }) : null,
      c.items.length ? el('table', { class: 'grade-table' },
        el('thead', {}, el('tr', {}, el('th', { text: 'Assessment' }), el('th', { text: 'Weight %' }), el('th', { text: 'Mark %' }), el('th', {}))),
        el('tbody', {}, ...rows)) : null,
      isSimple ? null : el('p', { class: 'help', text: s.total ? `${fmt(s.graded)}% of the course is marked, ${fmt(s.total)}% planned.` : 'Add the quizzes, midterm and final with the % of the course each one counts for.' }),
      weightWarn, need, add));
  }
  // a second click within 4 s confirms removing a course that has marks
  let armed = null;
  function confirmRemove(c) {
    if (armed === c.id) return true;
    armed = c.id;
    setTimeout(() => { if (armed === c.id) { armed = null; render(); } }, 4000);
    const b = document.querySelector(`[data-course="${c.id}"] header .icon-btn`);
    if (b) { b.textContent = 'Remove?'; b.classList.add('arm'); }
    return false;
  }

  function render() {
    renderGpa();
    const list = $('#course-list-grades');
    list.replaceChildren(...(data.courses.length ? data.courses.map(courseCard) : [el('div', { class: 'empty' }, el('strong', { text: 'No courses yet' }), el('span', { text: 'Add one above to track your marks and GPA.' }))]));
  }

  /* ---------- attendance ---------- */
  const keyOf = (ev) => `${ev.short || ev.name}|${ev.start_time}`;
  async function renderAttendance() {
    const now = Math.floor(Date.now() / 1000);
    const evs = await window.PixieEvents({ from: now - 21 * 86400, to: now }).catch(() => []);
    const classes = evs.filter((ev) => window.PixieKind(ev) === 'class' && ev.end_time <= now).sort((a, b) => b.start_time - a.start_time);
    const todo = classes.filter((ev) => !(keyOf(ev) in marks)).slice(0, 8);
    const day = (ts) => new Date(ts * 1000).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' });
    $('#att-todo').replaceChildren(...(todo.length ? todo.map((ev) => el('li', {},
      el('span', {}, el('b', { text: ev.short || ev.name }), ` ${ev.name !== (ev.short || ev.name) ? ev.name + ' · ' : ''}${day(ev.start_time)}`),
      el('span', { class: 'att-btns' },
        el('button', { class: 'btn', type: 'button', text: 'Attended', onclick: () => { marks[keyOf(ev)] = 1; saveMarks(); renderAttendance(); } }),
        el('button', { class: 'btn', type: 'button', text: 'Missed', onclick: () => { marks[keyOf(ev)] = 0; saveMarks(); renderAttendance(); } })))) :
      [el('li', { class: 'help', text: classes.length ? 'All caught up. Classes from the last 3 weeks show up here after they end.' : 'Your classes show up here after they end, so you can mark them.' })]));
    const sum = attendance(marks);
    $('#att-summary').replaceChildren(sum.length ? el('table', { class: 'grade-table att-table' },
      el('thead', {}, el('tr', {}, el('th', { text: 'Course' }), el('th', { text: 'Attended' }), el('th', { text: 'Missed' }), el('th', { text: 'Absence' }))),
      el('tbody', {}, ...sum.map((b) => {
        const state = b.share >= limit ? 'over' : b.share >= limit - 5 ? 'close' : '';
        return el('tr', { class: state },
          el('td', { text: b.course }), el('td', { text: b.attended }), el('td', { text: b.missed }),
          el('td', {}, `${fmt(b.share, 0)}%`, state ? el('span', { class: `att-flag ${state}`, text: state === 'over' ? 'Over the limit' : 'Close to the limit' }) : null));
      }))) : el('p', { class: 'help', text: 'Mark a few classes to see your absence rate per course.' }));
  }

  /* ---------- wiring ---------- */
  $('#course-add').addEventListener('submit', (e) => {
    e.preventDefault();
    const code = $('#course-code').value.trim().toUpperCase();
    if (!code) return;
    data.courses.push({ id: uid(), code, credits: num($('#course-credits').value) ?? 3, cw: num($('#course-cw').value), items: [] });
    $('#course-code').value = $('#course-cw').value = '';
    save(); render();
  });
  $('#absence-limit').addEventListener('change', (e) => { limit = +e.target.value; invoke('set_setting', { key: 'absence_limit', value: e.target.value }).catch(() => {}); renderAttendance(); });
  window.loadGrades = async () => {
    const [g, a, l] = await Promise.all(['grades_v1', 'attendance_v1', 'absence_limit'].map((key) => invoke('get_setting', { key }).catch(() => null)));
    try { data = g ? JSON.parse(g) : { courses: [] }; } catch { data = { courses: [] }; }
    try { marks = a ? JSON.parse(a) : {}; } catch { marks = {}; }
    limit = +(l || 25); $('#absence-limit').value = String(limit);
    render(); renderAttendance();
  };
})();
