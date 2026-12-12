"""Music art for Pixie (classic style: dark outline, flat 3-tone orange, white chest, blush).
- music notes for the mini player
- the small sidebar Pixie (32x32) wearing headphones
Run: python docs/pixie_music.py  -> src/sprites/music/*.png and docs/music-preview.png"""
import math, os
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, '..', 'src', 'sprites', 'music')

PAL = {
    'L': (251, 146, 60), 'O': (234, 88, 12), 'D': (154, 52, 18), 'd': (120, 38, 14),
    'Y': (253, 186, 116), 'W': (250, 245, 240), 'w': (226, 214, 206), 'K': (28, 14, 8),
    'P': (60, 30, 20), 'R': (244, 114, 182), 'p': (251, 170, 196),
    'H': (124, 58, 237), 'h': (167, 139, 250), 'j': (76, 29, 149), 'G': (210, 210, 220), 'g': (120, 120, 135),
    'E': (255, 255, 255),
}


class S:
    def __init__(s, n, m=None):
        s.w, s.h = n, m or n
        s.g = [['.'] * s.w for _ in range(s.h)]

    def put(s, x, y, c):
        x, y = int(math.floor(x)), int(math.floor(y))
        if 0 <= x < s.w and 0 <= y < s.h:
            s.g[y][x] = c

    def get(s, x, y):
        x, y = int(math.floor(x)), int(math.floor(y))
        return s.g[y][x] if 0 <= x < s.w and 0 <= y < s.h else '.'

    def paint(s, inside, col):
        f = col if callable(col) else (lambda x, y: col)
        for y in range(s.h):
            for x in range(s.w):
                if inside(x + .5, y + .5):
                    c = f(x + .5, y + .5)
                    if c:
                        s.g[y][x] = c

    def ell(s, cx, cy, rx, ry, col, where=None, rot=0):
        ca, sa = math.cos(rot), math.sin(rot)
        def ins(x, y):
            dx, dy = x - cx, y - cy
            u, v = dx * ca + dy * sa, -dx * sa + dy * ca
            return (u / rx) ** 2 + (v / ry) ** 2 <= 1 and (where is None or where(x, y))
        s.paint(ins, col)

    def poly(s, pts, col, where=None):
        def ins(x, y):
            c = False
            for i in range(len(pts)):
                (x1, y1), (x2, y2) = pts[i], pts[(i + 1) % len(pts)]
                if (y1 > y) != (y2 > y) and x < (x2 - x1) * (y - y1) / (y2 - y1) + x1:
                    c = not c
            return c and (where is None or where(x, y))
        s.paint(ins, col)

    def thick(s, pts, r, col):
        """Round brush along a polyline."""
        for (x0, y0), (x1, y1) in zip(pts, pts[1:]):
            n = int(max(abs(x1 - x0), abs(y1 - y0)) * 2) + 1
            for i in range(n + 1):
                t = i / n
                s.ell(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, r, r, col)

    def outline(s, keep='.'):
        filled = {(x, y) for y in range(s.h) for x in range(s.w) if s.g[y][x] != '.'}
        for y in range(s.h):
            for x in range(s.w):
                if s.g[y][x] == '.' and any((x + a, y + b) in filled for a, b in ((1, 0), (-1, 0), (0, 1), (0, -1))):
                    s.g[y][x] = 'K'

    def png(s, scale=1, path=None):
        im = Image.new('RGBA', (s.w * scale, s.h * scale), (0, 0, 0, 0))
        p = im.load()
        for y in range(s.h):
            for x in range(s.w):
                c = s.g[y][x]
                if c == '.':
                    continue
                for a in range(scale):
                    for b in range(scale):
                        p[x * scale + a, y * scale + b] = PAL[c] + (255,)
        if path:
            im.save(path)
        return im


def shade3(cx, cy, rx, ry, light='L', mid='O', dark='D', lo=-0.35, hi=0.45):
    """Classic-Pixie 3-tone: light top-left rim, mid body, dark bottom-right."""
    def f(x, y):
        d = ((x - cx) / rx) * 0.6 + ((y - cy) / ry) * 0.8
        return light if d < lo else (mid if d < hi else dark)
    return f


def inside(s):
    return lambda x, y: s.get(x, y) != '.'


def notes():
    """Little music notes (two kinds) for floating particles."""
    a = S(9, 12)
    a.ell(3, 9.5, 2.6, 2, 'H'); a.thick([(5, 9), (5, 1)], 0.6, 'H'); a.thick([(5, 1), (7.5, 3)], 0.6, 'H')
    a.put(2, 9, 'h')
    b = S(13, 12)
    b.ell(3, 9.5, 2.4, 1.9, 'h'); b.ell(10, 8.5, 2.4, 1.9, 'h')
    b.thick([(5, 9), (5, 2)], 0.6, 'h'); b.thick([(12, 8), (12, 1)], 0.6, 'h'); b.thick([(5, 2), (12, 1)], 0.8, 'h')
    for n in (a, b):
        n.outline()
    return a, b


# ------------------------------------------------------------------ small sidebar Pixie with headphones
def small_phones(blink=False):
    s = S(32)
    # classic sprite shapes (same as docs/fox.py / src/fox.js)
    s.ell(11, 26, 9, 3.6, 'O'); s.ell(11, 25, 8, 2.2, 'L', where=lambda x, y: y <= 24); s.ell(3.5, 26, 2.6, 3.0, 'W')
    s.ell(15, 19, 6, 8.5, 'O'); s.ell(11.5, 19, 2.5, 7, 'D', where=lambda x, y: x <= 11)
    s.ell(19.5, 18, 2.6, 5.5, 'W', where=inside(s))
    for x in (17, 18, 20, 21):
        for y in range(22, 29):
            s.put(x, y, 'P' if y >= 27 else 'O')
    s.ell(11, 27, 9, 2.2, 'O', where=lambda x, y: x <= 16); s.ell(3.5, 26.5, 2.6, 2.6, 'W')
    s.poly([(14.8, 8), (18.4, 6), (15.6, 2.2)], 'O'); s.poly([(15.8, 7.2), (17.6, 6.2), (16, 3.8)], 'D')
    s.poly([(18.6, 6), (22.8, 6.8), (21.2, 1.8)], 'O'); s.poly([(19.8, 6.2), (21.9, 6.5), (21, 3.6)], 'D')
    s.ell(19.5, 10, 5.4, 4.8, 'O'); s.ell(18.5, 7.6, 3.2, 1.3, 'L')
    s.poly([(22.5, 8.5), (22.5, 13.5), (29.5, 11.5)], 'O'); s.poly([(20, 11.5), (22.5, 14.5), (29.5, 11.8)], 'W')
    s.ell(19.5, 13, 3.2, 1.7, 'W', where=lambda x, y: s.get(x, y) != '.' and x >= 17)
    if blink:
        s.put(22, 10, 'K'); s.put(23, 10, 'K')
    else:
        s.put(22, 9, 'K'); s.put(23, 9, 'K'); s.put(22, 10, 'K'); s.put(23, 10, 'W')
    s.put(29, 11, 'K'); s.put(21, 12, 'R'); s.put(22, 12, 'R')
    # headphones: band from the cup up between the ears and over to the far side
    for x, y in ((14, 9), (14, 8), (15, 7), (16, 6), (17, 5), (18, 5), (19, 5), (20, 5), (21, 6), (22, 7)):
        s.put(x, y, 'j')
    for x, y in ((16, 5), (17, 4), (18, 4), (19, 4)):
        s.put(x, y, 'H')
    # near cup
    for y in range(9, 14):
        for x in range(14, 18):
            s.put(x, y, 'H' if (x, y) not in ((14, 9), (17, 13)) else 'j')
    s.put(15, 10, 'h'); s.put(15, 11, 'h'); s.put(16, 12, 'j')
    s.outline()
    return s


def main():
    os.makedirs(OUT, exist_ok=True)
    frames = {
        'pixie_phones': small_phones(), 'pixie_phones_blink': small_phones(True),
    }
    n1, n2 = notes()
    frames['note1'], frames['note2'] = n1, n2
    for k, s in frames.items():
        # the headphone Pixie is only an input for player_skin.py, so it stays in docs/
        s.png(1, os.path.join(HERE if k.startswith('pixie_phones') else OUT, f'{k}.png'))
    # preview: the headphone Pixie and the notes at 6x
    sm = [frames['pixie_phones'].png(6), frames['pixie_phones_blink'].png(6), n1.png(6), n2.png(6)]
    sh = Image.new('RGBA', (sum(i.width for i in sm) + 30 * len(sm), max(i.height for i in sm) + 20), (40, 32, 28, 255))
    x = 10
    for im in sm:
        sh.alpha_composite(im, (x, 10)); x += im.width + 30
    sh.save(os.path.join(HERE, 'music-preview.png'))


if __name__ == '__main__':
    main()
    print('ok')
