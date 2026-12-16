# ATLASCO homepage spotlight — SPEC

GOAL: In the four seconds a shopper's eye rests on the band, ATLASCO reads as a
maker of heavy, plain, well-made black clothes — fabric and construction, no
spectacle — and the loop restarts without the shopper noticing it did.

OUTPUT: HyperFrames, 1920 x 1080, 24 fps. Delivered H.264 MP4 (<= 3 MB over the
wire) + VP9 WebM + first-frame JPEG poster.

TIME: 15.0 s x 24 fps = 360 frames. No music, no sound — the element ships
`muted` in a storefront band.

## Framing constraint (drives every crop)

The band is full-bleed at `h-[440px] lg:h-[540px]` with `object-fit: cover`.
Measured in situ at 1440 x 540 the band shows the middle 67% of a 16:9 source;
at a 1920 viewport it shows the middle 50%. Worst case is taken as the middle
45% (y 297–783 of 1080). Every shot therefore composes its subject inside
y 300–780, and the full frame carries only more of the same material above and
below. Nothing is placed where only a narrow viewport would see it.

Live DOM text (eyebrow / product title / "Buy now") sits centred over the band
under a `bg-black/35` scrim, and the media itself renders at `opacity-70`. The
film is therefore graded ~2x brighter than it would be as a standalone piece:
highlights land 185–225 so that 0.70 x 0.65 puts them near 85–105 in situ.
The dead centre of frame is kept free of high-frequency detail so the title
stays legible.

## LOOK

- ground `#0B0B0B`; the plates are graded monochrome (saturation -1.0) so the
  shop's reserved `#E10600` is the only colour that can appear.
- accent `#E10600`, once per loop only: a 3 px wipe rule, peak opacity 0.42,
  leaning 14° from vertical (the wordmark's shear angle). Never over a garment
  as glow, never a second time.
- medium: real ATLASCO product photography, pushed and drifted as if on a
  slider. Camera moves; subject never does. No cuts — 0.7 s dissolves only.
- grain 0.045, vignette 0.34 (midpoint 0.42, feather 0.72), blacks crushed to
  near 0 so the frame sits on the shop's ground without a visible edge.
- no type in the film at all.

## OBJECTS (what the viewer must recognise, in order)

1. brushed fleece in a fold, with a braided drawcord running out of it
2. a kangaroo pocket: its seam, its bar-tack, the hem ribbing below it
3. a hood, two metal eyelets, two drawcords hanging
4. a training floor at low light — the room the clothes are for

## MOTION

- camera: `none` (linear) on every plate. A slider does not ease.
- the one exception is the focus pull on shot 3: `power2.out` over 26 frames.
- enter: opacity 0 -> 1 over 17 frames (0.7 s), `none`. The outgoing plate
  holds at opacity 1 until its host ends, so the dissolve never dips to black.
- one hero move per shot; the secondary move travels ~40% as far.

## SHOTS

| # | frames | plate | hero move | secondary | hands off by |
|---|--------|-------|-----------|-----------|--------------|
| 1 | 0–100 | fabric fold + drawcord (`texture-fabric`) | push in, scale 1.060 -> 1.140 | drift x 0 -> -18 px | 17-frame dissolve under shot 2 |
| 2 | 84–187 | pocket, seam, hem (`hoodie-shadow`) | drift up, y +26 -> -26 px | scale 1.075 -> 1.050 | 17-frame dissolve under shot 3 |
| 3 | 170–264 | hood, eyelets, cords (`tee-slate`) | focus pull, blur 0.42 -> 0 in 26 frames then hold | push, scale 1.050 -> 1.105 | 17-frame dissolve under shot 4 |
| 4 | 247–333 | training floor (`banner-wide`) | lateral drift, x -30 -> +30 px | none; scale held at 1.060 | 17-frame dissolve under shot 5 |
| 5 | 316–359 | fabric fold again | push in, scale 1.0257 -> 1.060 | drift x +7.71 -> 0 | wraps to frame 0 |

Accent: the 14° red wipe crosses frames 167–200, under the shot 2 -> 3 dissolve.

**The loop.** Shot 5 is shot 1's plate running at shot 1's exact rate
(scale +0.019048/s, x -4.2857 px/s) and timed to *arrive* at shot 1's opening
transform at t = 15.000. Frame 359 therefore sits exactly one frame short of
frame 0 in both position and velocity, so the wrap is a normal step, not a
repeated frame and not a jump. The poster is frame 0, so poster and loop-start
agree.

## BANNED

Named before building, from the default list and from this brief:

- any garment, finish or feature ATLASCO does not sell — above all the
  reference's illuminated circuitry. Nothing is generated; every pixel is a
  crop of a photograph already in `public/`.
- third-party brand marks. Three repo images carry them and are excluded by
  name: `jacket-storm` (Adidas trefoil, centre frame), `crew-ash` (PARTUM
  chest print + Adidas sneakers), `hoodie-onyx` (OFF-WHITE belt), `short-grit`
  (Project Rock cap, TROY dumbbells). `texture-fabric` is used only above
  y 571 of 933, which excludes the grey hoodie's legible HARBOR label.
- red as a glow, a wash, a rim light or a second appearance.
- burnt-in type, logos, corner labels, frame borders, HUD marks.
- fast cutting, hard cuts, whip pans, push-ins that ease, parallax so strong it
  reads as a 2.5D card.
- bloom, flares, particles, floating dust.
- subject motion faked by warping the photograph.

## QA

| frame | must show |
|-------|-----------|
| 0 | fabric fold, scale 1.060, opacity 1, no red, identical to the poster |
| 50 | mid push on the fold; drawcord still in the middle band |
| 100 | shot 2 fully opaque; shot 1's host has ended invisibly |
| 184 | the red rule inside the frame, opacity <= 0.42, leaning 14° |
| 210 | shot 3 sharp (blur has resolved); both eyelets inside y 300–780 |
| 300 | training floor, drifting right, no blown windows above 225 |
| 359 | fabric fold, scale ~1.0592, one frame short of frame 0 |
| all | no colour but red anywhere; centre of frame quiet enough to read type over |
