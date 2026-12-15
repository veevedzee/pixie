'use strict';
// Desktop pets (Shimeji-style): tiny foxes that wander, sit, sleep, read, roll, jump onto panels,
// can be picked up and thrown, and study with you while the Focus timer runs.
// Used by the main window (app.js) and the mini player (mini.js). Sprites: docs/pets.py.
(() => {
  const M = window.PET_META;
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const FPS = { idle: 2, walk: 8, run: 12, sit: 1.5, sleep: 1, rest: 1, read: 0.8, study: 2.5, coffee: 1.2, jump: 6, dangle: 5, roll: 10, dance: 4, wave: 4, sneeze: 2, stretch: 1.2 };
  const FEET = M.feet ?? 30; // sprite row where the paws touch the ground
  const ROWS = Object.keys(M.anims).length;
  const rand = (a, b) => a + Math.random() * (b - a);
  const pick = (weights) => {
    const tot = Object.values(weights).reduce((a, b) => a + b, 0);
    let r = Math.random() * tot;
    for (const [k, w] of Object.entries(weights)) if ((r -= w) <= 0) return k;
    return 'idle';
  };

  /**
   * opts: { scale, chars, activity: 'calm'|'normal'|'goofy', bounds(): {w,h},
   *         floor(): y, platforms(): [{x0,x1,y}], focus(): 'study'|'break'|null, maxPets }
   */
  function World(host, opts) {
    const pets = [];
    let raf = 0, last = 0, platCache = [], platAt = 0;
    const s = () => opts.scale;
    // the Size setting means the same on-screen size whatever the sprite resolution (32 px per step)
    const size = () => 32 * s();

    function make(char, x) {
      const el = document.createElement('div');
      el.className = 'pet';
      el.setAttribute('role', 'img');
      el.setAttribute('aria-label', `${char[0].toUpperCase() + char.slice(1)} the fox`);
      el.style.backgroundImage = `url("sprites/pets/${char}.png")`;
      host.append(el);
      const p = { el, char, x, y: -size(), vx: 0, vy: 0, face: Math.random() < 0.5 ? 1 : -1, anim: 'jump', frame: 0, ft: 0,
        state: 'fall', until: 0, target: null, grounded: false, drag: null };
      el.addEventListener('pointerdown', (e) => grab(p, e));
      pets.push(p);
      return p;
    }

    function setAnim(p, a) { if (p.anim !== a) { p.anim = a; p.frame = 0; p.ft = 0; } }

    function groundAt(p) {
      // highest surface under the pet's centre that is at or below its feet
      let best = opts.floor();
      for (const pl of platCache) if (p.x >= pl.x0 && p.x <= pl.x1 && pl.y >= p.y - 2 && pl.y < best) best = pl.y;
      return best;
    }

    /* ---------- behaviour ---------- */
    function decide(p, now) {
      const phase = opts.focus?.();
      if (phase === 'study') return start(p, 'study', now, 30000);
      if (phase === 'break') return start(p, pick({ coffee: 3, rest: 2, sit: 1, stretch: 1 }), now, rand(6000, 12000));
      // moods from your day: lots due soon, everything done, a study streak, or very late
      const mood = opts.mood;
      if (mood && Math.random() < 0.6) {
        const m = {
          worried: { run: 4, walk: 3, read: 3, study: 2 },
          party: { dance: 4, roll: 3, jump: 3, wave: 2 },
          proud: { wave: 2, dance: 2, stretch: 2, sit: 2 },
          sleepy: { sleep: 6, rest: 3, stretch: 1 },
        }[mood];
        if (m) {
          const st = pick(m);
          emote(p, { worried: '!!', party: 'yay', proud: 'streak!', sleepy: 'zz' }[mood]);
          return start(p, st, now, st === 'sleep' ? rand(20000, 50000) : rand(2500, 6000));
        }
      }
      const w = {
        calm: { idle: 3, walk: 3, sit: 4, sleep: 3, rest: 3, read: 2, run: 0.5, jump: 0.5, stretch: 1, coffee: 1, roll: 0.2, dance: 0.2, wave: 0.5, sneeze: 0.3 },
        normal: { idle: 2, walk: 5, sit: 3, sleep: 1.5, rest: 1.5, read: 1.5, run: 1.5, jump: 2, stretch: 1, coffee: 1, roll: 0.8, dance: 0.8, wave: 1, sneeze: 0.6 },
        goofy: { idle: 1, walk: 4, sit: 1, sleep: 0.5, rest: 0.5, read: 0.7, run: 3, jump: 3, stretch: 0.6, coffee: 0.6, roll: 2.5, dance: 2.5, wave: 2, sneeze: 1.5 },
      }[opts.activity] || {};
      const st = pick(w);
      const dur = { idle: rand(2000, 5000), sit: rand(5000, 12000), sleep: rand(15000, 40000), rest: rand(8000, 18000), read: rand(10000, 25000),
        stretch: 2400, coffee: rand(6000, 12000), roll: 1600, dance: rand(2500, 5000), wave: 2000, sneeze: 1500 }[st];
      start(p, st, now, dur);
    }

    function emote(p, text) {
      const b = document.createElement('div');
      b.className = 'pet-emote';
      b.textContent = text;
      host.append(b);
      const place = () => { b.style.transform = `translate(${Math.round(p.x - b.offsetWidth / 2)}px, ${Math.round(p.y - size() - 6)}px)`; };
      place();
      const t = setInterval(place, 50);
      setTimeout(() => { clearInterval(t); b.remove(); }, 2200);
    }

    function start(p, st, now, dur = 3000) {
      p.state = st; p.until = now + dur; p.vx = 0;
      const { w } = opts.bounds();
      if (st === 'walk' || st === 'run') {
        p.target = Math.max(size() / 2, Math.min(w - size() / 2, p.x + rand(-1, 1) * w * (st === 'run' ? 0.6 : 0.3)));
        p.face = p.target > p.x ? 1 : -1;
        setAnim(p, st);
      } else if (st === 'jump') {
        // hop onto a nearby panel if there is one, otherwise just a hop
        const up = platCache.filter((pl) => pl.y < p.y - 10 && pl.y > p.y - size() * 4 && Math.abs((pl.x0 + pl.x1) / 2 - p.x) < size() * 8);
        const t = up.length ? up[Math.floor(Math.random() * up.length)] : null;
        const tx = t ? rand(t.x0 + size() / 2, t.x1 - size() / 2) : p.x + rand(-1, 1) * size() * 2;
        const rise = t ? p.y - t.y + size() * 0.8 : size() * 1.2;
        p.vy = -Math.sqrt(2 * 900 * s() * rise);
        p.vx = (tx - p.x) / ((-p.vy / (900 * s())) * 2);
        p.face = p.vx >= 0 ? 1 : -1;
        p.grounded = false; p.state = 'air';
        setAnim(p, 'jump');
      } else if (st === 'roll') {
        p.vx = p.face * 60 * s();
        setAnim(p, 'roll');
      } else setAnim(p, st);
    }

    /* ---------- dragging ---------- */
    function grab(p, e) {
      if (e.button !== 0) return;
      e.preventDefault();
      p.el.setPointerCapture(e.pointerId);
      const hist = [];
      const r = host.getBoundingClientRect();
      p.drag = { moved: false };
      p.state = 'drag'; setAnim(p, 'dangle');
      if (idleTimer) { clearTimeout(idleTimer); idleTimer = 0; raf = requestAnimationFrame(step); }
      const move = (m) => {
        p.drag.moved = true;
        p.x = m.clientX - r.left;
        p.y = m.clientY - r.top + size() * 0.75; // held by the scruff
        hist.push([m.clientX, m.clientY, performance.now()]);
        if (hist.length > 5) hist.shift();
      };
      const up = () => {
        p.el.removeEventListener('pointermove', move);
        p.el.removeEventListener('pointerup', up);
        p.el.removeEventListener('pointercancel', up);
        const wasDrag = p.drag.moved;
        p.drag = null;
        if (!wasDrag) { start(p, Math.random() < 0.5 ? 'wave' : 'jump', performance.now(), 2000); return; } // a click: say hi
        if (hist.length > 1) {
          const [a, b] = [hist[0], hist[hist.length - 1]];
          const dt = Math.max(16, b[2] - a[2]) / 1000;
          p.vx = Math.max(-900, Math.min(900, (b[0] - a[0]) / dt));
          p.vy = Math.max(-900, Math.min(900, (b[1] - a[1]) / dt));
        }
        p.grounded = false; p.state = 'air'; setAnim(p, 'jump'); p.frame = 2;
      };
      p.el.addEventListener('pointermove', move);
      p.el.addEventListener('pointerup', up);
      p.el.addEventListener('pointercancel', up);
    }

    /* ---------- simulation ---------- */
    // ~30 fps while a fox is moving (every frame while dragged), sprite speed (~8/s) otherwise,
    // so foxes sitting, sleeping or reading cost next to nothing.
    const MOVING = new Set(['walk', 'run', 'air', 'fall', 'roll', 'drag']);
    let idleTimer = 0;
    function schedule() {
      if (pets.some((p) => p.state === 'drag')) raf = requestAnimationFrame(step); // follow the cursor smoothly
      else if (pets.some((p) => MOVING.has(p.state))) idleTimer = setTimeout(() => { idleTimer = 0; raf = requestAnimationFrame(step); }, 33); // ~30 fps is plenty for pixel art
      else idleTimer = setTimeout(() => { idleTimer = 0; raf = requestAnimationFrame(step); }, 120);
    }
    function step(now) {
      raf = 0;
      if (document.hidden) { last = now; idleTimer = setTimeout(() => { idleTimer = 0; raf = requestAnimationFrame(step); }, 1000); return; }
      const real = Math.min(0.5, (now - (last || now)) / 1000); // for animation timing
      const dt = Math.min(0.05, real); // for physics (stable steps)
      last = now;
      if (now - platAt > 800) { platCache = opts.platforms?.() || []; platAt = now; }
      const { w } = opts.bounds();
      const g = 900 * s();
      for (const p of pets) {
        if (p.state !== 'drag') {
          const ground = groundAt(p);
          if (p.state === 'air' || p.state === 'fall' || p.y < ground - 0.5) {
            p.vy += g * dt;
            p.x += p.vx * dt; p.y += p.vy * dt;
            if (p.x < size() / 2 || p.x > w - size() / 2) { p.vx *= -0.5; p.x = Math.max(size() / 2, Math.min(w - size() / 2, p.x)); p.face = p.vx >= 0 ? 1 : -1; }
            if (p.vy > 0) setAnim(p, 'jump'), (p.frame = 2);
            const gr = groundAt(p);
            if (p.y >= gr && p.vy >= 0) {
              const hard = p.vy > 700 * s();
              p.y = gr; p.vy = 0; p.vx = 0; p.grounded = true;
              start(p, hard ? 'sit' : 'idle', now, hard ? 2500 : rand(800, 2000));
              if (hard) setAnim(p, 'sneeze'); // a dizzy landing
            }
          } else {
            p.y = ground;
            if (p.state === 'walk' || p.state === 'run') {
              const v = (p.state === 'run' ? 75 : 26) * s();
              p.x += p.face * v * dt;
              const off = !platCache.some((pl) => Math.abs(pl.y - p.y) < 1 && p.x >= pl.x0 && p.x <= pl.x1) && Math.abs(p.y - opts.floor()) > 1;
              if ((p.face > 0 ? p.x >= p.target : p.x <= p.target) || p.x < size() / 2 || p.x > w - size() / 2) start(p, 'idle', now, rand(1000, 3000));
              else if (off) { p.state = 'fall'; p.vx = p.face * v; } // walked off a panel's edge
            } else if (p.state === 'roll') {
              p.x += p.vx * dt;
              if (p.x < size() / 2 || p.x > w - size() / 2) { p.vx = -p.vx; p.face = -p.face; }
              if (now > p.until) start(p, 'sit', now, 2000);
            } else if (now > p.until) decide(p, now);
            // focus changes take effect right away
            const ph = opts.focus?.();
            if (ph === 'study' && p.state !== 'study' && p.state !== 'walk') start(p, 'study', now, 30000);
            if (ph !== 'study' && p.state === 'study') decide(p, now);
          }
        }
        // animate + draw
        const meta = M.anims[p.anim];
        p.ft += real * (FPS[p.anim] || 2) * (reduceMotion ? 0.3 : 1);
        if (p.ft >= 1) { p.ft = 0; p.frame = (p.frame + 1) % meta.frames; if (p.anim === 'jump' && p.frame === 0 && p.state === 'air') p.frame = 2; }
        // write to the DOM only what changed (most ticks change nothing)
        const sz = size();
        const look = `${sz}|${p.frame}|${meta.row}`;
        if (p.look !== look) {
          p.look = look;
          p.el.style.width = p.el.style.height = `${sz}px`;
          p.el.style.backgroundSize = `${4 * sz}px ${ROWS * sz}px`;
          p.el.style.backgroundPosition = `${-p.frame * sz}px ${-meta.row * sz}px`;
        }
        const tf = `translate(${Math.round(p.x - sz / 2)}px, ${Math.round(p.y - (FEET / M.cell) * sz)}px) scaleX(${p.face})`;
        if (p.tf !== tf) { p.tf = tf; p.el.style.transform = tf; }
      }
      schedule();
    }

    function setPets(chars) {
      for (const p of pets.splice(0)) p.el.remove();
      const { w } = opts.bounds();
      chars.slice(0, opts.maxPets || 5).forEach((c, i) => make(c, ((i + 1) * w) / (chars.length + 1)));
    }

    return {
      start() { if (!raf && !idleTimer) { last = 0; raf = requestAnimationFrame(step); } },
      stop() { cancelAnimationFrame(raf); clearTimeout(idleTimer); raf = idleTimer = 0; },
      setPets,
      update(o) { Object.assign(opts, o); },
      clear() { for (const p of pets.splice(0)) p.el.remove(); },
    };
  }

  window.Pets = { World };
})();
