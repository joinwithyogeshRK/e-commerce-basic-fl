/**
 * Applies one house grade across every catalogue photograph.
 *
 * ── The problem it solves ─────────────────────────────────────────────────
 * The catalogue is stock photography from three dozen different photographers,
 * and measured across the set the spread was: mean luminance 7 → 215,
 * saturation 3 → 57, colour temperature -17 → +43. A near-white studio shot
 * sitting next to a near-black one on a #0B0B0B page does not read as a brand
 * with a point of view; it reads as a page that is broken.
 *
 * No amount of re-picking individual photographs fixes that, because the
 * problem is the variance, not any one image. Every real brand working from
 * mixed sources grades them to a house look. This is that step.
 *
 * ── What it does ──────────────────────────────────────────────────────────
 * Per image, measured then corrected toward a shared target:
 *
 *   1. luminance   — gamma toward the target mean, clamped so nothing is
 *                    pushed so far it posterises
 *   2. colour cast — the red/blue imbalance pulled toward neutral, which is
 *                    what makes a sunlit field and a cold studio sit together
 *   3. saturation  — toward a common, slightly muted target
 *   4. contrast    — a soft S-curve, the same one for every image
 *   5. vignette    — a gentle radial falloff that seats every frame against
 *                    the dark page instead of punching a white hole in it
 *
 * Originals are never overwritten: they stay in `public/catalog/` and the
 * graded copies are written to `public/catalog/graded/`, so the look can be
 * retuned or abandoned without re-downloading anything.
 *
 * Usage:  node scripts/grade-catalogue-images.mjs
 *         node scripts/grade-catalogue-images.mjs --measure   (report only)
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');

// Python with Pillow does the pixel work; Node does the orchestration. Keeping
// the maths in one place beats hand-rolling convolution in JavaScript.
const PY = String.raw`
import glob, math, os, sys
from PIL import Image, ImageEnhance, ImageFilter

SRC = "public/catalog"
OUT = os.path.join(SRC, "graded")
MEASURE = "--measure" in sys.argv

# The house look. Mid-dark, barely saturated, neutral.
TARGET_L   = 104.0
TARGET_SAT = 20.0
TARGET_WARM = 2.0

os.makedirs(OUT, exist_ok=True)

def stats(im):
    s = im.resize((72, 108))
    px = list(s.getdata())
    n = len(px)
    L = sum(0.299*r + 0.587*g + 0.114*b for r, g, b in px) / n
    sat = sum(max(p) - min(p) for p in px) / n
    warm = sum(r - b for r, g, b in px) / n
    return L, sat, warm

def is_flat_background(im):
    """True for a studio shot on seamless paper.

    Sampled at the four corners: if they are all close to each other and
    internally uniform, the subject is floating on a flat ground. Those must
    NOT be vignetted — a radial falloff on seamless white reads as four dirty
    smudges in the corners, which is exactly how a cheap filter looks.
    """
    w, h = im.size
    k = max(8, min(w, h) // 20)
    patches = [
        im.crop((0, 0, k, k)), im.crop((w - k, 0, w, k)),
        im.crop((0, h - k, k, h)), im.crop((w - k, h - k, w, h)),
    ]
    means = []
    for patch in patches:
        px = list(patch.getdata())
        n = len(px)
        m = tuple(sum(c[i] for c in px) / n for i in range(3))
        var = sum((c[0] - m[0]) ** 2 for c in px) / n
        if var > 620:          # busy corner -> not seamless
            return False
        means.append(m)
    # All four corners within a narrow band of one another.
    spread = max(max(m) for m in means) - min(min(m) for m in means)
    # Generous: a seamless ground with a cast shadow in one corner is still
    # a seamless ground, and vignetting it looks like a smudge.
    return spread < 70


# Regrounding is applied by name, not by detection.
#
# Foreground coverage was tried as the discriminator and does not work: the
# bottle packshot covers 20.5% of its frame and a man on a stool covers 19.3%.
# Keying a person off seamless paper leaves a halo through their hair, which
# is worse than the bright background it fixes — so the only images keyed are
# ones with no person in them, listed here and checked by eye.
REGROUND = {
    "a-bottle-steel.jpg",
    "a-tote-canvas.jpg",
    "a-socks-crew.jpg",
    "a-towel-gym.jpg",
}


def reground(im, target=(18, 18, 18)):
    """Replaces a seamless studio background with the storefront's own ground.

    On a #0B0B0B page a white-seamless packshot is a bright hole: the grid
    reads as two different websites stacked on each other. Vignetting it made
    that worse, so instead the background itself is keyed out and replaced.

    The key is distance from the sampled corner colour, softened over a band
    so the product's edge feathers into the new ground instead of cutting
    against it. Anything that is actually the product stays exactly as shot.
    """
    w, h = im.size
    k = max(8, min(w, h) // 20)
    corners = [
        im.crop((0, 0, k, k)), im.crop((w - k, 0, w, k)),
        im.crop((0, h - k, k, h)), im.crop((w - k, h - k, w, h)),
    ]
    px = [p for c in corners for p in c.getdata()]
    bg = tuple(sum(p[i] for p in px) / len(px) for i in range(3))

    # Only worth doing when the ground is lighter than the page. A dark
    # seamless already sits fine and keying it would eat the product.
    if sum(bg) / 3 < 95:
        return im

    small = im.resize((w // 4, h // 4), Image.BILINEAR)
    sp = small.load()
    mask = Image.new("L", small.size)
    mp = mask.load()
    # Softened over a band: inside -> background, outside -> product.
    near, far = 26.0, 72.0
    for y in range(small.size[1]):
        for x in range(small.size[0]):
            r, g, b = sp[x, y]
            d = math.sqrt((r - bg[0]) ** 2 + (g - bg[1]) ** 2 + (b - bg[2]) ** 2)
            if d <= near:
                mp[x, y] = 0
            elif d >= far:
                mp[x, y] = 255
            else:
                mp[x, y] = int(255 * (d - near) / (far - near))
    mask = mask.resize((w, h), Image.BICUBIC).filter(ImageFilter.GaussianBlur(2.5))

    ground = Image.new("RGB", (w, h), target)
    return Image.composite(im, ground, mask)


def vignette(im, strength=0.30):
    w, h = im.size
    mask = Image.new("L", (w, h), 0)
    px = mask.load()
    cx, cy = w / 2, h / 2
    maxd = math.hypot(cx, cy)
    # Computed on a small grid and scaled up: a per-pixel loop at 1400x2100
    # takes seconds per image for a falloff that is smooth by definition.
    gw, gh = 64, 96
    small = Image.new("L", (gw, gh))
    sp = small.load()
    for y in range(gh):
        for x in range(gw):
            fx = (x + 0.5) / gw * w
            fy = (y + 0.5) / gh * h
            d = math.hypot(fx - cx, fy - cy) / maxd
            # Flat through the middle, falling away only near the corners.
            f = max(0.0, (d - 0.55) / 0.45)
            sp[x, y] = int(255 * (1 - strength * f * f))
    mask = small.resize((w, h), Image.BICUBIC)
    black = Image.new("RGB", (w, h), (0, 0, 0))
    return Image.composite(im, black, mask)

def scurve(im, amount=0.14):
    lut = []
    for i in range(256):
        x = i / 255.0
        # Smoothstep blended with identity: lifts contrast without clipping.
        s = x * x * (3 - 2 * x)
        lut.append(int(max(0, min(255, round(255 * ((1 - amount) * x + amount * s))))))
    return im.point(lut * 3)

rows = []
flat_count = 0
files = sorted(f for f in glob.glob(os.path.join(SRC, "*.jpg")))
for f in files:
    im = Image.open(f).convert("RGB")
    L, sat, warm = stats(im)
    rows.append((os.path.basename(f), L, sat, warm))
    flat = is_flat_background(im)
    if flat:
        flat_count += 1

    if MEASURE:
        continue

    # 1. luminance toward target, as gamma. Clamped: a photograph that needs
    #    more than this to reach the target is a different photograph, and
    #    the report at the end names any that are still outside the band.
    g = math.log(max(TARGET_L, 1) / 255.0) / math.log(max(L, 1) / 255.0)
    # Flat studio shots keep more of their own exposure: the product is lit
    # the way the photographer intended and dragging a white seamless to a
    # mid-grey mean just makes it look underexposed.
    g = max(0.50, min(2.40, g)) if not flat else max(0.80, min(1.30, g))
    lut = [int(max(0, min(255, round(255 * ((i / 255.0) ** g))))) for i in range(256)]
    im = im.point(lut * 3)

    # 2. colour cast toward neutral, applied as separate red/blue gains so a
    #    warm field and a cold studio converge rather than both going grey.
    L2, sat2, warm2 = stats(im)
    drift = warm2 - TARGET_WARM
    gain = max(-16.0, min(16.0, drift)) / 255.0 * 0.9
    r_lut = [int(max(0, min(255, round(i * (1 - gain))))) for i in range(256)]
    b_lut = [int(max(0, min(255, round(i * (1 + gain))))) for i in range(256)]
    g_lut = list(range(256))
    im = im.point(r_lut + g_lut + b_lut)

    # 3. saturation toward a common, slightly muted target
    L3, sat3, warm3 = stats(im)
    factor = 1.0 if sat3 < 1 else TARGET_SAT / sat3
    im = ImageEnhance.Color(im).enhance(max(0.55, min(1.25, factor)))

    # 4. The same curve for every frame — the cheapest half of "one shoot".
    im = scurve(im)

    # 5. Falloff only where there is a scene to fall off. On seamless studio
    #    backgrounds it is skipped entirely; the first pass vignetted them and
    #    the bottle and the tote came back with dirty corners.
    if os.path.basename(f) in REGROUND:
        # Seamless studio ground -> the storefront's ground.
        im = reground(im)
    elif not flat:
        im = vignette(im)

    im.save(os.path.join(OUT, os.path.basename(f)), quality=84, optimize=True)

# Report the spread before and after, because "looks better" is not a result.
import statistics
Ls = [r[1] for r in rows]
print(f"  before: L {min(Ls):.0f}-{max(Ls):.0f} (stdev {statistics.stdev(Ls):.1f})")

if not MEASURE:
    after = []
    for f in sorted(glob.glob(os.path.join(OUT, "*.jpg"))):
        after.append(stats(Image.open(f).convert("RGB")))
    Ls2 = [a[0] for a in after]
    S2 = [a[1] for a in after]
    W2 = [a[2] for a in after]
    print(f"  after:  L {min(Ls2):.0f}-{max(Ls2):.0f} (stdev {statistics.stdev(Ls2):.1f})")
    print(f"          sat {min(S2):.0f}-{max(S2):.0f}   warm {min(W2):+.0f}..{max(W2):+.0f}")
    names = [os.path.basename(f) for f in sorted(glob.glob(os.path.join(OUT, "*.jpg")))]
    stray = [(n, a[0]) for n, a in zip(names, after) if a[0] < 60 or a[0] > 150]
    if stray:
        print("  still outside the band (replace the source photo):")
        for n, l in sorted(stray, key=lambda x: x[1]):
            print(f"    {n:<26} L {l:.0f}")
    print(f"  {flat_count}/{len(after)} seamless studio (no vignette), {len(REGROUND)} regrounded")
    print(f"  {len(after)} graded -> {OUT}")
`;

try {
  const out = execFileSync('python3', ['-c', PY, ...process.argv.slice(2)], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 1024 * 1024 * 32,
  });
  process.stdout.write(out);
} catch (error) {
  process.stderr.write(error.stdout ?? '');
  process.stderr.write(error.stderr ?? String(error));
  process.exitCode = 1;
}
