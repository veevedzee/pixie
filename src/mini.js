'use strict';
// The mini player window. Its skin is drawn pixel by pixel from a theme (ear/tail shapes) and two
// colours the user picks (body and accent); shades are derived from those colours.
const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;
const W = 170, H = 54;
const cv = document.getElementById('c'), ctx = cv.getContext('2d');
const root = document.getElementById('mini');
const st = { s: 2, theme: 'fox', body: '#201c1a', accent: '#e66e28', stage: 'pixie', desktop: false };
const play = { now: null, cover: null, coverKey: '', lastSeen: 0 };
let skin = null; // offscreen canvas with the static skin

/* ---------- colour helpers ---------- */
const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const css = ([r, g, b]) => `rgb(${r},${g},${b})`;
const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));
const lighten = (c, t) => mix(c, [255, 255, 255], t);
const darken = (c, t) => mix(c, [0, 0, 0], t);
const CREAM = [236, 228, 218];

/* ---------- skin ---------- */
function drawSkin() {
  const g = Array.from({ length: H }, () => Array(W).fill(null));
  const put = (x, y, c) => { x |= 0; y |= 0; if (x >= 0 && y >= 0 && x < W && y < H) g[y][x] = c; };
  const each = (test, col) => { for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (test(x + 0.5, y + 0.5)) g[y][x] = typeof col === 'function' ? col(x + 0.5, y + 0.5) : col; };
  const rrect = (x0, y0, x1, y1, r, col) => each((x, y) => {
    if (x < x0 || x > x1 || y < y0 || y > y1) return false;
    const cx = Math.min(Math.max(x, x0 + r), x1 - r), cy = Math.min(Math.max(y, y0 + r), y1 - r);
    return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
  }, col);
  const poly = (pts, col) => each((x, y) => {
    let c = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const [xi, yi] = pts[i], [xj, yj] = pts[j];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
    }
    return c;
  }, col);
  const ell = (cx, cy, rx, ry, col) => each((x, y) => ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1, col);

  const B = rgb(st.body), A = rgb(st.accent);
  const bodyTop = lighten(B, 0.12), bodyMid = lighten(B, 0.05), edge = lighten(B, 0.22), deep = darken(B, 0.35), line = darken(B, 0.5);
  const earOut = lighten(B, 0.1), earShade = lighten(B, 0.04), earIn = darken(A, 0.3), aLight = lighten(A, 0.25);

  // ears (behind the body)
  const t = st.theme;
  if (t === 'fox' || t === 'ninetails') for (const ex of [12, 26]) {
    poly([[ex - 6, 10], [ex - 1, 1], [ex + 5, 10]], (x) => (x < ex - 1 ? earOut : earShade));
    poly([[ex - 3, 9.5], [ex - 1, 5], [ex + 2, 9.5]], earIn);
  }
  if (t === 'fennec') for (const ex of [13, 32]) {
    poly([[ex - 8, 10], [ex - 2, -1], [ex + 7, 10]], (x) => (x < ex - 2 ? earOut : earShade));
    poly([[ex - 4, 9.5], [ex - 2, 3], [ex + 3, 9.5]], earIn);
  }
  if (t === 'kit') for (const ex of [13, 29]) { ell(ex, 9, 5, 5, earOut); ell(ex, 9, 2.6, 2.6, earIn); }

  // body
  rrect(1, 8, 168, 53, 6, (x, y) => (y < 10 ? bodyTop : y < 22 ? bodyMid : B));
  if (t === 'minimal') for (let x = 10; x < 70; x++) put(x, 9, A);
  // stage
  rrect(5, 12, 40, 49, 4, edge);
  rrect(6, 13, 39, 48, 3, deep);
  // tail stripe(s) along the bottom
  const stripe = (y, len, thick) => {
    for (let x = 163; x > 163 - len; x--) {
      const k = (163 - x) / len;
      const c = k < 0.08 ? CREAM : k < 0.22 ? aLight : A;
      put(x, y, c);
      if (thick && k < 0.45) put(x, y - 1, c);
    }
  };
  if (t === 'ninetails') { stripe(51, 90, true); stripe(48, 60, false); stripe(45, 34, false); }
  else if (t === 'minimal') stripe(51, 60, false);
  else stripe(51, 86, true);
  if (t === 'kit') for (const [px, py] of [[60, 49], [52, 51], [44, 49]]) { put(px, py, aLight); put(px + 1, py, aLight); put(px, py - 1, aLight); put(px + 1, py - 1, aLight); }

  // outline: empty pixels next to the shape
  const filled = g.map((row) => row.map(Boolean));
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++)
    if (!filled[y][x] && [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dy]) => filled[y + dy]?.[x + dx])) g[y][x] = 'O';
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const x = c.getContext('2d');
  for (let y = 0; y < H; y++) for (let i = 0; i < W; i++) {
    const v = g[y][i];
    if (!v) continue;
    x.fillStyle = v === 'O' ? css(line) : css(v);
    x.fillRect(i, y, 1, 1);
  }
  skin = c;
  st.colors = { A, deep, track: lighten(B, 0.2), title: CREAM, artist: [150, 140, 132] };
}

/* ---------- text + buttons ---------- */
const ascii = (t) => /^[\x20-\x7e]*$/.test(t);
function text(t, x, y, col, maxW) {
  const s = st.s;
  ctx.fillStyle = css(col);
  if (!ascii(t)) {
    ctx.font = `600 ${8 * s}px "Segoe UI", system-ui, sans-serif`;
    ctx.textBaseline = 'top';
    let str = t;
    while (str.length > 1 && ctx.measureText(str).width > maxW * s) str = str.slice(0, -2) + '…';
    const rtl = /[֐-ࣿ]/.test(t);
    ctx.direction = rtl ? 'rtl' : 'ltr'; ctx.textAlign = rtl ? 'right' : 'left';
    ctx.fillText(str, (rtl ? x + maxW : x) * s, (y - 1) * s);
    ctx.direction = 'ltr'; ctx.textAlign = 'left';
    return;
  }
  let str = t.toUpperCase();
  const fit = Math.floor(maxW / 6);
  if (str.length > fit) str = str.slice(0, fit - 1) + '.';
  let cx = x;
  for (const ch of str) {
    const bits = window.PFONT[ch] || window.PFONT[' '];
    for (let i = 0; i < 35; i++) if (bits[i] === '1') ctx.fillRect((cx + (i % 5)) * s, (y + Math.floor(i / 5)) * s, s, s);
    cx += 6;
  }
}
function icon(kind, x0, y0) {
  const s = st.s, m = 6;
  const px = (x, y, c) => { ctx.fillStyle = css(c); ctx.fillRect((x0 + x) * s, (y0 + y) * s, s, s); };
  if (kind === 'play' || kind === 'pause') {
    const A = st.colors.A, L = lighten(A, 0.25);
    for (let y = 0; y < 13; y++) for (let x = 0; x < 13; x++) {
      const cx = Math.min(Math.max(x + 0.5, 3), 10), cy = Math.min(Math.max(y + 0.5, 3), 10);
      if ((x + 0.5 - cx) ** 2 + (y + 0.5 - cy) ** 2 <= 9) px(x, y, y < 2 ? L : A);
    }
    const D = darken(A, 0.75);
    if (kind === 'play') for (let y = -3; y <= 4; y++) for (let x = 0; x <= 5 - Math.abs(y - 0.5) * 1.3; x++) px(m - 2 + x, m + y, D);
    else for (let y = -3; y <= 3; y++) for (const x of [-3, -2, 1, 2]) px(m + x, m + y, D);
  } else {
    const sg = kind === 'next' ? 1 : -1;
    for (let y = -4; y <= 5; y++) {
      const w = Math.round(6 - Math.abs(y - 0.5) * 1.2);
      for (let k = 0; k < w; k++) px(m - 4 * sg + k * sg, m + y, CREAM);
      px(m + 3 * sg, m + y, CREAM); px(m + 4 * sg, m + y, CREAM);
    }
  }
}

function draw() {
  if (!skin) drawSkin();
  const s = st.s;
  if (cv.width !== W * s) { cv.width = W * s; cv.height = H * s; }
  root.style.setProperty('--s', s);
  ctx.imageSmoothingEnabled = false;
  ctx.clearRect(0, 0, cv.width, cv.height);
  ctx.drawImage(skin, 0, 0, W * s, H * s);
  const n = play.now, C = st.colors;
  text(n?.title || 'Nothing playing', 44, 17, C.title, 74);
  text(n?.artist || '', 44, 27, C.artist, 74);
  const dur = n?.duration || 0, pos = Math.min(dur, n?.position || 0);
  ctx.fillStyle = css(C.track); ctx.fillRect(44 * s, 39 * s, 72 * s, s);
  ctx.fillStyle = css(C.A); ctx.fillRect(44 * s, 39 * s, Math.round(dur ? (72 * pos) / dur : 0) * s, s);
  if (st.desktop) lockIcon(st.locked);
  icon('prev', 122, 24);
  icon(n?.playing ? 'pause' : 'play', 137, 24);
  icon('next', 152, 24);
}

/* ---------- stage: Pixie or the pixelated album cover ---------- */
const pix = document.getElementById('pix');
function setStage() {
  const cover = st.stage === 'cover' && play.cover;
  pix.src = cover || (play.now?.playing ? 'sprites/music/stage_shut.png' : 'sprites/music/stage_open.png');
  pix.classList.toggle('cover', !!cover);
}
async function loadCover() {
  play.cover = null;
  const url = await invoke('media_cover').catch(() => null);
  if (!url) return setStage();
  const img = new Image();
  img.onload = () => {
    const c = document.createElement('canvas'); c.width = c.height = 256;
    const side = Math.min(img.width, img.height);
    c.getContext('2d').drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, 256, 256);
    play.cover = c.toDataURL();
    setStage();
  };
  img.src = url;
}

/* ---------- polling + controls ---------- */
async function poll() {
  const n = await invoke('media_now').catch(() => null);
  play.now = n;
  if (n?.found && n.title) play.lastSeen = Date.now();
  const active = !!(n?.found && n.title && (n.playing || Date.now() - play.lastSeen < 5 * 60e3));
  invoke('mini_report', { music: active }).catch(() => {});
  const key = n?.found ? `${n.title}|${n.artist}` : '';
  if (key && key !== play.coverKey) { play.coverKey = key; loadCover(); }
  root.classList.toggle('playing', !!n?.playing);
  document.getElementById('play').setAttribute('aria-label', n?.playing ? 'Pause' : 'Play');
  setStage();
  draw();
}
(function loop() { poll().finally(() => setTimeout(loop, document.hidden ? 3000 : 1500)); })();
setInterval(() => {
  if (!play.now?.playing) return;
  play.now.position = Math.min(play.now.duration || Infinity, play.now.position + 0.5);
  pix.classList.toggle('up');
  draw();
}, 500);

const act = async (action) => { await invoke('media_control', { action }).catch(() => {}); setTimeout(poll, 350); };
document.getElementById('prev').addEventListener('click', () => act('prev'));
document.getElementById('play').addEventListener('click', () => act('toggle'));
document.getElementById('next').addEventListener('click', () => act('next'));
// Desktop mode: drag it anywhere by its body.
root.addEventListener('mousedown', (e) => {
  if (e.button !== 0 || !st.desktop || st.locked || e.target.closest('button')) return;
  invoke('window_action', { action: 'drag' }).catch(() => {});
});

async function loadStyle() {
  const get = (key) => invoke('get_setting', { key }).catch(() => null);
  const [scale, theme, body, accent, stage, desk, petsOn, petsMini, petsChars, petsAct, petsFocus, petsWhere, locked] = await Promise.all(
    ['mini_scale', 'mini_theme', 'mini_body', 'mini_accent', 'music_stage', 'mini_desktop', 'pets_on', 'pets_mini', 'pets_chars', 'pets_activity', 'pets_focus', 'pets_where', 'mini_locked'].map(get));
  st.s = Number(scale) || 2;
  st.theme = ['fox', 'fennec', 'kit', 'ninetails', 'minimal'].includes(theme) ? theme : 'fox';
  st.body = /^#[0-9a-f]{6}$/i.test(body || '') ? body : '#201c1a';
  st.accent = /^#[0-9a-f]{6}$/i.test(accent || '') ? accent : '#e66e28';
  st.stage = stage === 'cover' ? 'cover' : 'pixie';
  st.desktop = desk === '1';
  document.body.classList.toggle('desktop', st.desktop);
  document.body.classList.toggle('locked', locked === '1');
  skin = null;
  setStage();
  draw();
  // one pet lives on top of the player (the window grows by PET_ROOM skin pixels for it)
  const where = ['both', 'mini', 'app'].includes(petsWhere) ? petsWhere : petsMini === '0' ? 'app' : 'both';
  const want = petsOn !== '0' && where !== 'app';
  st.locked = locked === '1';
  lockBtn.hidden = !st.desktop;
  lockBtn.setAttribute('aria-pressed', String(st.locked));
  lockBtn.setAttribute('aria-label', st.locked ? 'Unlock the mini player (allow dragging)' : 'Lock the mini player in place');
  lockBtn.title = st.locked ? 'Locked: click to allow dragging' : 'Click to lock it in place';
  const char = (petsChars || 'pixie').split(',').find((c) => window.PET_META.chars.includes(c));
  document.documentElement.style.setProperty('--oy', want && char ? PET_ROOM : 0);
  petFocus = petsFocus !== '0';
  miniPets.update({ scale: Math.max(1, st.s * 0.75), activity: ['calm', 'normal', 'goofy'].includes(petsAct) ? petsAct : 'normal' });
  if (want && char) { miniPets.setPets([char]); miniPets.start(); } else { miniPets.clear(); miniPets.stop(); }
}

/* ---------- the pet on top of the player ---------- */
const PET_ROOM = 26; // keep in sync with mini.rs
let petFocus = true, petPhase = null;
const miniPets = window.Pets.World(document.getElementById('pets'), {
  scale: 1.5, activity: 'normal', maxPets: 1,
  bounds: () => ({ w: innerWidth, h: innerHeight }),
  floor: () => (PET_ROOM + 8) * st.s, // the top edge of the player's body
  platforms: () => [],
  focus: () => (petFocus ? petPhase : null),
});
// Only the player, its ears and the pet take clicks: the empty space above them is cut out of the window.
let shape = '', petHeld = 0;
addEventListener('pointerdown', (e) => { if (e.target.closest('.pet')) { petHeld = Infinity; cutShape(); } }, true);
for (const type of ['pointerup', 'pointercancel']) addEventListener(type, () => { if (petHeld) petHeld = Date.now() + 2000; }, true); // it may be thrown: wait for it to land
function cutShape() {
  const s = st.s, top = (Number(document.documentElement.style.getPropertyValue('--oy')) || 0) * s;
  let parts = [[0, top + 7 * s, innerWidth, innerHeight], [0, top, 42 * s, top + 8 * s]];
  const pet = document.querySelector('.pet')?.getBoundingClientRect();
  if (petHeld > Date.now()) parts = [[0, 0, innerWidth, innerHeight]];
  // the pet's whole column (it hops), in steps of 8 px so a walking pet doesn't reshape the window every time
  else if (pet?.width) parts.push([Math.floor((pet.left - 12) / 8) * 8, 0, Math.ceil((pet.right + 12) / 8) * 8, top + 8 * s]);
  parts = parts.map((p) => p.map((v) => Math.round(v * devicePixelRatio)));
  if (String(parts) === shape) return;
  shape = String(parts);
  invoke('mini_shape', { parts }).catch(() => { shape = ''; });
}
setInterval(cutShape, 100);
setInterval(async () => {
  const f = await invoke('focus_get').catch(() => null);
  petPhase = f && f.phase !== 'idle' && !(f.left > 0) ? f.phase : null;
}, 4000);
listen('mini-style', loadStyle).catch(() => {});
loadStyle();

/* ---------- lock (desktop mode): a small padlock in the top-right corner ---------- */
const lockBtn = document.getElementById('lock');
function lockIcon(locked) {
  const s = st.s, x0 = 157, y0 = 11;
  const c = locked ? css(lighten(st.colors.A, 0.15)) : css([110, 100, 94]);
  ctx.fillStyle = c;
  const px = (x, y) => ctx.fillRect((x0 + x) * s, (y0 + y) * s, s, s);
  // shackle (open = lifted to one side)
  const sh = locked ? [[1, 0], [2, -1], [3, -1], [4, -1], [5, 0], [1, 1], [5, 1], [1, 2], [5, 2]] : [[3, -1], [4, -2], [5, -2], [6, -2], [7, -1], [7, 0], [7, 1], [1, 2], [5, 2]];
  for (const [x, y] of sh) px(x, y);
  for (let y = 3; y <= 7; y++) for (let x = 0; x <= 6; x++) px(x, y); // body
  ctx.fillStyle = css(st.colors.deep);
  px(3, 5);
}
lockBtn.addEventListener('click', async () => {
  st.locked = !st.locked;
  await invoke('set_setting', { key: 'mini_locked', value: st.locked ? '1' : '0' }).catch(() => {});
  lockBtn.setAttribute('aria-pressed', String(st.locked));
  lockBtn.setAttribute('aria-label', st.locked ? 'Unlock the mini player (allow dragging)' : 'Lock the mini player in place');
  lockBtn.title = st.locked ? 'Locked: click to allow dragging' : 'Click to lock it in place';
  document.body.classList.toggle('locked', st.locked);
  draw();
});
