/**
 * Central configuration for the Atlas & Oak animated hero.
 * Every asset path, cycle timing and motion constant lives here.
 *
 * Assets are cleaned derivatives of /Downloads/atlas_oak_individual_assets:
 * each crop had its neighbouring artwork removed, products were normalised
 * onto a shared canvas so variants never jump, and the two models were
 * re-framed so the person occupies an identical box in both files.
 */

export type HeroModel = {
  id: 'male' | 'female';
  src: string;
  alt: string;
  eyebrow: string;
  caption: string;
};

export type HeroProduct = {
  id: string;
  src: string;
  alt: string;
  name: string;
  meta: string;
};

export type FabricLayer = {
  id: string;
  src: string;
  /** position + size as a % of the frame */
  left: number;
  top: number;
  width: number;
  rotate: number;
  opacity: number;
  blur: number;
  /** parallax depth multiplier — bigger = reacts more to the pointer */
  depth: number;
  /** seconds for one full drift loop */
  duration: number;
  delay: number;
  drift: { x: number; y: number; rotate: number; scale: number };
};

/* ------------------------------------------------------------------ */
/*  Timing                                                             */
/* ------------------------------------------------------------------ */

export const TIMING = {
  model: 5600,
  accessory: 3400,
  sneaker: 3800,
  modelTransition: 1.5,
  productTransition: 0.75,
} as const;

export const SPRING = {
  pointer: { stiffness: 55, damping: 22, mass: 0.7 },
  tilt: { stiffness: 190, damping: 18, mass: 0.5 },
} as const;

/* ------------------------------------------------------------------ */
/*  Models                                                             */
/* ------------------------------------------------------------------ */

export const HERO_MODELS: HeroModel[] = [
  {
    id: 'male',
    src: '/hero/models/model-male.webp',
    alt: 'Male model in a black overshirt, ivory hoodie and cargo trousers, surrounded by black and white silk',
    eyebrow: 'Men',
    caption: 'Monochrome layering',
  },
  {
    id: 'female',
    src: '/hero/models/model-female.webp',
    alt: 'Female model in a cropped top, ivory tailored trousers and oversized jacket, surrounded by pink and violet silk',
    eyebrow: 'Women',
    caption: 'Fluid tailoring',
  },
];

/* ------------------------------------------------------------------ */
/*  Accessories                                                        */
/* ------------------------------------------------------------------ */

export const HERO_ACCESSORIES: HeroProduct[] = [
  {
    id: 'watch-silver',
    src: '/hero/accessories/watch-silver-chronograph.webp',
    alt: 'Silver chronograph watch on a steel bracelet',
    name: 'Meridian Chronograph',
    meta: 'Steel · 40 mm',
  },
  {
    id: 'ring-gold',
    src: '/hero/accessories/ring-gold.webp',
    alt: 'Brushed gold band ring',
    name: 'Aurum Band',
    meta: '18k gold vermeil',
  },
  {
    id: 'bracelet-silver',
    src: '/hero/accessories/bracelet-silver-chain.webp',
    alt: 'Silver curb chain bracelet',
    name: 'Curb Chain',
    meta: 'Sterling silver',
  },
  {
    id: 'ring-black-large',
    src: '/hero/accessories/ring-black-large.webp',
    alt: 'Wide black ceramic ring',
    name: 'Onyx Wide Band',
    meta: 'Black ceramic',
  },
  {
    id: 'bracelet-black',
    src: '/hero/accessories/bracelet-black-silver.webp',
    alt: 'Braided black leather bracelet with a steel clasp',
    name: 'Braided Cuff',
    meta: 'Leather · steel',
  },
  {
    id: 'ring-silver',
    src: '/hero/accessories/ring-silver.webp',
    alt: 'Polished silver band ring',
    name: 'Atlas Band',
    meta: 'Sterling silver',
  },
  {
    id: 'ring-black-small',
    src: '/hero/accessories/ring-black-small.webp',
    alt: 'Slim black band ring',
    name: 'Noir Slim Band',
    meta: 'Black ceramic',
  },
];

/* ------------------------------------------------------------------ */
/*  Sneakers                                                           */
/* ------------------------------------------------------------------ */

export const HERO_SNEAKERS: HeroProduct[] = [
  { id: 'white',       src: '/hero/sneakers/sneaker-white.webp',       alt: 'Off-white leather low-top sneaker',            name: 'Court Low',    meta: 'Chalk' },
  { id: 'black-white', src: '/hero/sneakers/sneaker-black-white.webp', alt: 'Black and white leather low-top sneaker',      name: 'Court Low',    meta: 'Panda' },
  { id: 'beige',       src: '/hero/sneakers/sneaker-beige.webp',       alt: 'Beige suede low-top sneaker',                  name: 'Court Low',    meta: 'Sand' },
  { id: 'pink',        src: '/hero/sneakers/sneaker-pink.webp',        alt: 'Pink and white leather low-top sneaker',       name: 'Court Low',    meta: 'Blossom' },
  { id: 'blue-white',  src: '/hero/sneakers/sneaker-blue-white.webp',  alt: 'White and royal blue leather low-top sneaker', name: 'Court Low',    meta: 'Cobalt' },
];

/* ------------------------------------------------------------------ */
/*  Fabric                                                             */
/* ------------------------------------------------------------------ */

/**
 * Silk behind the model, keyed to whichever shot is on screen: cool blues and
 * white under the monochrome menswear, rose and violet under the womenswear.
 * The palette change is the point — it makes the set feel lit for each look
 * rather than being decoration that happens to be moving.
 */
export const FABRIC_SETS: Record<HeroModel['id'], FabricLayer[]> = {
  male: [
    {
      id: 'm-blue', src: '/hero/fabric/fabric-blue.webp',
      left: -14, top: 10, width: 70, rotate: -6, opacity: 0.5, blur: 0.8, depth: 26,
      duration: 26, delay: 0, drift: { x: 20, y: -14, rotate: 7, scale: 1.07 },
    },
    {
      id: 'm-white', src: '/hero/fabric/fabric-white.webp',
      left: 42, top: 44, width: 72, rotate: 14, opacity: 0.6, blur: 0.8, depth: 18,
      duration: 32, delay: 1.4, drift: { x: -22, y: 16, rotate: -9, scale: 1.09 },
    },
  ],
  female: [
    {
      id: 'f-pink', src: '/hero/fabric/fabric-pink.webp',
      left: -16, top: 10, width: 66, rotate: -6, opacity: 0.5, blur: 0.8, depth: 26,
      duration: 27, delay: 0, drift: { x: 20, y: -15, rotate: 8, scale: 1.08 },
    },
    {
      id: 'f-purple', src: '/hero/fabric/fabric-purple.webp',
      left: 46, top: 40, width: 66, rotate: 12, opacity: 0.5, blur: 0.9, depth: 20,
      duration: 31, delay: 1.2, drift: { x: -20, y: 16, rotate: -10, scale: 1.09 },
    },
  ],
};

/** Mobile keeps only the leading layer per set. */
export const MOBILE_FABRIC_COUNT = 1;
