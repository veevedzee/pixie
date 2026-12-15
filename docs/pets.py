"""Desktop pets: chibi foxes in Pixie's style, drawn with detail: 4-tone dithered fur, eyes with
iris and shine, chest fluff, cheek tufts, coloured outline. Shapes are laid out on a 32-unit
grid and rendered at 1.5x, so one sprite sheet per character has 48x48 cells, one row per animation, frames left to right.
Run: python docs/pets.py  -> src/sprites/pets/<name>.png, src/pets-meta.js, docs/pets-preview.png"""
import math, os
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, '..', 'src', 'sprites', 'pets')
N = 48          # cell size in pixels
S = N / 32      # shapes are described on a 32-unit grid
FEET = 45       # pixel row where the paws touch the ground (pets.js reads it from pets-meta.js)

CHARS = {
    # name: main, light, dark, white (chest/tip), paws, outline, blush, ear-size
    # H highlight, L light, O main, D shadow, W white fur, w white shadow, P paws, K outline, I iris, R blush
    'pixie':  dict(H=(253, 186, 116), O=(234, 88, 12), L=(249, 128, 40), D=(166, 54, 14), W=(252, 248, 243), w=(222, 206, 196), P=(66, 32, 20), K=(54, 20, 8), I=(120, 64, 24), R=(244, 114, 182), ears=1.0),
    'snow':   dict(H=(255, 255, 255), O=(226, 232, 240), L=(242, 246, 250), D=(168, 180, 198), W=(255, 255, 255), w=(214, 222, 234), P=(88, 98, 116), K=(52, 60, 80), I=(70, 120, 180), R=(244, 160, 190), ears=1.0),
    'ember':  dict(H=(236, 128, 96), O=(176, 52, 30), L=(204, 78, 50), D=(112, 28, 18), W=(244, 232, 220), w=(210, 190, 176), P=(40, 18, 16), K=(46, 14, 10), I=(150, 70, 30), R=(250, 128, 150), ears=1.0),
    'fennec': dict(H=(252, 232, 196), O=(226, 184, 124), L=(240, 206, 152), D=(184, 136, 82), W=(253, 247, 236), w=(226, 210, 186), P=(108, 74, 42), K=(84, 56, 28), I=(110, 70, 30), R=(240, 140, 140), ears=1.6),
    'midnight': dict(H=(124, 110, 142), O=(60, 52, 72), L=(84, 74, 100), D=(36, 30, 44), W=(234, 226, 244), w=(190, 180, 206), P=(20, 16, 24), K=(16, 12, 20), I=(150, 110, 210), R=(220, 120, 170), ears=1.0),
}
PROPS = {'B': (59, 130, 246), 'b': (37, 99, 235), 'p': (250, 245, 240), 'l': (148, 163, 184), 'T': (146, 94, 54), 't': (110, 68, 38),
         'M': (226, 232, 240), 'm': (180, 190, 205), 'C': (120, 72, 40), 'S': (220, 220, 230), 'Y': (250, 204, 21), 'G': (34, 197, 94),
         'Z': (125, 211, 252), 'E': (255, 255, 255), 'X': (20, 16, 24)}


class G:
    def __init__(s):
        s.g = [['.'] * N for _ in range(N)]

    def put(s, x, y, c):
        x, y = int(math.floor(x)), int(math.floor(y))
        if 0 <= x < N and 0 <= y < N:
            s.g[y][x] = c

    def get(s, x, y):
        x, y = int(math.floor(x)), int(math.floor(y))
        return s.g[y][x] if 0 <= x < N and 0 <= y < N else '.'

    def paint(s, ins, col):
        f = col if callable(col) else (lambda x, y: col)
        for y in range(N):
            for x in range(N):
                u, v = (x + .5) / S, (y + .5) / S
                if ins(u, v):
                    c = f(u, v)
                    if c == 'dither':  # checkerboard between two tones
                        c = None
                    if c:
                        s.g[y][x] = c(x, y) if callable(c) else c

    def p(s, x, y, c):
        """One unit of the 32-grid (a 1.5 px block)."""
        x, y = math.floor(x), math.floor(y)
        for yy in range(math.floor(y * S), math.floor((y + 1) * S)):
            for xx in range(math.floor(x * S), math.floor((x + 1) * S)):
                s.put(xx, yy, c)

    def at(s, x, y):
        """Colour under a 32-grid point."""
        return s.get(x * S, y * S)

    def ell(s, cx, cy, rx, ry, col, where=None):
        s.paint(lambda x, y: ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1 and (where is None or where(x, y)), col)

    def tri(s, a, b, c, col):
        def side(p, q, r):
            return (p[0] - r[0]) * (q[1] - r[1]) - (q[0] - r[0]) * (p[1] - r[1])
        def ins(x, y):
            p = (x, y)
            d1, d2, d3 = side(p, a, b), side(p, b, c), side(p, c, a)
            return not ((d1 < 0 or d2 < 0 or d3 < 0) and (d1 > 0 or d2 > 0 or d3 > 0))
        s.paint(ins, col)

    def rect(s, x0, y0, x1, y1, c):
        for y in range(int(y0), int(y1) + 1):
            for x in range(int(x0), int(x1) + 1):
                s.p(x, y, c)

    def line(s, x0, y0, x1, y1, c, t=1):
        n = int(max(abs(x1 - x0), abs(y1 - y0)) * 2) + 1
        for i in range(n + 1):
            u = i / n
            for k in range(t):
                s.p(x0 + (x1 - x0) * u + k, y0 + (y1 - y0) * u, c)

    def outline(s):
        filled = {(x, y) for y in range(N) for x in range(N) if s.g[y][x] != '.'}
        for y in range(N):
            for x in range(N):
                if s.g[y][x] == '.' and any((x + a, y + b) in filled for a, b in ((1, 0), (-1, 0), (0, 1), (0, -1))):
                    s.g[y][x] = 'K'

    def shifted(s, dx, dy):
        n = G()
        for y in range(N):
            for x in range(N):
                if s.g[y][x] != '.':
                    n.put(x + dx, y + dy, s.g[y][x])
        return n

    def rotated(s, quarter):
        n = G()
        for y in range(N):
            for x in range(N):
                c = s.g[y][x]
                if c == '.':
                    continue
                X, Y = x, y
                for _ in range(quarter):
                    X, Y = N - 1 - Y, X
                n.put(X, Y, c)
        return n


def shade(cx, cy, rx, ry):
    """4 tones lit from the top left, with a checker dither where the tones meet."""
    def f(x, y):
        d = ((x - cx) / rx) * 0.6 + ((y - cy) / ry) * 0.8
        def pick(px, py):
            chk = (px + py) % 2 == 0
            if d < -0.78: return 'H'
            if d < -0.62: return 'H' if chk else 'L'
            if d < -0.3: return 'L'
            if d < -0.18: return 'L' if chk else 'O'
            if d < 0.42: return 'O'
            if d < 0.56: return 'O' if chk else 'D'
            return 'D'
        return pick
    return f


# ---------------------------------------------------------------- body parts
def tail(g, pts, r0=2.6, r1=3.4, tip=0.3):
    """A bushy tail along pts (base first); the last `tip` share is white."""
    n = 24
    for i in range(n + 1):
        u = i / n
        f = u * (len(pts) - 1)
        k = min(int(f), len(pts) - 2)
        t = f - k
        x = pts[k][0] + (pts[k + 1][0] - pts[k][0]) * t
        y = pts[k][1] + (pts[k + 1][1] - pts[k][1]) * t
        r = r0 + (r1 - r0) * math.sin(u * math.pi * 0.9)
        g.ell(x, y, r, r * 0.9, (lambda a, b, X=x, Y=y, R=r: 'w' if ((a - X) * 0.6 + (b - Y) * 0.8) / R > 0.35 else 'W') if u > 1 - tip else shade(x, y, r, r))


def head(g, hx, hy, ears=1.0, eye='open', look=0, ear_back=False, mouth=None, blush=True):
    e = ears
    # ears (back, then front) with dark insides
    if ear_back:
        g.tri((hx - 4, hy - 2), (hx - 9, hy - 5 * e), (hx - 1, hy - 4), 'O')
        g.tri((hx - 2, hy - 3), (hx - 6, hy - 6 * e), (hx + 2, hy - 4.5), 'O')
    else:
        g.tri((hx - 4.5, hy - 2.5), (hx - 3, hy - 3 - 5.5 * e), (hx - 0.5, hy - 4), 'O')
        g.tri((hx - 3.4, hy - 3.2), (hx - 2.8, hy - 2.5 - 3.6 * e), (hx - 1.4, hy - 3.8), 'D')
        g.tri((hx - 0.5, hy - 4), (hx + 2.5, hy - 3.5 - 5.5 * e), (hx + 4, hy - 2.2), 'O')
        g.tri((hx + 0.6, hy - 3.8), (hx + 2.4, hy - 3 - 3.6 * e), (hx + 3, hy - 2.8), 'D')
    g.ell(hx, hy, 5.6, 4.8, shade(hx, hy, 5.6, 4.8))
    g.ell(hx - 0.6, hy - 2.6, 3, 1, 'L')
    # snout + white cheek
    g.tri((hx + 3, hy - 1), (hx + 3, hy + 3.4), (hx + 8.4 + look, hy + 1.6), 'O')
    g.tri((hx + 0.5, hy + 1.6), (hx + 3.4, hy + 4.2), (hx + 8.4 + look, hy + 1.9), 'W')
    g.ell(hx + 0.2, hy + 2.6, 3.2, 1.8, 'W', where=lambda x, y: g.at(x, y) != '.')
    # face details at full resolution (the shapes above are on the 32-unit grid)
    nx, ny = round((hx + 8 + look) * S) - 1, round((hy + 1.2) * S) - 1
    for dx, dy in ((0, 0), (1, 0), (0, 1), (1, 1), (-1, 0)):
        g.put(nx + dx, ny + dy, 'K')
    g.put(nx, ny, 'P')  # a little shine on the nose
    # cheek tuft: white spikes behind the jaw
    cx, cy = round((hx - 1.8) * S), round((hy + 3.4) * S)
    for dx, dy in ((0, 0), (-1, 1), (-2, 1), (-1, 2), (1, 1), (0, 1)):
        g.put(cx + dx, cy + dy, 'W')
    # fluff inside the ears
    if not ear_back:
        for ex0, ey0 in ((hx - 2.8, hy - 4.2), (hx + 1.6, hy - 4.4)):
            bx, by = round(ex0 * S), round(ey0 * S)
            for k in range(3):
                g.put(bx + (k % 2), by - k, 'W' if k < 2 else 'w')
    ex, ey = round((hx + 2.1) * S), round((hy - 1.3) * S)
    eye_px = {
        'open':   {(0, 0): 'K', (1, 0): 'K', (2, 0): 'E', (0, 1): 'K', (1, 1): 'I', (2, 1): 'K', (0, 2): 'K', (1, 2): 'K', (2, 2): 'K'},
        'closed': {(0, 2): 'K', (1, 2): 'K', (2, 2): 'K', (3, 1): 'K'},
        'happy':  {(0, 2): 'K', (1, 1): 'K', (2, 1): 'K', (3, 2): 'K'},
        'down':   {(0, 1): 'K', (1, 1): 'K', (2, 1): 'K', (0, 2): 'K', (1, 2): 'I', (2, 2): 'K'},
        'wide':   {(0, -1): 'K', (1, -1): 'K', (2, -1): 'E', (0, 0): 'K', (1, 0): 'I', (2, 0): 'K', (0, 1): 'K', (1, 1): 'I', (2, 1): 'K', (0, 2): 'K', (1, 2): 'K', (2, 2): 'K'},
    }[eye]
    for (dx, dy), c in eye_px.items():
        g.put(ex + dx, ey + dy, c)
    if blush:
        bx, by = round((hx + 2) * S), round((hy + 1.9) * S)
        for dx in range(3):
            g.put(bx + dx, by, 'R')
    if mouth == 'open':
        mx, my = round((hx + 5.2) * S), round((hy + 2.8) * S)
        for dx, dy in ((0, 0), (1, 0), (0, 1), (1, 1)):
            g.put(mx + dx, my + dy, 'K' if dy == 0 else 'R')


def fluff(g, cx, by, half):
    """Jagged white fur along the bottom edge of a chest patch (32-grid centre, bottom y, half width)."""
    x0, x1, y = round((cx - half) * S), round((cx + half) * S), round(by * S)
    for x in range(x0, x1 + 1):
        if g.get(x, y - 1) == 'W':
            g.put(x, y, 'W' if (x - x0) % 3 != 2 else 'w')
            if (x - x0) % 3 == 0:
                g.put(x, y + 1, 'W')


def leg(g, x, y0, y1, dx=0, col='O'):
    for y in range(int(y0), int(y1) + 1):
        u = (y - y0) / max(1, y1 - y0)
        c = 'P' if y >= y1 - 1 else col
        g.p(x + dx * u, y, c); g.p(x + 1 + dx * u, y, c)


# ---------------------------------------------------------------- poses
def standing(c, legs=((0, 0), (0, 0)), bob=0, tail_pts=None, eye='open', ear_back=False, look=0, stretch=0, mouth=None):
    g = G()
    by = 21 + bob
    tail(g, tail_pts or [(9, by), (6, by - 4), (4, by - 9)])
    (bf, bb), (ff, fb) = legs
    leg(g, 9, by + 2, 29, bb, 'D'); leg(g, 18 + stretch, by + 2, 29, fb, 'D')   # far legs
    g.ell(14 + stretch / 2, by, 7 + stretch / 2, 4.4, shade(14, by, 7, 4.4))
    g.ell(17 + stretch / 2, by + 2.2, 3.6, 1.6, 'W', where=lambda x, y: g.at(x, y) != '.')
    fluff(g, 17 + stretch / 2, by + 3.6, 3)
    leg(g, 11, by + 2, 29, bf); leg(g, 20 + stretch, by + 2, 29, ff)          # near legs
    head(g, 22 + stretch, by - 7, c['ears'], eye, look, ear_back, mouth)
    return g


def sitting(c, eye='open', tail_wag=0, paw=None, lookdown=False, head_dy=0, mouth=None, ear_back=False):
    g = G()
    # tail curled on the ground in front
    tail(g, [(9, 27), (5 + tail_wag, 28), (1 + tail_wag, 26)], 2.2, 2.8, 0.35)
    g.ell(13, 22, 5.2, 6.8, shade(13, 22, 5.2, 6.8))
    g.ell(15.6, 21, 2.4, 4.6, 'W', where=lambda x, y: g.at(x, y) != '.')
    fluff(g, 15.6, 25.4, 2.2)
    leg(g, 15, 23, 29, 0, 'O'); leg(g, 17, 23, 29, 0, 'L')
    g.ell(9, 27.5, 4, 2, 'O')  # haunch
    hy = 13 + head_dy + (1 if lookdown else 0)
    head(g, 16, hy, c['ears'], eye, 0, ear_back, mouth)
    if paw == 'up':      # front paw raised (wave)
        g.line(18, 22, 21, 17, 'O', 2); g.p(21, 16, 'P'); g.p(22, 16, 'P')
    if paw == 'up2':
        g.line(18, 22, 22, 19, 'O', 2); g.p(23, 18, 'P'); g.p(24, 18, 'P')
    return g


def lying(c, eye='closed', breathe=0, z=False, curl=True):
    g = G()
    if curl:
        g.ell(14, 26 - breathe * 0.5, 9.5, 4.6 + breathe * 0.4, shade(14, 26, 9.5, 4.6))
        head(g, 21, 24, c['ears'], eye, -2, False, None, True)
        tail(g, [(6, 28), (14, 29.5), (22, 29)], 2.2, 2.6, 0.35)
    else:
        g.ell(13, 26, 9, 3.6, shade(13, 26, 9, 3.6))
        tail(g, [(5, 27), (2, 26), (0, 24)], 2, 2.6, 0.4)
        leg(g, 18, 27, 29, 4, 'O'); leg(g, 20, 27, 29, 4, 'L')
        head(g, 23, 21 - breathe * 0.5, c['ears'], eye, 0)
    if z:
        for x, y in ((25, 12), (26, 12), (27, 12), (26, 13), (25, 14), (26, 14), (27, 14)):
            g.p(x, y, 'Z')
    return g


def with_book(g, page):
    g.rect(18, 19, 26, 24, 'b')
    g.rect(19, 19, 22, 23, 'p'); g.rect(23, 19, 25, 23, 'p' if page == 0 else 'S')
    for y in (20, 22):
        g.p(20, y, 'l'); g.p(21, y, 'l'); g.p(24 - page, y, 'l')
    g.p(18, 21, 'O'); g.p(26, 21, 'O')  # paws holding it
    return g


def with_desk(g, frame):
    g.rect(18, 22, 31, 23, 'T'); g.rect(19, 24, 19, 29, 't'); g.rect(30, 24, 30, 29, 't')
    g.rect(21, 20, 27, 21, 'p'); g.p(22, 20, 'l'); g.p(23, 20, 'l'); g.p(25, 20, 'l')
    px = 24 + frame
    g.line(px, 21, px + 2, 17, 'Y'); g.p(px + 2, 17, 'X')  # pencil
    g.p(px - 1, 21, 'O'); g.p(px, 21, 'O')
    return g


def with_mug(g, frame):
    g.rect(19, 18, 22, 22, 'M'); g.rect(19, 18, 22, 18, 'm'); g.rect(23, 19, 23, 21, 'm')
    g.rect(20, 19, 21, 19, 'C')
    for i, (x, y) in enumerate(((20, 16), (21, 15), (20, 14))):
        g.p(x + (frame if i % 2 else -frame), y - frame, 'S')
    g.p(18, 20, 'O')
    return g


def dangling(c, swing):
    """Picked up by the scruff: head at the top, body and legs hanging."""
    g = G()
    hx = 16
    head(g, hx, 9, c['ears'], 'wide', 0, False, 'open')
    g.ell(15, 18, 4.6, 6, shade(15, 18, 4.6, 6))
    g.ell(17, 17, 2.2, 4, 'W', where=lambda x, y: g.at(x, y) != '.')
    leg(g, 13, 22, 27, swing, 'D'); leg(g, 17, 22, 27, -swing, 'O')
    tail(g, [(13, 22), (11 + swing, 26), (12 + swing * 2, 30)], 2, 2.6, 0.4)
    return g


# ---------------------------------------------------------------- animation table
def animations(c):
    walk = [((-2, 2), (2, -2)), ((0, 0), (0, 0)), ((2, -2), (-2, 2)), ((0, 0), (0, 0))]
    run = [((-4, 3), (4, -3)), ((-1, 1), (1, -1)), ((3, -4), (-3, 4)), ((1, -1), (-1, 1))]
    T = lambda by, a: [(9, by), (6 - a, by - 3), (3 - a, by - 6)]
    return {
        'idle':  [standing(c), standing(c, eye='closed')],
        'walk':  [standing(c, w, bob=(i % 2) * -1) for i, w in enumerate(walk)],
        'run':   [standing(c, r, bob=-(i % 2), tail_pts=[(8, 20), (4, 19), (0, 18 - i % 2)], ear_back=True, stretch=1) for i, r in enumerate(run)],
        'sit':   [sitting(c), sitting(c, tail_wag=1), sitting(c, eye='closed')],
        'sleep': [lying(c, 'closed', 0, False), lying(c, 'closed', 1, True)],
        'rest':  [lying(c, 'down', 0, curl=False), lying(c, 'closed', 1, curl=False)],
        'read':  [with_book(sitting(c, eye='down', lookdown=True), 0), with_book(sitting(c, eye='down', lookdown=True), 1)],
        'study': [with_desk(sitting(c, eye='down', lookdown=True), 0), with_desk(sitting(c, eye='down', lookdown=True), 1)],
        'coffee': [with_mug(sitting(c, eye='closed'), 0), with_mug(sitting(c, eye='happy'), 1)],
        'jump':  [standing(c, ((1, -1), (-1, 1)), bob=2), standing(c, ((-3, 2), (3, -2)), bob=-3, ear_back=True), standing(c, ((2, 1), (2, 1)), bob=-1)],
        'dangle': [dangling(c, -1), dangling(c, 1)],
        'roll':  [standing(c, eye='happy').rotated(q) for q in range(4)],
        'dance': [sitting(c, eye='happy', paw='up', tail_wag=1, head_dy=-1), sitting(c, eye='happy', paw='up2', tail_wag=-1)],
        'wave':  [sitting(c, eye='happy', paw='up'), sitting(c, eye='happy', paw='up2')],
        'sneeze': [sitting(c, eye='closed', head_dy=-2), sitting(c, eye='closed', head_dy=1, mouth='open')],
        'stretch': [standing(c, ((2, 2), (4, 4)), bob=1, eye='closed', stretch=2), standing(c, eye='happy')],
    }


def finish(g, c):
    g.outline()
    return g


def main():
    os.makedirs(OUT, exist_ok=True)
    meta = None
    previews = []
    for name, c in CHARS.items():
        anims = animations(c)
        if meta is None:
            meta = {k: len(v) for k, v in anims.items()}
        rows = list(anims.items())
        cols = max(len(v) for _, v in rows)
        sheet = Image.new('RGBA', (cols * N, len(rows) * N), (0, 0, 0, 0))
        pal = {k: v for k, v in c.items() if k != 'ears'} | PROPS
        for r, (_, frames) in enumerate(rows):
            for i, g in enumerate(frames):
                finish(g, c)
                px = sheet.load()
                for y in range(N):
                    for x in range(N):
                        ch = g.g[y][x]
                        if ch != '.':
                            px[i * N + x, r * N + y] = pal[ch] + (255,)
        sheet.save(os.path.join(OUT, f'{name}.png'))
        previews.append(sheet)
    # meta for the engine: row index + frame count per animation
    rows = list(meta.items())
    js = "'use strict';\n// Generated by docs/pets.py: sprite-sheet layout (" + f"{N}x{N} cells, one row per animation).\nwindow.PET_META = {{\n  cell: {N},\n  feet: {FEET},\n" + "  chars: " + str(list(CHARS)).replace("'", '"') + ",\n  anims: {\n" + ''.join(
        f"    {k}: {{ row: {i}, frames: {n} }},\n" for i, (k, n) in enumerate(rows)) + "  },\n};\n"
    open(os.path.join(HERE, '..', 'src', 'pets-meta.js'), 'w', encoding='utf-8').write(js)
    # preview: every character's sheet side by side at 3x
    W = sum(p.width for p in previews) * 3 + 20 * len(previews)
    H = max(p.height for p in previews) * 3 + 20
    pv = Image.new('RGBA', (W, H), (40, 34, 30, 255))
    x = 10
    for p in previews:
        pv.alpha_composite(p.resize((p.width * 3, p.height * 3), Image.NEAREST), (x, 10))
        x += p.width * 3 + 20
    pv.save(os.path.join(HERE, 'pets-preview.png'))


if __name__ == '__main__':
    main()
    print('ok')


# ---------------------------------------------------------------- mascot, logo and app icon
def mascot():
    """Pixie's frames for the mascot and runner (src/fox.js), the logo and the app icon, all cut
    from the same sprite sheet as the pet so it's one character everywhere."""
    sheet = Image.open(os.path.join(OUT, 'pixie.png'))
    meta = dict((k, i) for i, k in enumerate(animations(CHARS['pixie'])))
    cell = lambda anim, f: sheet.crop((f * N, meta[anim] * N, f * N + N, meta[anim] * N + N))

    def square(frames):
        """Crop a set of frames to one shared square box so they don't jump when swapped."""
        boxes = [f.getbbox() for f in frames]
        x0, y0 = min(b[0] for b in boxes), min(b[1] for b in boxes)
        x1, y1 = max(b[2] for b in boxes), max(b[3] for b in boxes)
        side = max(x1 - x0, y1 - y0)
        cx, cy = (x0 + x1) // 2, y1 - side // 2
        return [f.crop((cx - side // 2, cy - side // 2, cx - side // 2 + side, cy - side // 2 + side)) for f in frames]

    d = os.path.join(HERE, '..', 'src', 'sprites', 'mascot')
    os.makedirs(d, exist_ok=True)
    sit, wag, blink, sleep, read = square([cell('sit', 0), cell('sit', 1), cell('sit', 2), cell('sleep', 0), cell('read', 0)])
    for name, im in (('sit', sit), ('wag', wag), ('blink', blink), ('sleep', sleep), ('read', read)):
        im.save(os.path.join(d, f'{name}.png'))
    runs = square([cell('run', i) for i in range(4)])
    for i, im in enumerate(runs):
        im.save(os.path.join(d, f'run{i}.png'))
        im.transpose(Image.FLIP_LEFT_RIGHT).save(os.path.join(d, f'run{i}_l.png'))
    # logo (sidebar) and the 1024 px app icon source: Pixie on the dark tile
    sit.resize((sit.width * 2, sit.height * 2), Image.NEAREST).save(os.path.join(HERE, '..', 'src', 'logo.png'))  # whole-number scale keeps pixels even
    from PIL import ImageDraw
    tile = Image.new('RGBA', (1024, 1024))
    ImageDraw.Draw(tile).rounded_rectangle([0, 0, 1023, 1023], radius=200, fill=(34, 26, 22, 255), outline=(74, 59, 50, 255), width=16)
    k = 860 // sit.width
    big = sit.resize((sit.width * k, sit.height * k), Image.NEAREST)
    tile.alpha_composite(big, ((1024 - big.width) // 2, (1024 - big.height) // 2 + 20))
    tile.save(os.path.join(HERE, 'icon-pixie-1024.png'))


if __name__ == '__main__':
    mascot()
