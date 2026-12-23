"""How far things on the app's screen are from where a real window shows them, in mm, measured in Blender's pictures; and the film.
python tests/window/compare.py <name>=<caption> ...   after show.mjs"""
import colorsys, json, os, sys
import numpy as np
from PIL import Image, ImageDraw, ImageFont
here = os.path.dirname(os.path.abspath(__file__)); D = os.path.join(here, '../out/window/show'); film = json.load(open(os.path.join(D, '../head.json'))); picked = json.load(open(os.path.join(D, 'pick.json'))); pick = picked['pick']
args = [a.split('=', 1) for a in sys.argv[1:]]; names = [a[0] for a in args]
HUE = {'red': (0, .045), 'yellow': (.155, .06), 'green': (.35, .09), 'blue': (.64, .05), 'magenta': (.86, .06)}
DEPTH = {b['name']: b['at'][2] for b in json.load(open(os.path.join(here, 'things.json')))['balls']}
def find(name, i):
    a = np.asarray(Image.open(os.path.join(D, name, '%05d.png' % i)).convert('RGB'), float) / 255; mx, mn = a.max(2), a.min(2); d = mx - mn + 1e-9; r, g, b = a[..., 0], a[..., 1], a[..., 2]
    h = np.where(mx == r, ((g - b) / d) % 6, np.where(mx == g, (b - r) / d + 2, (r - g) / d + 4)) / 6; strong = (d / (mx + 1e-9) > .5) & (mx > .3); out = {}
    for k, (c, w) in HUE.items():
        m = strong & (np.abs((h - c + .5) % 1 - .5) < w); y, x = np.nonzero(m)
        if len(x) < 40: continue
        # the ball itself, not a stray reflection: what lies around the median
        q = np.hypot(x - np.median(x), y - np.median(y)) < 18; x, y = x[q], y[q]
        out[k] = ((x.min() + x.max()) / 2, (y.min() + y.max()) / 2, x.max() - x.min(), y.max() - y.min())
    return out
W = Image.open(os.path.join(D, 'real', '00000.png')).size[0]; off = {n: {k: [] for k in HUE} for n in names}; shown = {n: [] for n in names}
for i in range(len(pick)):
    real = find('real', i); mm = 2 * np.tan(np.radians(21)) * np.linalg.norm(picked['eyes'][i]) / W * 1000
    for n in names:
        got = find(n, i); e = []
        for k in real:
            # half hidden balls have no middle: both must be round
            if k in got and all(abs(b[2] - b[3]) <= 3 for b in (real[k], got[k])): e.append(np.hypot(got[k][0] - real[k][0], got[k][1] - real[k][1]) * mm); off[n][k].append(e[-1])
        shown[n].append(np.mean(e) if e else np.nan)
print('Off by, mm on the screen (middle, worst twentieth; pictures compared)')
for n in names: print(n.ljust(12), '   '.join(f"{k} {-DEPTH[k] * 100:.0f} cm: {np.median(v):.1f}, {np.percentile(v, 95):.1f} ({len(v)})" for k, v in off[n].items() if v), '   all:', '%.1f' % np.median(np.concatenate([v for v in off[n].values()])))
part = lambda f: next(p['name'] for p in film['parts'] if p['from'] <= f < p['to'])
font = ImageFont.truetype('segoeui.ttf', 22); to = os.path.join(D, 'side'); os.makedirs(to, exist_ok=True); H = Image.open(os.path.join(D, 'real', '00000.png')).size[1]
for i in range(len(pick)):
    o = Image.new('RGB', (W * (1 + len(names)), H + 44), (8, 10, 14)); d = ImageDraw.Draw(o)
    for k, (n, text) in enumerate([('real', f'Real window (Blender): {part(pick[i])}')] + args):
        o.paste(Image.open(os.path.join(D, n, '%05d.png' % i)), (W * k, 44)); v = shown[n][i] if n in shown else np.nan
        d.text((W * k + 14, 7), text + ('' if v != v else f'   off by {v:.0f} mm'), font=font, fill=(228, 251, 255))
    o.save(os.path.join(to, '%05d.jpg' % i), quality=94)
