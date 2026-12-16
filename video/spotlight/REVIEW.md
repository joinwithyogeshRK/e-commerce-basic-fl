# REVIEW — ATLASCO homepage spotlight

Checked against `SPEC.md` on the delivered files, not the preview.

## Gates

| gate | result |
|------|--------|
| `hyperframes check --json` | clean — 0 errors, 0 warnings across lint/runtime/layout/motion/contrast/craft. One info: `audio_none`, which is intended for a muted storefront band. |
| duration / rate | 15.000 s, 360 frames, 24 fps, 1920×1080 |
| `spotlight.mp4` over the wire | 2,653,652 B = **2.654 MB** (2.531 MiB), 346 KB under the 3 MB cap. Measured with Resource Timing `transferSize`, not the file on disk. No `content-encoding`, so wire ≈ file + headers. |
| `spotlight.webm` | 1,277,803 B — VP9, same master |
| `spotlight-poster.jpg` | 72,821 B — frame 0 of the delivered mp4, so poster and loop-start are the same picture |

## The loop

Measured on the delivered mp4 by pulling frames 0, 1, 358 and 359 and comparing them:

| pair | PSNR |
|------|------|
| frame 359 → frame 0 (the wrap) | 43.97 dB |
| frame 0 → frame 1 (a normal step) | 47.41 dB |
| frame 358 → frame 359 (a normal step) | 47.14 dB |

On the uncompressed master the wrap measured 47.84 dB against a 47.90 dB
baseline — i.e. geometrically exact. The 3.4 dB the delivered file gives up is
quantisation noise only: frame 0 is an I-frame and frame 359 is a P-frame deep
in a GOP. An 18× amplified luma difference of the wrap shows the same edges at
the same magnitude as a normal one-frame step — no doubled edge, no ghost, no
positional jump. Mean luma is 49.2 on the first three frames and 49.2–49.3 on
the last three, so the wrap does not flash either.

## Bug found and fixed during review

Every dissolve dipped to black. Each scene root carried
`background: #0b0b0b`, so an incoming scene painted an opaque ground over the
shot it was supposed to be dissolving *out of*, and the fade then revealed the
new plate from black. Mean luma fell to 25.0 at each of the four handoffs
(global minimum at frame 84, the exact first frame of shot 2).

Fixed by removing the fill from all five scene roots — the root composition
owns the ground. Re-measured: the s1→s2 window now holds 48.2–48.5 with no dip,
and the global minimum (35.9, frame 264) sits inside shot 4, which is simply
the darkest shot. The remaining ramps are content, not seams.

## Composition

The band shows the middle 50–67% of the frame depending on viewport. Every
shot's subject is inside y 300–780 and the full frame carries only more of the
same material above and below. Checked by cropping the delivered mp4 to
1920×540 at the middle and reading it as the band will.

Two shots were reframed after a first look:

- shot 2 moved off the shoulder (flat, featureless, bright background panel) and
  down onto the kangaroo pocket, where there is seam, bar-tack and hem.
- shot 4's windows were blown to 255 and sat directly behind the product title.
  Highlights pulled to −0.88 and whites to −0.5; the windows now read mid-grey
  and the machines silhouette against them.

## Still open

- The plates are 1.6–2.3× upscales of 976–1392 px crops, because that is the
  resolution the source photography has. It reads as long-lens shallow depth of
  field at the size the band renders, and the film is dark, soft and graded, so
  it holds — but it is an upscale, not detail that exists.
- Under `prefers-reduced-motion: reduce` the `<video>` is `display: none` and
  never plays, but Chrome still fetches it (autoplay defeats `preload="none"`).
  Removing that download would need a mount-time check, which the brief rules
  out for good reason. The visitor never sees motion; they do spend the bytes.
