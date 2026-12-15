'use strict';
// First-run welcome: Moodle link, tabs, theme and Fox mode. It drives the real Settings controls
// (dispatching their events), so every choice is saved exactly as if made in Settings.
(() => {
  const { invoke } = window.__TAURI__.core;
  const $ = (s) => document.querySelector(s);
  const dlg = $('#welcome');
  const steps = [...dlg.querySelectorAll('.wel-step')];
  let at = 0;

  function show(i) {
    at = i;
    steps.forEach((s, k) => (s.hidden = k !== i));
    dlg.querySelectorAll('.wel-steps i').forEach((d, k) => d.classList.toggle('on', k <= i));
    $('#wel-back').hidden = i === 0;
    $('#wel-next').textContent = i === steps.length - 1 ? 'Start using Pixie' : 'Next';
    if (i === 1) tabs();
    if (i === 2) looks();
    steps[i].querySelector('h2').focus?.();
  }

  // mirrors of Settings → Tabs (visible ones only: the web demo hides the desktop-only tabs)
  function tabs() {
    const box = $('#wel-tabs');
    box.replaceChildren(...[...document.querySelectorAll('#tab-toggles label')].filter((l) => getComputedStyle(l).display !== 'none').map((l) => {
      const real = l.querySelector('input');
      const mine = Object.assign(document.createElement('input'), { type: 'checkbox', checked: real.checked });
      mine.addEventListener('change', () => { real.checked = mine.checked; real.dispatchEvent(new Event('change')); });
      const lab = document.createElement('label');
      lab.className = 'toggle';
      lab.append(mine, Object.assign(document.createElement('span'), { textContent: l.textContent.trim() }));
      return lab;
    }));
  }
  function looks() {
    const box = $('#wel-themes');
    const sync = () => box.querySelectorAll('.theme-card').forEach((c) => c.setAttribute('aria-checked', String(document.documentElement.dataset.theme === c.dataset.t)));
    box.replaceChildren(...[...document.querySelectorAll('#sp-look .theme-card')].map((real) => {
      const c = real.cloneNode(true);
      c.removeAttribute('data-set-theme'); c.dataset.t = real.dataset.setTheme;
      c.addEventListener('click', () => { real.click(); setTimeout(sync, 50); });
      return c;
    }));
    sync();
    $('#wel-fox').checked = $('#fox-mode').checked;
  }
  $('#wel-fox').addEventListener('change', (e) => {
    const real = $('#fox-mode');
    if (real.checked !== e.target.checked) { real.checked = e.target.checked; real.dispatchEvent(new Event('change')); }
  });

  $('#wel-moodle-go').addEventListener('click', async () => {
    const msg = $('#wel-moodle-msg'), url = $('#wel-moodle-url').value.trim();
    if (!url) { msg.className = 'msg error'; msg.textContent = 'Paste the link first, or skip this for now.'; return; }
    msg.className = 'msg'; msg.textContent = 'Connecting…';
    try {
      const n = await invoke('set_moodle_url', { url });
      msg.className = 'msg ok'; msg.textContent = `Connected. ${n} events synced.`;
      $('#wel-moodle-url').value = '';
      document.dispatchEvent(new Event('pixie:saved'));
    } catch (e) { msg.className = 'msg error'; msg.textContent = typeof e === 'string' ? e : 'That link didn\'t work. Check it and try again.'; }
  });

  const done = () => { dlg.close(); invoke('set_setting', { key: 'welcomed', value: '1' }).catch(() => {}); };
  $('#wel-next').addEventListener('click', () => (at < steps.length - 1 ? show(at + 1) : done()));
  $('#wel-back').addEventListener('click', () => show(Math.max(0, at - 1)));
  $('#wel-skip').addEventListener('click', done);
  dlg.addEventListener('cancel', () => invoke('set_setting', { key: 'welcomed', value: '1' }).catch(() => {}));
  $('#welcome-again').addEventListener('click', () => { show(0); dlg.showModal(); });

  // First launch only: nothing set up yet (no welcome seen, no events, Moodle not connected).
  // Marked as seen right away, so a theme change that reloads the window doesn't bring it back.
  setTimeout(async () => {
    const [seen, status, evs] = await Promise.all([
      invoke('get_setting', { key: 'welcomed' }).catch(() => '1'),
      invoke('moodle_status').catch(() => ({ configured: true })),
      invoke('list_events', { from: 0, to: 4e9 }).catch(() => [1]),
    ]);
    if (seen === '1' || status?.configured || evs.length) return;
    invoke('set_setting', { key: 'welcomed', value: '1' }).catch(() => {});
    show(0); dlg.showModal();
  }, 600);
})();
