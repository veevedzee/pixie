"""Builds the Pixie web demo into _site/: the real frontend from src/ plus web/backend.js
(which stands in for the Rust backend) and web/web.css (hides desktop-only parts).
Run: python web/build.py   then open _site/index.html through any static web server."""
import os, shutil

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC, WEB, OUT = (os.path.join(ROOT, p) for p in ('src', 'web', '_site'))

shutil.rmtree(OUT, ignore_errors=True)
shutil.copytree(SRC, OUT, ignore=shutil.ignore_patterns('mini.html', 'mini.js'))
for f in ('backend.js', 'web.css'):
    shutil.copy(os.path.join(WEB, f), OUT)

p = os.path.join(OUT, 'index.html')
s = open(p, encoding='utf-8').read()
head = ('<meta name="viewport" content="width=device-width, initial-scale=1">\n'
        '  <meta name="description" content="Pixie web demo: a uni calendar, schedule and study timer with a pixel fox.">\n'
        '  <script src="backend.js"></script>\n  <link rel="stylesheet" href="web.css">\n</head>')
assert '</head>' in s and '<script src="backend.js">' not in s
s = s.replace('</head>', '  ' + head, 1)
note = ('<p class="web-note"><b>Web demo:</b> Moodle sync needs the Windows app. '
        'Add your deadlines with <b>+ Add event</b> or quick add instead.</p>\n')
anchor = '<section class="settings-panel" role="tabpanel" id="sp-calendar" aria-labelledby="st-calendar" hidden>\n          <h2>Calendar</h2>\n'
assert anchor in s
s = s.replace(anchor, anchor + '          ' + note, 1)
banner = ('<div class="web-demo" role="note" id="web-demo"><span><b>Web demo.</b> Your events stay in this browser. '
          'Outlook, WhatsApp, music and Moodle sync are in the '
          '<a href="https://github.com/veevedzee/pixie" target="_blank" rel="noopener">Windows app</a>.</span>'
          '<button type="button" aria-label="Hide this notice" onclick="this.parentNode.remove()">✕</button></div>\n</body>')
s = s.replace('</body>', banner, 1)
open(p, 'w', encoding='utf-8').write(s)
open(os.path.join(OUT, '.nojekyll'), 'w').close()
print('built', OUT)
