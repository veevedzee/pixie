"""The Anghami mini player: a dark matte pixel-art device with subtle fox cues (small ears on the
top edge, an orange tail stripe along the bottom) and giant Pixie on a stage at the left.
Everything is drawn at native pixel size and shown at 3x in the app.
Run: python docs/player_skin.py -> src/sprites/music/player.png, buttons, docs/player-mock.png"""
import math, os
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
M = os.path.join(HERE, '..', 'src', 'sprites', 'music')

PAL = {
    'L': (251, 146, 60), 'O': (234, 88, 12), 'D': (154, 52, 18), 'd': (110, 36, 12), 'Y': (253, 186, 116),
    'W': (250, 245, 240), 'w': (226, 214, 206), 'K': (28, 14, 8), 'p': (251, 170, 196), 'R': (244, 114, 182),
    'S': (40, 28, 62), 's': (54, 38, 84), 'T': (70, 50, 108), 'H': (124, 58, 237), 'h': (167, 139, 250),
    'G': (120, 110, 130), 'E': (255, 255, 255),
    # sleek device palette
    'c': (22, 19, 18), 'q': (32, 28, 26), 'Q': (44, 39, 36), 'r': (62, 55, 50), 'n': (96, 86, 80),
    'a': (230, 110, 40), 'A': (250, 150, 80), 'z': (150, 60, 20), 'e': (236, 228, 218), 'm': (150, 140, 132),
}


class C:
    def __init__(s, w, h):
        s.w, s.h = w, h
        s.g = [['.'] * w for _ in range(h)]

    def put(s, x, y, c):
        x, y = int(math.floor(x)), int(math.floor(y))
        if 0 <= x < s.w and 0 <= y < s.h:
            s.g[y][x] = c

    def get(s, x, y):
        x, y = int(math.floor(x)), int(math.floor(y))
        return s.g[y][x] if 0 <= x < s.w and 0 <= y < s.h else '.'

    def paint(s, ins, col):
        f = col if callable(col) else (lambda x, y: col)
        for y in range(s.h):
            for x in range(s.w):
                if ins(x + .5, y + .5):
                    c = f(x + .5, y + .5)
                    if c:
                        s.g[y][x] = c

    def ell(s, cx, cy, rx, ry, col, where=None):
        s.paint(lambda x, y: ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1 and (where is None or where(x, y)), col)

    def poly(s, pts, col, where=None):
        def ins(x, y):
            c = False
            for i in range(len(pts)):
                (x1, y1), (x2, y2) = pts[i], pts[(i + 1) % len(pts)]
                if (y1 > y) != (y2 > y) and x < (x2 - x1) * (y - y1) / (y2 - y1) + x1:
                    c = not c
            return c and (where is None or where(x, y))
        s.paint(ins, col)

    def rrect(s, x0, y0, x1, y1, r, col):
        def ins(x, y):
            if not (x0 <= x <= x1 and y0 <= y <= y1):
                return False
            cx = min(max(x, x0 + r), x1 - r); cy = min(max(y, y0 + r), y1 - r)
            return (x - cx) ** 2 + (y - cy) ** 2 <= r * r
        s.paint(ins, col)

    def outline(s, col='K'):
        filled = {(x, y) for y in range(s.h) for x in range(s.w) if s.g[y][x] != '.'}
        for y in range(s.h):
            for x in range(s.w):
                if s.g[y][x] == '.' and any((x + a, y + b) in filled for a, b in ((1, 0), (-1, 0), (0, 1), (0, -1))):
                    s.g[y][x] = col

    def png(s, scale=1, path=None):
        im = Image.new('RGBA', (s.w * scale, s.h * scale), (0, 0, 0, 0))
        p = im.load()
        for y in range(s.h):
            for x in range(s.w):
                c = s.g[y][x]
                if c != '.':
                    for a in range(scale):
                        for b in range(scale):
                            p[x * scale + a, y * scale + b] = PAL[c] + (255,)
        if path:
            im.save(path)
        return im


# frame geometry (native px); the app lays the live parts over the same coordinates
W, H = 290, 134
BODY = (2, 14, 287, 131)
STAGE = (10, 22, 118, 123)       # Pixie's window on the left (Pixie at 3x)
INFO_X = 132                    # song info / progress / controls start here


def frame():
    """A dark matte player. Fox cues stay subtle: two small angular ears on the top edge,
    and an orange 'tail' stripe sweeping along the bottom edge with a cream tip."""
    c = C(W, H)
    x0, y0, x1, y1 = BODY
    # ears (sharp, low, set toward the left like a fox peeking over the top)
    for ex in (28, 58):
        c.poly([(ex - 13, y0 + 3), (ex - 3, y0 - 13), (ex + 11, y0 + 3)], lambda x, y: 'Q' if x < ex - 3 else 'q')
        c.poly([(ex - 7, y0 + 2), (ex - 3, y0 - 7), (ex + 5, y0 + 2)], lambda x, y: 'a' if y < y0 - 2 else 'z')
    # body with a soft top highlight
    c.rrect(x0, y0, x1, y1, 9, lambda x, y: 'Q' if y < y0 + 2 else ('q' if y < y0 + 30 else 'c'))
    c.paint(lambda x, y: x0 + 10 < x < x1 - 10 and y0 < y < y0 + 1.2, 'r')
    # tail stripe: a clean line along the bottom edge, thick at the right and tapering left, cream tip
    for x in range(x1 - 8, x1 - 170, -1):
        t = (x1 - 8 - x) / 162
        th = 3 if t < 0.35 else (2 if t < 0.75 else 1)
        col = 'e' if t < 0.08 else ('A' if t < 0.2 else 'a')
        for k in range(th):
            c.put(x, y1 - 6 + k - th // 2, col)
    # stage for Pixie: inset, darker, with a faint warm glow at the floor
    sx0, sy0, sx1, sy1 = STAGE
    c.rrect(sx0 - 1, sy0 - 1, sx1 + 1, sy1 + 1, 6, 'r')
    c.rrect(sx0, sy0, sx1, sy1, 5, lambda x, y: 'c' if y < sy1 - 14 else 'q')
    c.ell((sx0 + sx1) / 2, sy1 - 4, 30, 4, 'Q', where=lambda x, y: sy0 < y < sy1)
    c.outline('c')
    return c


# ---------------------------------------------------------------- minimal pixel controls
def button(kind, big=False):
    n = 21 if big else 13
    c = C(n, n)
    m = n // 2
    col = 'c' if big else 'e'
    if big:  # orange rounded square
        c.rrect(0, 0, n - 1, n - 1, 5, lambda x, y: 'A' if y < 3 else 'a')
    if kind == 'play':
        c.poly([(m - 3, m - 5), (m - 3, m + 6), (m + 5, m + 0.5)], col)
    elif kind == 'pause':
        for dx in (-4, 1):
            c.paint(lambda x, y, dx=dx: m + dx <= x < m + dx + 3 and m - 5 <= y <= m + 5, col)
    else:
        sgn = 1 if kind == 'next' else -1
        c.poly([(m - 4 * sgn, m - 5), (m - 4 * sgn, m + 6), (m + 3 * sgn, m + 0.5)], col)
        c.paint(lambda x, y: min(m + 3 * sgn, m + 5 * sgn) <= x <= max(m + 3 * sgn, m + 5 * sgn) and m - 5 <= y <= m + 5, col)
    return c


def paw_knob():
    """Progress knob: a small cream paw print."""
    c = C(9, 9)
    c.ell(4.5, 6, 2.8, 2.3, 'e')
    for x, y in ((1.6, 3), (3.5, 1.5), (5.5, 1.5), (7.4, 3)):
        c.ell(x, y, 0.9, 1, 'e')
    return c


# ---------------------------------------------------------------- tiny pixel font (5x7) for the mock
FONT = {
    'A': '01110100011000111111100011000110001', 'B': '11110100011000111110100011000111110', 'C': '01111100001000010000100001000001111',
    'D': '11110100011000110001100011000111110', 'E': '11111100001000011110100001000011111', 'G': '01111100001000010011100011000101111',
    'H': '10001100011000111111100011000110001', 'I': '11111001000010000100001000010011111', 'L': '10000100001000010000100001000011111',
    'M': '10001110111010110101100011000110001', 'N': '10001110011010110011100011000110001', 'O': '01110100011000110001100011000101110',
    'P': '11110100011000111110100001000010000', 'R': '11110100011000111110101001001010001', 'S': '01111100001000001110000010000111110',
    'T': '11111001000010000100001000010000100', 'U': '10001100011000110001100011000101110', 'W': '10001100011000110101101011101110001',
    'Y': '10001100010101000100001000010000100', 'X': '10001100010101000100010101000110001', 'K': '10001100101010011000101001001010001',
    'F': '11111100001000011110100001000010000', 'V': '10001100011000110001100010101000100', 'Z': '11111000010001000100010001000011111',
    '0': '01110100011001110101110011000101110', '1': '00100011000010000100001000010001110', '2': '01110100010000100010001000100011111',
    '3': '11110000010000101110000010000111110', '4': '00010001100101010010111110001000010', '5': '11111100001111000001000011000101110',
    '7': '11111000010001000100010000100001000', ':': '00000001000010000000001000010000000', ' ': '0' * 35, '·': '00000000000010000000000000000000000',
    '-': '00000000000000011111000000000000000', "'": '00100001000000000000000000000000000',
}


def text(c, s, x, y, col):
    for ch in s.upper():
        bits = FONT.get(ch, FONT[' '])
        for i, b in enumerate(bits):
            if b == '1':
                c.put(x + i % 5, y + i // 5, col)
        x += 6
    return x


def recolour_phones(im):
    """Giant Pixie's headphones in the device's colours: matte black with orange rings."""
    px = im.load()
    for y in range(im.height):
        for x in range(im.width):
            r, g, b, a_ = px[x, y]
            if a_ and (r, g, b) == (76, 29, 149):
                px[x, y] = (70, 62, 58, 255)
            elif a_ and (r, g, b) == (124, 58, 237):
                px[x, y] = (120, 110, 104, 255)
            elif a_ and (r, g, b) == (167, 139, 250):
                px[x, y] = (230, 110, 40, 255)
            elif a_ and (r, g, b) in ((244, 114, 182), (251, 170, 196)):  # no blush
                px[x, y] = (234, 88, 12, 255) if (r, g, b) == (244, 114, 182) else (154, 52, 18, 255)
    return im


def mock():
    c = frame()
    sx0, sy0, sx1, sy1 = STAGE
    base = c.png(1)
    # classic 32px Pixie with headphones, at 2x so its pixels are chunky like the player's
    fox = recolour_phones(Image.open(os.path.join(HERE, 'pixie_phones_blink.png')).convert('RGBA'))
    fox = fox.resize((96, 96), Image.NEAREST)
    base.alpha_composite(fox, ((sx0 + sx1) // 2 - 51, sy1 - 99))
    o = C(W, H)
    x = INFO_X
    text(o, 'ANGHAMI', x, 30, 'n')
    text(o, 'SONG TITLE', x, 46, 'e')
    text(o, 'ARTIST NAME', x, 57, 'm')
    py = 76
    o.paint(lambda px_, py_: x <= px_ <= W - 14 and py <= py_ <= py + 1, 'r')
    o.paint(lambda px_, py_: x <= px_ <= x + 52 and py <= py_ <= py + 1, 'a')
    text(o, '1:12', x, py + 7, 'n')
    text(o, '3:45', W - 37, py + 7, 'n')
    base.alpha_composite(o.png(1))
    base.alpha_composite(paw_knob().png(1), (x + 48, py - 4))
    cy = 102
    for kind, big, bx in (('prev', False, x + 46), ('pause', True, x + 66), ('next', False, x + 94)):
        base.alpha_composite(button(kind, big).png(1), (bx, cy - (4 if big else 0)))
    big = base.resize((W * 3, H * 3), Image.NEAREST)
    bg = Image.new('RGBA', (W * 3 + 60, H * 3 + 60), (14, 12, 12, 255))
    bg.alpha_composite(big, (30, 30))
    bg.save(os.path.join(HERE, 'player-mock.png'))


def main():
    os.makedirs(M, exist_ok=True)
    frame().png(1, os.path.join(M, 'player.png'))
    for k in ('play', 'pause'):
        button(k, True).png(1, os.path.join(M, f'btn_{k}.png'))
    for k in ('prev', 'next'):
        button(k).png(1, os.path.join(M, f'btn_{k}.png'))
    paw_knob().png(1, os.path.join(M, 'knob.png'))
    # Pixie with the device's grey headphones: eyes open (paused) and eyes shut (vibing)
    for src, dst in (('pixie_phones.png', 'stage_open.png'), ('pixie_phones_blink.png', 'stage_shut.png')):
        recolour_phones(Image.open(os.path.join(HERE, src)).convert('RGBA')).save(os.path.join(M, dst))
    mock()


if __name__ == '__main__':
    main()
    print('ok')
