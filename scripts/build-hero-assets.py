from PIL import Image
import numpy as np, os
from scipy import ndimage

SRC='/Users/yogeshgurani/Downloads/atlas_oak_individual_assets'
OUT='/Users/yogeshgurani/e-commerce-basic-fl/public/hero'
for d in ('models','accessories','sneakers','fabric'):
    os.makedirs(f'{OUT}/{d}', exist_ok=True)

# ---------- helpers ----------
def load(p):
    return np.array(Image.open(p).convert('RGBA'))

def keep_largest(a, thr=25, keep_frac=None):
    """Drop every alpha blob except the dominant one (removes neighbouring artwork)."""
    m = a[...,3] > thr
    lab, n = ndimage.label(m, np.ones((3,3)))
    if n <= 1: return a
    sizes = ndimage.sum(m, lab, range(1, n+1))
    big = sizes.max()
    if keep_frac is None:
        keep = {int(np.argmax(sizes))+1}
    else:
        keep = {i+1 for i,s in enumerate(sizes) if s >= big*keep_frac}
    out = a.copy()
    mask = np.isin(lab, list(keep))
    out[~mask, 3] = 0
    return out

def trim(a, thr=18, pad=2):
    ys, xs = np.where(a[...,3] > thr)
    y0,y1 = max(ys.min()-pad,0), min(ys.max()+1+pad, a.shape[0])
    x0,x1 = max(xs.min()-pad,0), min(xs.max()+1+pad, a.shape[1])
    return a[y0:y1, x0:x1]

def fit_canvas(a, cw, ch, cover=0.88, anchor='center'):
    """Uniform scale + centre on a fixed canvas — same visual box for every variant."""
    a = trim(a)
    h, w = a.shape[:2]
    s = min(cw*cover/w, ch*cover/h)
    nw, nh = max(int(round(w*s)),1), max(int(round(h*s)),1)
    im = Image.fromarray(a).resize((nw, nh), Image.LANCZOS)
    canvas = Image.new('RGBA', (cw, ch), (0,0,0,0))
    x = (cw-nw)//2
    y = (ch-nh)//2 if anchor=='center' else ch-nh
    canvas.paste(im, (x,y), im)
    return canvas

def hue_rotate(a, deg, sat_mul=1.0, val_mul=1.0):
    rgb = a[...,:3].astype(np.float32)/255.0
    mx = rgb.max(2); mn = rgb.min(2); d = mx-mn
    h = np.zeros_like(mx); r,g,b = rgb[...,0],rgb[...,1],rgb[...,2]; m = d>1e-6
    i = m&(mx==r); h[i] = ((g-b)[i]/d[i])%6
    i = m&(mx==g); h[i] = ((b-r)[i]/d[i])+2
    i = m&(mx==b); h[i] = ((r-g)[i]/d[i])+4
    h = (h/6 + deg/360.0) % 1.0
    s = np.where(mx>0, d/np.maximum(mx,1e-6), 0)*sat_mul
    v = mx*val_mul
    i6 = np.floor(h*6)%6; f = h*6-np.floor(h*6)
    p = v*(1-s); q = v*(1-f*s); t = v*(1-(1-f)*s)
    out = np.zeros_like(rgb)
    for k,(rr,gg,bb) in enumerate([(v,t,p),(q,v,p),(p,v,t),(p,q,v),(t,p,v),(v,p,q)]):
        sel = i6==k
        out[...,0][sel]=rr[sel]; out[...,1][sel]=gg[sel]; out[...,2][sel]=bb[sel]
    res = a.copy(); res[...,:3] = np.clip(out,0,1)*255
    return res

def save(im, path, q=90):
    if isinstance(im, np.ndarray): im = Image.fromarray(im)
    im.save(path, 'WEBP', quality=q, method=6)
    return im.size, os.path.getsize(path)//1024

report = []

# ---------- 1. MODELS: clean + normalise framing ----------
# Person box measured from the gridded render (fraction of image w/h).
MODELS = {
  'male':   dict(file=f'{SRC}/01_models/male_model_with_surrounding_fabric.png',
                 person=(0.28, 0.00, 0.58, 0.985)),
  'female': dict(file=f'{SRC}/01_models/female_model_with_surrounding_fabric.png',
                 person=(0.40, 0.005, 0.72, 0.972)),
}
CW, CH = 900, 980
TARGET_CX, TARGET_TOP, TARGET_H = CW*0.5, 26, 928

for name, cfg in MODELS.items():
    a = keep_largest(load(cfg['file']))
    h, w = a.shape[:2]
    px0, py0, px1, py1 = cfg['person']
    pcx = (px0+px1)/2*w
    ptop, pbot = py0*h, py1*h
    scale = TARGET_H/(pbot-ptop)
    im = Image.fromarray(a).resize((int(round(w*scale)), int(round(h*scale))), Image.LANCZOS)
    canvas = Image.new('RGBA', (CW, CH), (0,0,0,0))
    ox = int(round(TARGET_CX - pcx*scale))
    oy = int(round(TARGET_TOP - ptop*scale))
    canvas.paste(im, (ox, oy), im)
    sz, kb = save(canvas, f'{OUT}/models/model-{name}.webp', 88)
    report.append(f'models/model-{name}.webp {sz} {kb}KB')

# ---------- 2. ACCESSORIES ----------
ACC = [
  ('watch-silver-chronograph', f'{SRC}/02_watches/watch_silver_chronograph.png', 0.90),
  ('ring-gold',                f'{SRC}/03_rings/gold_ring.png',                  0.56),
  ('ring-silver',              f'{SRC}/03_rings/silver_ring.png',                0.54),
  ('ring-black-large',         f'{SRC}/03_rings/black_ring_large.png',           0.60),
  ('ring-black-small',         f'{SRC}/03_rings/black_ring_small.png',           0.52),
  ('bracelet-black-silver',    f'{SRC}/04_bracelets/black_silver_bracelet.png',  0.80),
  ('bracelet-silver-chain',    f'{SRC}/04_bracelets/silver_chain_bracelet.png',  0.72),
]
for name, path, cover in ACC:
    a = keep_largest(load(path))
    im = fit_canvas(a, 520, 520, cover=cover)
    sz, kb = save(im, f'{OUT}/accessories/{name}.webp')
    report.append(f'accessories/{name}.webp {sz} {kb}KB')

# ---------- 3. SNEAKERS ----------
REF = f'{SRC}/07_reference_sheets/a_clean_high_end_modern_ecommerce_hero_banner_co.png'
S = load(REF); F = S.astype(np.float32)
rgbf = F[...,:3]/255.0; alf = F[...,3]>25
mxf = rgbf.max(2); mnf = rgbf.min(2); dd = mxf-mnf
satf = np.where(mxf>0, dd/np.maximum(mxf,1e-6), 0); valf = mxf
cream = alf & (satf<0.13) & (valf>0.72)
sub = np.zeros_like(cream); sub[160:460, 40:520] = cream[160:460, 40:520]
lab,n = ndimage.label(sub, np.ones((3,3)))
sizes = ndimage.sum(sub, lab, range(1,n+1))
sel = lab == int(np.argmax(sizes))+1
sel = ndimage.binary_closing(sel, np.ones((5,5)))
white_sneaker = S.copy(); white_sneaker[~sel,3] = 0
white_sneaker = trim(white_sneaker)

SNEAK = [('sneaker-white', white_sneaker)]
for n_, p in [('sneaker-black-white', 'black_white_sneaker'),
              ('sneaker-beige',       'beige_sneaker'),
              ('sneaker-pink',        'pink_sneaker'),
              ('sneaker-blue-white',  'white_blue_sneaker')]:
    SNEAK.append((n_, keep_largest(load(f'{SRC}/05_sneakers/{p}.png'))))

for name, arr in SNEAK:
    im = fit_canvas(arr, 640, 460, cover=0.92)
    sz, kb = save(im, f'{OUT}/sneakers/{name}.webp')
    report.append(f'sneakers/{name}.webp {sz} {kb}KB')

# ---------- 4. FABRIC ----------
FAB = [('fabric-black',  'black_fabric_ribbon'),
       ('fabric-white',  'white_fabric_ribbon'),
       ('fabric-pink',   'pink_fabric_ribbon'),
       ('fabric-purple', 'purple_fabric_ribbon')]
purple_clean = None
for name, p in FAB:
    a = keep_largest(load(f'{SRC}/06_fabric/{p}.png'))
    a = trim(a)
    if name == 'fabric-purple': purple_clean = a.copy()
    sz, kb = save(Image.fromarray(a), f'{OUT}/fabric/{name}.webp')
    report.append(f'fabric/{name}.webp {sz} {kb}KB')

# blue ribbon derived from the purple one (no blue ribbon ships in the folder)
blue = hue_rotate(purple_clean, -62, sat_mul=0.92, val_mul=1.02)
sz, kb = save(Image.fromarray(blue), f'{OUT}/fabric/fabric-blue.webp')
report.append(f'fabric/fabric-blue.webp {sz} {kb}KB  (derived: purple hue-rotated)')

print('\n'.join(report))
print('\nTOTAL', sum(os.path.getsize(os.path.join(r,f)) for r,_,fs in os.walk(OUT) for f in fs)//1024, 'KB')
