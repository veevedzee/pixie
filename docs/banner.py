"""Pixie's GitHub banner (README header and social preview): a dusk pixel scene with the pets.
Drawn at 320x160 and scaled 4x with no smoothing.  Run: python docs/banner.py -> docs/banner.png"""
import os, re, random
from PIL import Image, ImageDraw

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(HERE, '..', 'src')
W, H, S = 320, 160, 4
rnd = random.Random(7)
im = Image.new('RGBA', (W, H))
d = ImageDraw.Draw(im)

# sky: hard colour bands, dark at the top to warm pumpkin at the horizon
bands = ['#181210', '#1f1512', '#271914', '#311e15', '#3d2316', '#4b2916', '#5c3016', '#713815', '#8a4214']
for i, c in enumerate(bands):
    d.rectangle([0, i * 12, W, i * 12 + 12], fill=c)
for _ in range(45):  # stars
    x, y = rnd.randrange(W), rnd.randrange(60)
    d.point((x, y), fill='#faf5f0' if rnd.random() < 0.3 else '#c9b8aa')
# moon with a crescent bite
moon = Image.new('L', (W, H)); md = ImageDraw.Draw(moon)
md.ellipse([262, 12, 286, 36], fill=255); md.ellipse([269, 8, 295, 32], fill=0)  # crescent mask
im.paste('#fbbf24', (0, 0), moon)

def hills(base, amp, step, col, seed):
    r = random.Random(seed); y = base; pts = [(0, H)]
    for x in range(0, W + step, step):
        y = max(base - amp, min(base + amp, y + r.choice([-2, -1, 0, 1, 2])))
        pts += [(x, y), (x + step, y)]
    d.polygon(pts + [(W, H)], fill=col)
hills(112, 8, 6, '#3a2318', 1)
hills(124, 5, 4, '#2a1a13', 2)
d.rectangle([0, 138, W, H], fill='#221a16')          # ground
d.rectangle([0, 138, W, 139], fill='#4a3b32')
for x in range(0, W, 7):                              # grass tufts
    if rnd.random() < 0.5: d.point((x, 137), fill='#4a3b32')

# falling leaves (the app's Fox mode leaves)
leaf_cols = ['#ea580c', '#f97316', '#fbbf24', '#c2410c']
for _ in range(22):
    x, y, c = rnd.randrange(W), rnd.randrange(20, 130), rnd.choice(leaf_cols)
    d.rectangle([x, y, x + 1, y], fill=c); d.point((x + 1, y + 1), fill=c)

# title in the app's own 5x7 pixel font (src/pixelfont.js)
font = dict(re.findall(r"'?([A-Z0-9 :.,'!?&()/-])'?: '([01]{35})'", open(os.path.join(SRC, 'pixelfont.js'), encoding='utf-8').read()))
def text(s, x, y, scale, col, shadow=None):
    for ch in s.upper():
        bits = font.get(ch, font[' '])
        for i, b in enumerate(bits):
            if b == '1':
                px, py = x + (i % 5) * scale, y + (i // 5) * scale
                if shadow: d.rectangle([px + scale // 2 or 1, py + scale // 2 or 1, px + scale // 2 + scale - 1, py + scale // 2 + scale - 1], fill=shadow)
                d.rectangle([px, py, px + scale - 1, py + scale - 1], fill=col)
        x += 6 * scale
    return x
text('PIXIE', 20, 16, 5, '#faf5f0', shadow='#7c2d12')
text('YOUR UNI LIFE IN ONE WINDOW', 22, 60, 1, '#fb923c')

# the pets (sprite sheets from docs/pets.py), one doing each thing, sitting on the ground
ROW = {'study': 7, 'read': 6, 'sleep': 4, 'coffee': 8, 'wave': 13}
C = 48  # pet sprite cell size (docs/pets.py)
def pet(name, anim, x, scale=1, frame=0):
    sheet = Image.open(os.path.join(SRC, 'sprites', 'pets', f'{name}.png')).convert('RGBA')
    cell = sheet.crop((frame * C, ROW[anim] * C, frame * C + C, ROW[anim] * C + C))
    bbox = cell.getbbox()
    cell = cell.resize((C * scale, C * scale), Image.NEAREST)
    bottom = (bbox[3] if bbox else 32) * scale
    im.alpha_composite(cell, (x, 139 - bottom))
pet('midnight', 'wave', 14)
pet('snow', 'sleep', 62)
pet('ember', 'read', 108)
pet('pixie', 'study', 160, scale=2)
pet('fennec', 'coffee', 262)

im.resize((W * S, H * S), Image.NEAREST).convert('RGB').save(os.path.join(HERE, 'banner.png'))
print('ok')
