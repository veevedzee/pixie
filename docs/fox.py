"""Pixie fox sprite (32x32, sitting, looking right). Usage: python fox.py out.png size [tile]"""
import struct, sys, zlib

N = 32
O, L, D, W, K, P = 'O', 'L', 'D', 'W', 'K', 'P'  # orange, light, dark, white, outline, paw
COL = {O: (234, 88, 12), L: (251, 146, 60), D: (154, 52, 18), W: (250, 245, 240), K: (28, 14, 8), P: (60, 30, 20)}
g = [['.'] * N for _ in range(N)]

def ell(cx, cy, rx, ry, c, where=lambda x, y: True):
    for y in range(N):
        for x in range(N):
            if ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1 and where(x, y):
                g[y][x] = c

def tri(a, b, c, col):
    def side(p, q, r): return (p[0] - r[0]) * (q[1] - r[1]) - (q[0] - r[0]) * (p[1] - r[1])
    for y in range(N):
        for x in range(N):
            pt = (x + .5, y + .5)
            d1, d2, d3 = side(pt, a, b), side(pt, b, c), side(pt, c, a)
            if not ((d1 < 0 or d2 < 0 or d3 < 0) and (d1 > 0 or d2 > 0 or d3 > 0)):
                g[y][x] = col

def put(x, y, c): g[y][x] = c

# tail: curls around the front, white tip on the left
ell(11, 26, 9, 3.6, O)
ell(11, 25, 8, 2.2, L, lambda x, y: y <= 24)
ell(3.5, 26, 2.6, 3.0, W)
# body (sitting upright) + shaded back
ell(15, 19, 6, 8.5, O)
ell(11.5, 19, 2.5, 7, D, lambda x, y: x <= 11)
# white chest
ell(19.5, 18, 2.6, 5.5, W, lambda x, y: g[y][x] != '.')
# front legs with dark paws
for x in (17, 18, 20, 21):
    for y in range(22, 29):
        put(x, y, P if y >= 27 else O)
# re-draw tail tip over legs base so it wraps in front
ell(11, 27, 9, 2.2, O, lambda x, y: x <= 16)
ell(3.5, 26.5, 2.6, 2.6, W)
# ears first so the head overlaps their base: back ear, then front ear, both with dark insides
tri((14.8, 8), (18.4, 6), (15.6, 2.2), O)
tri((15.8, 7.2), (17.6, 6.2), (16, 3.8), D)
tri((18.6, 6), (22.8, 6.8), (21.2, 1.8), O)
tri((19.8, 6.2), (21.9, 6.5), (21, 3.6), D)
# head
ell(19.5, 10, 5.4, 4.8, O)
ell(18.5, 7.6, 3.2, 1.3, L)
# snout pointing right, white underside
tri((22.5, 8.5), (22.5, 13.5), (29.5, 11.5), O)
tri((20, 11.5), (22.5, 14.5), (29.5, 11.8), W)
ell(19.5, 13, 3.2, 1.7, W, lambda x, y: g[y][x] != '.' and x >= 17)
# eye (with a highlight), nose
put(22, 9, K); put(23, 9, K); put(22, 10, K); put(23, 10, W)
put(29, 11, K)

# auto outline: empty pixels touching the sprite become outline
filled = {(x, y) for y in range(N) for x in range(N) if g[y][x] != '.'}
for y in range(N):
    for x in range(N):
        if g[y][x] == '.' and any((x + dx, y + dy) in filled for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1))):
            g[y][x] = K

def png(path, size, tile):
    bg = (58, 46, 39) if tile else None
    pad = int(size * 0.08) if tile else 0
    px = (size - 2 * pad) // N
    off = (size - N * px) // 2
    rad = size * 0.22 / 2
    rows = []
    for Y in range(size):
        row = bytearray([0])
        for X in range(size):
            c, a = (0, 0, 0), 0
            if tile:
                m = size * 0.03
                cx = min(max(X, m + rad), size - m - rad); cy = min(max(Y, m + rad), size - m - rad)
                if m <= X < size - m and m <= Y < size - m and (X - cx) ** 2 + (Y - cy) ** 2 <= rad ** 2:
                    c, a = bg, 255
            gx, gy = (X - off) // px, (Y - off) // px
            if 0 <= gx < N and 0 <= gy < N and X >= off and Y >= off and g[gy][gx] != '.':
                c, a = COL[g[gy][gx]], 255
            row += bytes(c) + bytes([a])
        rows.append(bytes(row))
    raw = zlib.compress(b''.join(rows), 9)
    def chunk(t, d): return struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d))
    open(path, 'wb').write(b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', size, size, 8, 6, 0, 0, 0)) + chunk(b'IDAT', raw) + chunk(b'IEND', b''))

if __name__ == '__main__':
    png(sys.argv[1], int(sys.argv[2]), len(sys.argv) > 3)
    print('\n'.join(''.join(r) for r in g))
