"""Mock-up of the Anghami mini player (for approval before coding). Run: python docs/player_mock.py"""
import os
from PIL import Image, ImageDraw, ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))
M = os.path.join(HERE, '..', 'src', 'sprites', 'music')

def font(size, bold=False):
    for name in (('segoeuib.ttf' if bold else 'segoeui.ttf'), 'arial.ttf'):
        try:
            return ImageFont.truetype(name, size)
        except OSError:
            pass
    return ImageFont.load_default()

W, H = 820, 470
im = Image.new('RGBA', (W, H), (24, 20, 18, 255))
d = ImageDraw.Draw(im)
# panel
d.rounded_rectangle((20, 20, W - 20, H - 20), 26, fill=(38, 31, 28, 255), outline=(70, 58, 52, 255), width=2)
# stage behind the fox: soft purple glow + floor
d.rounded_rectangle((44, 44, 404, H - 44), 20, fill=(48, 36, 70, 255))
d.ellipse((90, 330, 360, 380), fill=(36, 26, 54, 255))
fox = Image.open(os.path.join(M, 'giant_vibe_a.png')).resize((288, 288), Image.NEAREST)
im.alpha_composite(fox, (80, 82))
for name, xy in (('note1', (330, 90)), ('note2', (76, 130)), ('note1', (352, 220))):
    n = Image.open(os.path.join(M, name + '.png'))
    im.alpha_composite(n.resize((n.width * 3, n.height * 3), Image.NEAREST), xy)
# right side: tag, album art, text, progress, controls
x0 = 432
d.text((x0, 52), 'NOW PLAYING · ANGHAMI', font=font(14, True), fill=(167, 139, 250))
d.rounded_rectangle((x0, 84, x0 + 92, 176), 12, fill=(124, 58, 237))
n2 = Image.open(os.path.join(M, 'note2.png')); im.alpha_composite(n2.resize((n2.width * 4, n2.height * 4), Image.NEAREST), (x0 + 20, 106))
d.text((x0 + 108, 96), 'Song title here', font=font(26, True), fill=(250, 245, 240))
d.text((x0 + 108, 134), 'Artist name', font=font(18), fill=(180, 168, 160))
# progress
d.rounded_rectangle((x0, 214, W - 48, 222), 4, fill=(70, 58, 52))
d.rounded_rectangle((x0, 214, x0 + 140, 222), 4, fill=(234, 88, 12))
paw = Image.open(os.path.join(HERE, '..', 'src', 'sprites', 'music', 'note1.png'))
d.ellipse((x0 + 132, 210, x0 + 148, 226), fill=(251, 146, 60), outline=(28, 14, 8), width=2)
d.text((x0, 232), '1:12', font=font(14), fill=(180, 168, 160))
d.text((W - 84, 232), '3:45', font=font(14), fill=(180, 168, 160))
# controls
cy = 320
for cx, r, glyph, main in ((x0 + 60, 26, '⏮', False), (x0 + 160, 40, '⏸', True), (x0 + 260, 26, '⏭', False)):
    d.ellipse((cx - r, cy - r, cx + r, cy + r), fill=(234, 88, 12) if main else (58, 48, 44), outline=(28, 14, 8), width=2)
    w = (fill := (255, 255, 255))
    if glyph == '⏸':
        d.rectangle((cx - 10, cy - 14, cx - 3, cy + 14), fill=fill); d.rectangle((cx + 3, cy - 14, cx + 10, cy + 14), fill=fill)
    else:
        sgn = -1 if glyph == '⏮' else 1
        d.polygon([(cx - 7 * sgn, cy - 9), (cx - 7 * sgn, cy + 9), (cx + 5 * sgn, cy)], fill=fill)
        d.rectangle(sorted([cx + 5 * sgn, cx + 8 * sgn]) [0:1] + [cy - 9] + sorted([cx + 5 * sgn, cx + 8 * sgn])[1:] + [cy + 9], fill=fill)
d.text((x0, 392), 'Pixie bobs to the beat while it plays · naps when paused', font=font(14), fill=(140, 128, 120))
im.save(os.path.join(HERE, 'player-mock.png'))
print('ok')
