/**
 * Generic purchasable-option model.
 *
 * A variant's `options` is free-form JSON: `{size, color}` for a t-shirt,
 * `{strap}` for a watch, `{length}` for a necklace, `{}` for a one-size scarf.
 * The storefront previously understood only `size` and `color`, so a watch
 * with Leather and Metal straps rendered no selector at all — two SKUs at two
 * prices collapsed into one unselectable product showing the cheaper price.
 *
 * Nothing here knows the name of any dimension. Dimensions are discovered
 * from the data, so a new one (width, finish, fit) works with no code change.
 *
 * This module is pure and framework-free: it is imported by a client
 * component and exercised directly by unit tests.
 */

/**
 * Keys carried inside `options` for presentation only.
 *
 * `colorHex` travels with the colour so a swatch can be painted, but it is
 * not a dimension a customer chooses — treating it as one would render a
 * second, meaningless selector and make every combination unresolvable.
 */
export const DISPLAY_ONLY_OPTION_KEYS: ReadonlySet<string> = new Set(['colorHex', 'colourHex']);

/** Keys rendered as colour swatches rather than text choices. */
const SWATCH_KEY = /^colou?r$/i;

export type SelectableVariant = {
  id: string;
  sku: string;
  /** Minor units. */
  price: number;
  compareAtPrice: number | null;
  currency: string;
  options: Record<string, string>;
  isActive: boolean;
  /** Variant-specific imagery, when the catalogue has any. */
  imageUrl?: string | null;
};

export type OptionValue = {
  value: string;
  label: string;
  /** Present only for swatch dimensions whose data carries a hex. */
  hex?: string;
  imageUrl?: string | null;
};

export type OptionDimension = {
  key: string;
  label: string;
  kind: 'swatch' | 'choice';
  values: OptionValue[];
};

export type Selection = Record<string, string>;

/** `waist_width` / `waistWidth` -> `Waist width`; `color` -> `Colour`. */
export function humaniseKey(key: string): string {
  if (SWATCH_KEY.test(key)) return 'Colour';
  const spaced = key
    .replace(/[_-]+/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .trim()
    .toLowerCase();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/** Selectable options of one variant, with display-only keys stripped. */
export function selectableOptions(variant: SelectableVariant): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(variant.options ?? {})) {
    if (DISPLAY_ONLY_OPTION_KEYS.has(key)) continue;
    if (typeof value !== 'string' || value.trim() === '') continue;
    out[key] = value;
  }
  return out;
}

/** Hex paired with a colour value inside the same variant, if present. */
function hexFor(variant: SelectableVariant, key: string): string | undefined {
  if (!SWATCH_KEY.test(key)) return undefined;
  const raw = variant.options?.colorHex ?? variant.options?.colourHex;
  return typeof raw === 'string' && raw.trim() !== '' ? raw : undefined;
}

/**
 * Discovers every dimension a customer must choose.
 *
 * Only active variants participate: an inactive variant is not purchasable,
 * so offering its colour would let someone pick a combination that cannot
 * resolve. Dimension and value order follow first appearance in the supplied
 * variant order (the repository returns them by `position`), so the storefront
 * ordering is whatever merchandising set, not hash order.
 */
export function buildOptionDimensions(variants: SelectableVariant[]): OptionDimension[] {
  const active = variants.filter((v) => v.isActive);

  const order: string[] = [];
  const valuesByKey = new Map<string, Map<string, OptionValue>>();

  for (const variant of active) {
    for (const [key, value] of Object.entries(selectableOptions(variant))) {
      if (!valuesByKey.has(key)) {
        valuesByKey.set(key, new Map());
        order.push(key);
      }
      const bucket = valuesByKey.get(key)!;
      if (!bucket.has(value)) {
        bucket.set(value, {
          value,
          label: value,
          hex: hexFor(variant, key),
          imageUrl: variant.imageUrl ?? null,
        });
      }
    }
  }

  return order.map((key) => ({
    key,
    label: humaniseKey(key),
    // A swatch needs a colour to paint; without any hex in the data a colour
    // dimension renders as text rather than as identical blank circles.
    kind:
      SWATCH_KEY.test(key) && [...valuesByKey.get(key)!.values()].some((v) => v.hex)
        ? 'swatch'
        : 'choice',
    values: [...valuesByKey.get(key)!.values()],
  }));
}

/**
 * Resolves a selection to exactly one purchasable variant.
 *
 * Requires an exact match on every selectable key in both directions: a
 * partial selection, an unknown combination or an ambiguous match all return
 * null. Returning a "closest" variant here is how a customer ends up buying
 * a size they did not choose.
 */
/**
 * The variant whose photograph best represents a partial selection.
 *
 * `resolveVariant` returns null until every dimension is chosen, which is
 * correct for adding to a bag — you cannot buy "the Charcoal one" without a
 * size. It is wrong for the gallery: a shopper comparing colours expects the
 * picture to change the moment they tap Charcoal, and should not have to
 * commit to a size to see what they are buying.
 *
 * So this resolves fully when it can, and otherwise falls back to the first
 * active variant matching the chosen colour. Returns null when no colour is
 * chosen, which leaves the gallery where the shopper left it rather than
 * jumping back to image one.
 */
export function variantForDisplay(
  variants: SelectableVariant[],
  selection: Selection
): SelectableVariant | null {
  const exact = resolveVariant(variants, selection);
  if (exact) return exact;

  const swatchKey = Object.keys(selection).find((key) => SWATCH_KEY.test(key));
  const chosen = swatchKey ? selection[swatchKey] : null;
  if (!chosen) return null;

  return (
    variants.find(
      (variant) =>
        variant.isActive &&
        swatchValueOf(selectableOptions(variant))?.toLowerCase() === chosen.toLowerCase()
    ) ?? null
  );
}

export function resolveVariant(
  variants: SelectableVariant[],
  selection: Selection
): SelectableVariant | null {
  const dimensions = buildOptionDimensions(variants);
  const keys = dimensions.map((d) => d.key);

  // Every dimension must be chosen before a variant can be identified.
  if (keys.some((key) => !selection[key])) return null;

  const matches = variants.filter((variant) => {
    if (!variant.isActive) return false;
    const options = selectableOptions(variant);
    const variantKeys = Object.keys(options);
    if (variantKeys.length !== keys.length) return false;
    return keys.every((key) => options[key] === selection[key]);
  });

  // Exactly one, or nothing. Two variants sharing an option tuple is a data
  // fault, and guessing between them would charge an arbitrary price.
  return matches.length === 1 ? matches[0] : null;
}

/**
 * Values of `key` still reachable given the other dimensions already chosen.
 *
 * Drives disabling rather than hiding: a shopper who picks Sand and finds XL
 * greyed out learns Sand has no XL. Hiding it would make the option appear
 * never to have existed.
 */
export function reachableValues(
  variants: SelectableVariant[],
  selection: Selection,
  key: string
): Set<string> {
  const others = Object.entries(selection).filter(([k, v]) => k !== key && v);
  const reachable = new Set<string>();

  for (const variant of variants) {
    if (!variant.isActive) continue;
    const options = selectableOptions(variant);
    if (others.every(([k, v]) => options[k] === v) && options[key] !== undefined) {
      reachable.add(options[key]);
    }
  }
  return reachable;
}

/**
 * True when the product has nothing for a customer to choose.
 *
 * One active variant carrying no selectable options — the implicit default
 * variant of a one-size scarf. The selector is hidden and that variant is
 * pre-resolved, so the product is immediately purchasable.
 */
export function hasNoSelectableOptions(variants: SelectableVariant[]): boolean {
  const active = variants.filter((v) => v.isActive);
  return active.length === 1 && Object.keys(selectableOptions(active[0])).length === 0;
}

/**
 * Pre-selects what cannot be ambiguous.
 *
 * A dimension with exactly one value is not a choice, so leaving it blank
 * only forces a pointless click. Dimensions with real alternatives are left
 * untouched — this never picks between options on the customer's behalf.
 */
export function initialSelection(variants: SelectableVariant[]): Selection {
  const selection: Selection = {};
  for (const dimension of buildOptionDimensions(variants)) {
    if (dimension.values.length === 1) selection[dimension.key] = dimension.values[0].value;
  }
  return selection;
}

/** Human-readable summary of a selection, e.g. `Sand · XL`. */
export function describeSelection(
  variant: SelectableVariant,
  dimensions: OptionDimension[]
): string {
  const options = selectableOptions(variant);
  return dimensions
    .map((d) => options[d.key])
    .filter(Boolean)
    .join(' · ');
}

/* ------------------------------------------------------------------ *
 *  Repository row -> option model
 * ------------------------------------------------------------------ */

/** The variant columns `getProductBySlug` selects. The `money()` column type
 *  already hands back branded minor units, so nothing here parses a string. */
type VariantRow = {
  id: string;
  sku: string;
  price: number;
  compareAtPrice: number | null;
  currency: string;
  options: unknown;
  isActive: boolean;
};

/** The image columns that matter for variant-linked imagery. */
type ImageRow = { url: string; variantId: string | null };

/**
 * Maps a product detail read onto the option model.
 *
 * Prices stay in the integer minor units the column type produces — no float
 * ever touches money — and variant-linked imagery is joined on here so the
 * gallery can follow a colour choice.
 */
export function toSelectableVariants(detail: {
  variants: VariantRow[];
  images: ImageRow[];
}): SelectableVariant[] {
  const imageForSwatch = swatchImageIndex(detail);

  return detail.variants.map((v) => {
    const options = (v.options ?? {}) as Record<string, string>;
    const swatch = swatchValueOf(options);

    return {
      id: v.id,
      sku: v.sku,
      price: v.price,
      compareAtPrice: v.compareAtPrice,
      currency: v.currency,
      options,
      isActive: v.isActive,
      /*
       * A photograph shows a COLOUR, not a size.
       *
       * The catalogue hangs an image off one variant row, and a garment in
       * five sizes has five rows per colour — so matching on `variantId`
       * alone found the picture for Sand/XL and nothing at all for Sand/M.
       * Choosing a size would then blank the gallery, and choosing a colour
       * would only move it if you happened to land on the one size that
       * carried the shot.
       *
       * So the swatch value is what an image belongs to. The exact-variant
       * match is kept as the stronger signal, for the case where a specific
       * variant genuinely has its own photograph.
       */
      imageUrl:
        detail.images.find((img) => img.variantId === v.id)?.url ??
        (swatch ? (imageForSwatch.get(swatch) ?? null) : null),
    };
  });
}

/** The colour of a variant, if it has one. */
function swatchValueOf(options: Record<string, string>): string | null {
  for (const [key, value] of Object.entries(options)) {
    if (SWATCH_KEY.test(key) && value) return value;
  }
  return null;
}

/**
 * colour -> first image attached to any variant of that colour.
 *
 * Built once per product rather than scanned per variant, and first-wins so
 * the result does not depend on which size the catalogue happened to hang
 * the photograph off.
 */
function swatchImageIndex(detail: { variants: VariantRow[]; images: ImageRow[] }): Map<string, string> {
  const swatchByVariantId = new Map<string, string>();
  for (const v of detail.variants) {
    const swatch = swatchValueOf((v.options ?? {}) as Record<string, string>);
    if (swatch) swatchByVariantId.set(v.id, swatch);
  }

  const index = new Map<string, string>();
  for (const img of detail.images) {
    if (!img.variantId) continue;
    const swatch = swatchByVariantId.get(img.variantId);
    if (swatch && !index.has(swatch)) index.set(swatch, img.url);
  }
  return index;
}

/* ------------------------------------------------------------------ *
 *  What the buy button should say
 * ------------------------------------------------------------------ */

export type Availability = 'unknown' | 'in-stock' | 'unavailable';

export type BuyState = {
  /** The primary button's words. */
  label: string;
  disabled: boolean;
  /** Whether the current selection can be bought — see the three cases below. */
  availability: Availability;
  /**
   * Human labels of the dimensions still unchosen, in dimension order.
   * Empty once the selection is complete.
   */
  missing: string[];
};

/**
 * Resolves the button and the stock line together, from one set of rules.
 *
 * ── The bug this exists to prevent ─────────────────────────────────────────
 * `resolveVariant` returns null for two situations that feel nothing alike:
 * "you have not finished choosing" and "that combination cannot be bought".
 * Both were rendered as a greyed-out button reading "Choose an option".
 *
 * Worse, the stock line beside it was fed `Boolean(variant?.isActive)` — a
 * plain boolean over the same null — so picking a size BEFORE a colour
 * printed a red **Unavailable** against a size with twenty-five in stock.
 * The shopper had chosen an option, was told the thing was unavailable, and
 * the button still said "Choose an option". Reported as "sometimes after
 * choosing the options the button still looks disabled", which is exactly
 * what it looks like from the outside.
 *
 * Availability is therefore three-valued, because it genuinely has three
 * answers: not yet known, yes, and no. A boolean cannot carry "not yet", and
 * collapsing it onto "no" is how a sellable garment came to be advertised as
 * unavailable.
 *
 * The button also names what is still needed — "Choose a colour" rather than
 * "Choose an option" — so a shopper who has picked one of two dimensions is
 * told which one is outstanding instead of being left to find it.
 */
export function buyState(
  dimensions: OptionDimension[],
  selection: Selection,
  variant: SelectableVariant | null,
  optionless: boolean
): BuyState {
  // One variant, nothing to choose. It is buyable or it is not.
  if (optionless) {
    return variant
      ? { label: 'Add to bag', disabled: false, availability: 'in-stock', missing: [] }
      : { label: 'Unavailable', disabled: true, availability: 'unavailable', missing: [] };
  }

  const missing = dimensions.filter((d) => !selection[d.key]).map((d) => d.label.toLowerCase());

  if (missing.length > 0) {
    return {
      label: `Choose ${article(missing[0])} ${missing[0]}`,
      disabled: true,
      // Not "unavailable": nothing has been established yet either way.
      availability: 'unknown',
      missing,
    };
  }

  // Everything is chosen. Now null means the combination genuinely has no
  // purchasable variant behind it.
  return variant
    ? { label: 'Add to bag', disabled: false, availability: 'in-stock', missing: [] }
    : {
        label: 'Sold out in this combination',
        disabled: true,
        availability: 'unavailable',
        missing: [],
      };
}

/** "a colour", "an option" — so the button reads as English, not as a slot. */
function article(word: string): string {
  return /^[aeiou]/i.test(word) ? 'an' : 'a';
}

/** `["colour"]` -> "a colour"; `["size","colour"]` -> "a size and a colour". */
export function withArticles(words: string[]): string {
  const parts = words.map((w) => `${article(w)} ${w}`);
  if (parts.length <= 1) return parts[0] ?? '';
  return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}
