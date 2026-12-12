'use strict';
// Quick add: turn "ECE212 quiz fri 2pm" into an event. Pure function, tested by `node src/quickadd.js`.
(() => {
  const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
  const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  const pad = (n) => String(n).padStart(2, '0');
  const day0 = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());

  function parse(text, now = new Date()) {
    let s = ` ${text.trim()} `;
    const take = (re) => { const m = s.match(re); if (m) s = s.replace(m[0], ' '); return m; };
    const out = { title: '', course: '', date: day0(now), start: null, end: null, deadline: false, allDay: false };

    // course code like ECE212 / ECE 212 / mth214
    const c = take(/\s([A-Za-z]{3,4})\s?(\d{3})(?=\s)/);
    if (c) out.course = (c[1] + c[2]).toUpperCase();

    // deadline words
    if (take(/\s(due|deadline|submit(?:ting)?|hand in)(?=\s)/i)) out.deadline = true;

    // date
    const today = day0(now);
    const add = (n) => new Date(today.getFullYear(), today.getMonth(), today.getDate() + n);
    let m;
    if ((m = take(/\s(today|tonight)(?=\s)/i))) out.date = today;
    else if ((m = take(/\s(tomorrow|tmrw?|tmr)(?=\s)/i))) out.date = add(1);
    else if ((m = take(/\sin\s(\d{1,2})\s?days?(?=\s)/i))) out.date = add(+m[1]);
    else if ((m = take(/\s(next\s)?(sun|mon|tue|wed|thu|fri|sat)[a-z]*(?=\s)/i))) {
      const want = DAYS.indexOf(m[2].toLowerCase());
      let diff = (want - today.getDay() + 7) % 7;
      if (diff === 0) diff = 7; // "fri" said on a Friday means next Friday
      if (m[1] && diff < 7) diff += 7;
      out.date = add(diff);
    } else if ((m = take(/\s(\d{1,2})[/.](\d{1,2})(?:[/.](\d{2,4}))?(?=\s)/))) {
      let y = m[3] ? +m[3] : today.getFullYear();
      if (y < 100) y += 2000;
      out.date = new Date(y, +m[2] - 1, +m[1]); // day first, as written in Egypt
      if (!m[3] && out.date < today) out.date.setFullYear(y + 1);
    } else if ((m = take(/\s(\d{1,2})(?:st|nd|rd|th)?\s(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*(?=\s)/i))
      || (m = take(/\s(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s(\d{1,2})(?:st|nd|rd|th)?(?=\s)/i))) {
      const [d, mon] = /\d/.test(m[1]) ? [+m[1], m[2]] : [+m[2], m[1]];
      out.date = new Date(today.getFullYear(), MONTHS.indexOf(mon.toLowerCase()), d);
      if (out.date < today) out.date.setFullYear(today.getFullYear() + 1);
    }

    // time or time range: 2pm, 14:00, 2:30pm, 2-4pm, 10:30-12:30
    // a bare number ("assignment 3") is not a time: only accept ones with ":", am/pm, a range or "at"
    const timeRe = /\s(?:at\s|from\s|by\s)?(\d{1,2})(?::(\d{2}))?\s?(am|pm)?(?:\s?(?:-|–|to)\s?(\d{1,2})(?::(\d{2}))?\s?(am|pm)?)?(?=\s)/gi;
    const t = [...s.matchAll(timeRe)].find((x) => x[2] || x[3] || x[4] || /(at|from|by)\s/i.test(x[0]));
    if (t) s = s.replace(t[0], ' ');
    if (t) {
      const hr = (h, ap, other) => {
        h = +h;
        ap = (ap || other || '').toLowerCase();
        if (ap === 'pm' && h < 12) h += 12;
        if (ap === 'am' && h === 12) h = 0;
        if (!ap && h >= 1 && h <= 7) h += 12; // "class at 3" means 3 pm
        return h;
      };
      out.start = `${pad(hr(t[1], t[3], t[6]))}:${t[2] || '00'}`;
      if (t[4]) out.end = `${pad(hr(t[4], t[6], t[3]))}:${t[5] || '00'}`;
    }
    if (!out.start) {
      if (out.deadline) out.start = '23:59';
      else out.allDay = true;
    }
    if (out.deadline) out.end = null;

    // what's left is the title
    const title = s.replace(/\s(on|at|for|the|by)(?=\s)/gi, ' ').replace(/\s+/g, ' ').trim();
    out.title = title ? title[0].toUpperCase() + title.slice(1) : out.course ? `${out.course}${out.deadline ? ' deadline' : ''}` : '';
    return out;
  }

  if (typeof window !== 'undefined') window.QuickAdd = { parse };
  if (typeof module !== 'undefined' && require.main === module) {
    // self-check: node src/quickadd.js
    const assert = require('assert');
    const now = new Date(2026, 10, 30, 10, 0); // Mon 30 Nov 2026
    const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    let r = parse('ECE212 quiz fri 2pm', now);
    assert.deepStrictEqual([r.course, r.title, iso(r.date), r.start, r.end, r.deadline], ['ECE212', 'Quiz', '2026-12-04', '14:00', null, false]);
    r = parse('MTH214 assignment 3 due tomorrow 11:59pm', now);
    assert.deepStrictEqual([r.course, r.title, iso(r.date), r.start, r.deadline], ['MTH214', 'Assignment 3', '2026-12-01', '23:59', true]);
    r = parse('study group thursday 3-5', now);
    assert.deepStrictEqual([r.title, iso(r.date), r.start, r.end], ['Study group', '2026-12-03', '15:00', '17:00']);
    r = parse('ece 211 lab 15/12 10:30-12:30', now);
    assert.deepStrictEqual([r.course, r.title, iso(r.date), r.start, r.end], ['ECE211', 'Lab', '2026-12-15', '10:30', '12:30']);
    r = parse('dentist dec 20', now);
    assert.deepStrictEqual([r.title, iso(r.date), r.allDay], ['Dentist', '2026-12-20', true]);
    r = parse('phy112 report due mon', now);
    assert.deepStrictEqual([r.title, iso(r.date), r.start, r.deadline], ['Report', '2026-12-07', '23:59', true]);
    console.log('quickadd: all checks passed');
  }
})();
