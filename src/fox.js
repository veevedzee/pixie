'use strict';
// Fox mode: pixel-art foxes all over Pixie. Sprites are drawn from shapes on a grid,
// outlined automatically, and turned into data: URLs (allowed by the CSP's img-src).
(() => {
  const { invoke } = window.__TAURI__.core;
  const root = document.documentElement;
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* ---------- sprite engine ---------- */
  const PAL = { O: '#ea580c', L: '#fb923c', D: '#9a3412', W: '#faf5f0', K: '#1c0e08', P: '#3c1e14', R: '#f472b6', Y: '#fde047', B: '#7dd3fc' };

  function sprite(w, h, draw, { outline = true } = {}) {
    const g = Array.from({ length: h }, () => Array(w).fill('.'));
    const inb = (x, y) => x >= 0 && y >= 0 && x < w && y < h;
    const api = {
      get: (x, y) => (inb(x, y) ? g[y][x] : '.'),
      put: (x, y, c) => { if (inb(x, y)) g[y][x] = c; },
      ell(cx, cy, rx, ry, c, where = () => true) {
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++)
          if (((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1 && where(x, y)) g[y][x] = c;
      },
      tri(a, b, c, col) {
        const side = (p, q, r) => (p[0] - r[0]) * (q[1] - r[1]) - (q[0] - r[0]) * (p[1] - r[1]);
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
          const p = [x + 0.5, y + 0.5];
          const d1 = side(p, a, b), d2 = side(p, b, c), d3 = side(p, c, a);
          if (!((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0))) g[y][x] = col;
        }
      },
      line(x0, y0, x1, y1, c, t = 2) {
        const n = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)) * 2 || 1;
        for (let i = 0; i <= n; i++) {
          const x = Math.round(x0 + ((x1 - x0) * i) / n), y = Math.round(y0 + ((y1 - y0) * i) / n);
          for (let dx = 0; dx < t; dx++) api.put(x + dx, y, c);
        }
      },
    };
    draw(api);
    if (outline) {
      const filled = g.map((r) => r.map((c) => c !== '.'));
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++)
        if (g[y][x] === '.' && [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dy]) => filled[y + dy]?.[x + dx])) g[y][x] = 'K';
    }
    return { w, h, g };
  }

  function rows(lines) {
    return { w: lines[0].length, h: lines.length, g: lines.map((l) => [...l]) };
  }

  function url(s, scale = 4, { flip = false, alpha = 1 } = {}) {
    const c = document.createElement('canvas');
    c.width = s.w * scale; c.height = s.h * scale;
    const x = c.getContext('2d');
    x.globalAlpha = alpha;
    for (let y = 0; y < s.h; y++) for (let i = 0; i < s.w; i++) {
      const ch = s.g[y][flip ? s.w - 1 - i : i];
      if (ch === '.') continue;
      x.fillStyle = PAL[ch];
      x.fillRect(i * scale, y * scale, scale, scale);
    }
    return c.toDataURL();
  }

  /* ---------- the foxes ---------- */
  // The app icon fox: sitting, looking right (same shapes as docs/fox.py).
  const sit = (blink = false, wag = 0, prop = '') => sprite(32, 32, ({ ell, tri, put, get }) => {
    ell(11 + wag, 26, 9, 3.6, 'O');
    ell(11 + wag, 25, 8, 2.2, 'L', (x, y) => y <= 24);
    ell(3.5 + wag, 26, 2.6, 3.0, 'W');
    ell(15, 19, 6, 8.5, 'O');
    ell(11.5, 19, 2.5, 7, 'D', (x) => x <= 11);
    ell(19.5, 18, 2.6, 5.5, 'W', (x, y) => get(x, y) !== '.');
    for (const x of [17, 18, 20, 21]) for (let y = 22; y < 29; y++) put(x, y, y >= 27 ? 'P' : 'O');
    ell(11 + wag, 27, 9, 2.2, 'O', (x) => x <= 16);
    ell(3.5 + wag, 26.5, 2.6, 2.6, 'W');
    tri([14.8, 8], [18.4, 6], [15.6, 2.2], 'O');
    tri([15.8, 7.2], [17.6, 6.2], [16, 3.8], 'D');
    tri([18.6, 6], [22.8, 6.8], [21.2, 1.8], 'O');
    tri([19.8, 6.2], [21.9, 6.5], [21, 3.6], 'D');
    ell(19.5, 10, 5.4, 4.8, 'O');
    ell(18.5, 7.6, 3.2, 1.3, 'L');
    tri([22.5, 8.5], [22.5, 13.5], [29.5, 11.5], 'O');
    tri([20, 11.5], [22.5, 14.5], [29.5, 11.8], 'W');
    ell(19.5, 13, 3.2, 1.7, 'W', (x, y) => get(x, y) !== '.' && x >= 17);
    if (blink) { put(22, 10, 'K'); put(23, 10, 'K'); }
    else { put(22, 9, 'K'); put(23, 9, 'K'); put(22, 10, 'K'); put(23, 10, 'W'); }
    put(29, 11, 'K');
    ell(21.5, 12, 1, 0.6, 'R'); // blush
    const box = (x0, y0, x1, y1, c) => { for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) put(x, y, c); };
    if (prop === 'book') { // open book held at the chest
      box(15, 17, 24, 22, 'B'); box(16, 18, 19, 21, 'W'); box(20, 18, 23, 21, 'W'); box(19, 17, 20, 22, 'D');
      for (const y of [19, 20]) { put(17, y, 'K'); put(21, y, 'K'); put(22, y, 'K'); }
    }
    if (prop === 'mail') { // envelope with a heart seal
      box(15, 16, 25, 22, 'W');
      for (let i = 0; i <= 5; i++) { put(15 + i, 16 + i * 0.6 | 0, 'K'); put(25 - i, 16 + i * 0.6 | 0, 'K'); }
      put(20, 20, 'R'); put(19, 19, 'R'); put(21, 19, 'R');
    }
    if (prop === 'cap') { // graduation cap
      box(14, 3, 25, 4, 'K'); box(17, 5, 22, 6, 'K'); put(25, 5, 'Y'); put(25, 6, 'Y'); put(25, 7, 'Y');
    }
  });

  // Running fox, two frames, facing right.
  const run = (f) => sprite(30, 16, ({ ell, tri, put, line, get }) => {
    ell(5, f ? 6 : 7, 5, 2.4, 'O');
    ell(1.6, f ? 5.6 : 6.8, 1.8, 1.7, 'W');
    ell(13, 8, 7, 3.4, 'O');
    ell(12, 6.2, 5, 1.2, 'L');
    ell(14, 10, 5, 1.3, 'W', (x, y) => get(x, y) !== '.');
    if (f) { line(18, 10, 22, 13, 'O'); line(8, 10, 4, 13, 'O'); put(23, 13, 'P'); put(4, 13, 'P'); }
    else { line(16, 10, 16, 13, 'O'); line(10, 10, 11, 13, 'O'); put(16, 13, 'P'); put(17, 13, 'P'); put(11, 13, 'P'); put(12, 13, 'P'); }
    ell(21, 6, 3.6, 3.2, 'O');
    tri([23, 4.5], [23, 8.5], [28, 7], 'O');
    tri([21, 7.5], [23, 9], [28, 7.3], 'W');
    tri([18.6, 4], [22, 3.4], [19.6, 0.4], 'O');
    tri([19.4, 3.6], [21, 3.4], [19.8, 1.8], 'D');
    put(23, 5, 'K'); put(28, 7, 'K');
  });

  // Curled-up sleeping fox.
  const sleep = sprite(26, 13, ({ ell, tri, put, get }) => {
    ell(12, 8, 9, 4.2, 'O');
    ell(10, 5.2, 6, 1.3, 'L');
    ell(7, 8, 3, 3, 'D', (x, y) => get(x, y) === 'O' && x < 7);
    tri([16, 5], [19.5, 5.2], [18, 1.4], 'O');
    tri([16.9, 4.9], [18.8, 5], [18, 2.8], 'D');
    ell(18, 7.5, 3.6, 2.8, 'O');
    ell(11, 10.4, 9, 2, 'O');
    ell(20, 10.2, 2.6, 1.8, 'W');
    put(18, 7, 'K'); put(19, 7, 'K');
  });

  // Peeking head (front-facing).
  const head = rows([
    '................',
    '..K..........K..',
    '..KOK......KOK..',
    '..KDOK....KODK..',
    '..KDOOKKKKOODK..',
    '..KOOLOOOOLOOK..',
    '.KOOOOOOOOOOOOK.',
    '.KOOKWOOOOKWOOK.',
    'KOOOKKOOOOKKOOOK',
    'KOWOOOOOOOOOOWOK',
    'KWWWOOOOOOOOWWWK',
    '.KWWWWWWWWWWWWK.',
    '..KWWWWKKWWWWK..',
    '...KWWWWWWWWK...',
    '....KKWWWWKK....',
    '......KKKK......',
  ]);

  const paw = rows(['D.D.D', '.....', '.DDD.', 'DDDDD', '.DDD.']);
  const heart = rows(['.RR.RR.', 'RRRRRRR', 'RRRRRRR', '.RRRRR.', '..RRR..', '...R...']);
  const star = rows(['...Y...', '...Y...', '.YYYYY.', 'YYYYYYY', '.YYYYY.', '.YY.YY.', 'Y.....Y']);
  const z = rows(['BBBB', '..B.', '.B..', 'BBBB']);
  const leaves = [
    rows(['...DO', '..OOO', '.OOL.', 'OOO..', 'D....']),
    rows(['..L..', '.LOL.', 'LOOOL', '.OOO.', '..D..']),
    rows(['.YY..', 'YYOY.', '.YOYY', '..YD.', '...D.']),
  ];

  // Faint paw-print wallpaper tile: two prints offset diagonally.
  function pawTile() {
    const c = document.createElement('canvas');
    c.width = 160; c.height = 160;
    const x = c.getContext('2d');
    const img = new Image();
    return new Promise((res) => {
      img.onload = () => {
        x.globalAlpha = 0.07;
        x.imageSmoothingEnabled = false;
        x.save(); x.translate(30, 34); x.rotate(-0.35); x.drawImage(img, 0, 0, 20, 20); x.restore();
        x.save(); x.translate(104, 108); x.rotate(0.3); x.drawImage(img, 0, 0, 20, 20); x.restore();
        res(c.toDataURL());
      };
      img.src = url(paw, 4);
    });
  }

  /* ---------- build assets ---------- */
  // The mascot and runner, drawn above. Headphone frames are worn while music plays.
  const STYLES = {
    classic: {
      sit: url(sit(), 4), blink: url(sit(true), 4), wag: url(sit(false, -1), 4), ear: url(sit(), 4), sleep: url(sleep, 4),
      runR: [url(run(0), 3), url(run(1), 3)], runL: [url(run(0), 3, { flip: true }), url(run(1), 3, { flip: true })],
      phones: 'sprites/music/stage_open.png', phonesShut: 'sprites/music/stage_shut.png', logo: 'logo.png',
    },
  };
  const A = {
    ...STYLES.classic,
    run0: STYLES.classic.runR[0], head: url(head, 3), paw: url(paw, 4),
    heart: url(heart, 3), star: url(star, 3), z: url(z, 3),
    cursor: url(paw, 4),
    study: url(sit(false, 0, 'book'), 4), mail: url(sit(false, 0, 'mail'), 5), grad: url(sit(false, 0, 'cap'), 4),
    leaves: leaves.map((l) => url(l, 4)),
  };
  for (const st of Object.values(STYLES)) for (const src of [st.sit, st.sleep, st.phones, ...st.runR].filter(Boolean)) new Image().src = src;
  const setVar = (k, v) => root.style.setProperty(k, `url("${v}")`);
  setVar('--fox-sleep', A.sleep);
  setVar('--fox-head', A.head);
  setVar('--fox-run', A.run0);
  setVar('--fox-paw', A.paw);
  setVar('--fox-z', A.z);
  setVar('--fox-study', A.study);
  setVar('--fox-mail', A.mail);
  setVar('--fox-grad', A.grad);
  pawTile().then((t) => setVar('--fox-wallpaper', t));
  root.style.setProperty('--fox-cursor', `url("${A.cursor}") 10 10, pointer`);

  function applyStyle(name) {
    const st = STYLES[name] || STYLES.classic;
    Object.assign(A, st, { run0: st.runR[1] || st.runR[0] });
        setVar('--fox-sleep', A.sleep);
    setVar('--fox-run', A.run0);
    const logo = document.querySelector('.logo');
    if (logo) logo.src = st.logo;
    if (typeof mImg !== 'undefined') mImg.src = restFrame();
  }

  /* ---------- the mascot ---------- */
  const mascot = document.createElement('button');
  mascot.className = 'fox-mascot';
  mascot.setAttribute('aria-label', 'Pixie the fox. Click for a pep talk.');
  const mImg = document.createElement('img');
  mImg.src = A.sit; mImg.alt = '';
  mascot.append(mImg);
  document.querySelector('.rail').append(mascot);

  const bubble = document.createElement('div');
  bubble.className = 'fox-bubble';
  bubble.setAttribute('role', 'status');
  document.body.append(bubble);

  function lines() {
    const n = document.querySelectorAll('#upnext-list .upnext-item').length;
    const soon = document.querySelectorAll('#upnext-list .upnext-item.soon').length;
    const hr = new Date().getHours();
    const out = [
      "You've got this.",
      'One task at a time. I believe in you.',
      'Deadlines fear you.',
      'Drink some water. Foxes insist.',
      'Small steps still move you forward.',
      'Stretch break? Your back will thank you.',
      "I'm guarding your calendar.",
      'Engineers build things. You are building you.',
      '*happy fox noises*',
    ];
    if (n === 0) out.push('Nothing due this week. Nap time?');
    else out.push(`${n} deadline${n > 1 ? 's' : ''} this week. We'll get through ${n > 1 ? 'them' : 'it'}.`);
    if (soon) out.push(`${soon} thing${soon > 1 ? 's are' : ' is'} due within a day. Let's go!`);
    if (hr >= 0 && hr < 5) out.push("It's late. Sleep counts as studying too.");
    if (hr >= 5 && hr < 11) out.push('Good morning! Coffee first, then conquer.');
    return out;
  }

  let bubbleTimer = 0, lastLine = '';
  function say(text) {
    const r = mascot.getBoundingClientRect();
    bubble.textContent = text;
    bubble.style.left = `${r.right + 10}px`;
    bubble.style.top = `${Math.max(8, r.top - 6)}px`;
    bubble.classList.add('show');
    clearTimeout(bubbleTimer);
    bubbleTimer = setTimeout(() => bubble.classList.remove('show'), 4200);
  }

  function burst(x, y, kinds = [A.heart, A.paw, A.star]) {
    if (reduceMotion) return;
    for (let i = 0; i < 12; i++) {
      const p = document.createElement('img');
      p.src = kinds[i % kinds.length];
      p.className = 'fox-particle';
      p.alt = '';
      const ang = (Math.PI * 2 * i) / 12 + Math.random() * 0.4;
      const dist = 50 + Math.random() * 60;
      p.style.left = `${x}px`; p.style.top = `${y}px`;
      p.style.setProperty('--dx', `${Math.cos(ang) * dist}px`);
      p.style.setProperty('--dy', `${Math.sin(ang) * dist - 30}px`);
      p.style.setProperty('--rot', `${(Math.random() - 0.5) * 120}deg`);
      document.body.append(p);
      setTimeout(() => p.remove(), 1100);
    }
  }

  function hop() {
    mascot.classList.remove('hop'); void mascot.offsetWidth; mascot.classList.add('hop');
  }

  mascot.addEventListener('click', () => {
    if (night()) { awake = Date.now() + 60000; mImg.src = A.sit; mascot.classList.remove('asleep'); }
    const all = lines().filter((l) => l !== lastLine);
    lastLine = all[Math.floor(Math.random() * all.length)];
    say(lastLine);
    hop();
    const r = mascot.getBoundingClientRect();
    burst(r.left + r.width / 2, r.top + r.height / 3);
  });

  const night = () => { const hr = new Date().getHours(); return hr >= 23 || hr < 6; };
  let awake = 0;
  // Music: Pixie wears headphones while something plays (classic style; app.js calls window.pixieMusic).
  let music = false;
  window.pixieMusic = (on) => { if (music !== on) { music = on; mImg.src = restFrame(); } };
  const restFrame = () => (music && A.phones ? A.phones : night() && Date.now() > awake ? A.sleep : A.sit);
  mImg.src = restFrame();

  // Idle life: blink, wag (or snooze at night).
  setInterval(() => {
    if (!on() || document.hidden) return;
    if (restFrame() === A.sleep) { mImg.src = A.sleep; mascot.classList.add('asleep'); return; }
    if (music && A.phones) { mascot.classList.remove('asleep'); mImg.src = A.phonesShut; setTimeout(() => (mImg.src = restFrame()), 700); return; }
    mascot.classList.remove('asleep');
    const roll = Math.random();
    mImg.src = roll < 0.55 ? A.blink : roll < 0.85 ? A.wag : A.ear;
    setTimeout(() => (mImg.src = restFrame()), roll < 0.55 ? 160 : 450);
  }, 3500);

  /* ---------- the runner: a fox dashes across the bottom now and then ---------- */
  let running = false;
  function dash() {
    if (!on() || running || document.hidden || reduceMotion) return;
    running = true;
    const r = document.createElement('img');
    r.className = 'fox-runner';
    r.alt = '';
    const back = Math.random() < 0.35;
    const frames = back ? A.runL : A.runR;
    r.src = frames[0];
    if (back) r.classList.add('back');
    document.body.append(r);
    let f = 0;
    const t = setInterval(() => (r.src = frames[(f = (f + 1) % frames.length)]), 95);
    // leave paw prints behind
    const prints = setInterval(() => {
      if (root.dataset.foxpaws === '0') return;
      const b = r.getBoundingClientRect();
      const p = document.createElement('img');
      p.src = A.paw; p.alt = ''; p.className = 'fox-print';
      p.style.left = `${b.left + b.width / 2}px`; p.style.top = `${b.bottom - 10}px`;
      document.body.append(p);
      setTimeout(() => p.remove(), 2200);
    }, 260);
    r.addEventListener('animationend', () => { clearInterval(t); clearInterval(prints); r.remove(); running = false; });
  }
  setInterval(() => { if (Math.random() < 0.5) dash(); }, 40000);

  /* ---------- autumn leaves drifting down now and then ---------- */
  const leavesOn = () => root.dataset.foxleaves !== '0';
  function leafFall(n = 5) {
    if (!on() || !leavesOn() || document.hidden || reduceMotion) return;
    // While Pixie sits unseen behind other windows, leaves never finish falling (nothing is
    // drawn) and would pile up, then all drop at once when you come back. Cap them.
    if (document.querySelectorAll('.fox-leaf').length >= 12 || !document.hasFocus()) return;
    for (let i = 0; i < n; i++) {
      const l = document.createElement('img');
      l.src = A.leaves[i % A.leaves.length]; l.alt = ''; l.className = 'fox-leaf';
      l.style.left = `${Math.random() * 100}vw`;
      l.style.animationDuration = `${7 + Math.random() * 5}s`;
      l.style.animationDelay = `${Math.random() * 3}s`;
      l.style.setProperty('--sway', `${(Math.random() - 0.5) * 160}px`);
      document.body.append(l);
      l.addEventListener('animationend', () => l.remove());
    }
  }
  setInterval(() => leafFall(4 + Math.floor(Math.random() * 4)), 30000);

  /* ---------- cheer when you save or finish things ---------- */
  document.addEventListener('pixie:saved', () => {
    if (!on()) return;
    hop();
    const r = mascot.getBoundingClientRect();
    burst(r.left + r.width / 2, r.top + r.height / 3, [A.star, A.heart]);
    say(['Nice! Added.', 'Saved. Good fox.', 'On the calendar!', 'Done and done.'][Math.floor(Math.random() * 4)]);
  });

  /* ---------- toggle ---------- */
  const on = () => root.dataset.fox === '1';
  function setFox(v, greet) {
    root.dataset.fox = v ? '1' : '0';
    const box = document.getElementById('fox-mode');
    if (box) box.checked = v;
    if (v && greet) {
      setTimeout(() => { say('Hi! I\'m Pixie. Click me anytime.'); dash(); leafFall(6); }, 300);
    }
  }
  invoke('get_setting', { key: 'fox_mode' }).then((v) => setFox(v === '1', false)).catch(() => {});
  applyStyle('classic');
  for (const [id, key, attr] of [['fox-cursor', 'fox_cursor', 'foxcursor'], ['fox-leaves', 'fox_leaves', 'foxleaves'], ['fox-paws', 'fox_paws', 'foxpaws']]) {
    const box = document.getElementById(id);
    invoke('get_setting', { key }).then((v) => { root.dataset[attr] = v === '0' ? '0' : '1'; box.checked = v !== '0'; }).catch(() => {});
    box.addEventListener('change', (e) => {
      root.dataset[attr] = e.target.checked ? '1' : '0';
      invoke('set_setting', { key, value: e.target.checked ? '1' : '0' }).catch(() => {});
      if (attr === 'foxleaves' && e.target.checked) leafFall(8);
    });
  }
  document.getElementById('fox-mode')?.addEventListener('change', (e) => {
    setFox(e.target.checked, true);
    invoke('set_setting', { key: 'fox_mode', value: e.target.checked ? '1' : '0' }).catch(() => {});
  });
  // Secret: type "fox" anywhere (outside inputs) to summon a runner.
  let typed = '';
  document.addEventListener('keydown', (e) => {
    if (e.target.closest('input, textarea, select')) return;
    typed = (typed + e.key.toLowerCase()).slice(-3);
    if (typed === 'fox') { if (!on()) setFox(true, true); else dash(); }
  });
})();
