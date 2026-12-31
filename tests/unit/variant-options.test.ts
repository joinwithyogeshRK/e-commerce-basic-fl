import { describe, expect, it } from 'vitest';
import {
  buildOptionDimensions,
  describeSelection,
  hasNoSelectableOptions,
  humaniseKey,
  initialSelection,
  reachableValues,
  buyState,
  resolveVariant,
  selectableOptions,
  toSelectableVariants,
  variantForDisplay,
  type SelectableVariant,
  type Selection,
} from '@/modules/catalog/variant-options';

/**
 * The option model must work for every shape Atlas & Oak sells without
 * naming a single dimension. Each block below is one real product shape.
 */

let seq = 0;
function variant(
  options: Record<string, string>,
  over: Partial<SelectableVariant> = {}
): SelectableVariant {
  seq += 1;
  return {
    id: `v${seq}`,
    sku: `SKU-${seq}`,
    price: 10_000,
    compareAtPrice: null,
    currency: 'INR',
    options,
    isActive: true,
    ...over,
  };
}

describe('key humanisation', () => {
  it('renders colour dimensions with the spelling used across the UI', () => {
    expect(humaniseKey('color')).toBe('Colour');
    expect(humaniseKey('colour')).toBe('Colour');
  });

  it('humanises arbitrary keys without a lookup table', () => {
    expect(humaniseKey('strap')).toBe('Strap');
    expect(humaniseKey('waist_width')).toBe('Waist width');
    expect(humaniseKey('sleeveLength')).toBe('Sleeve length');
  });
});

describe('display-only metadata', () => {
  it('never treats colorHex as a selectable dimension', () => {
    const variants = [variant({ color: 'Sand', colorHex: '#e4d3b8' })];
    expect(buildOptionDimensions(variants).map((d) => d.key)).toEqual(['color']);
    expect(selectableOptions(variants[0])).toEqual({ color: 'Sand' });
  });

  it('paints the swatch from the paired hex', () => {
    const [dimension] = buildOptionDimensions([
      variant({ color: 'Sand', colorHex: '#e4d3b8' }),
      variant({ color: 'Ink', colorHex: '#15161a' }),
    ]);
    expect(dimension.kind).toBe('swatch');
    expect(dimension.values.map((v) => v.hex)).toEqual(['#e4d3b8', '#15161a']);
  });

  it('falls back to text choices when no hex is present', () => {
    const [dimension] = buildOptionDimensions([variant({ color: 'Sand' }), variant({ color: 'Ink' })]);
    expect(dimension.kind).toBe('choice');
  });
});

describe('T-shirt — size + colour', () => {
  const variants = [
    variant({ size: 'S', color: 'Sand', colorHex: '#e4d3b8' }),
    variant({ size: 'M', color: 'Sand', colorHex: '#e4d3b8' }),
    variant({ size: 'S', color: 'Ink', colorHex: '#15161a' }),
  ];

  it('discovers both dimensions in merchandised order', () => {
    expect(buildOptionDimensions(variants).map((d) => d.key)).toEqual(['size', 'color']);
  });

  it('resolves only a complete selection', () => {
    expect(resolveVariant(variants, { size: 'S' })).toBeNull();
    expect(resolveVariant(variants, { size: 'S', color: 'Sand' })?.id).toBe(variants[0].id);
  });

  it('returns null for a combination that was never stocked', () => {
    expect(resolveVariant(variants, { size: 'M', color: 'Ink' })).toBeNull();
  });

  it('reports which sizes remain reachable for a chosen colour', () => {
    expect([...reachableValues(variants, { color: 'Ink' }, 'size')]).toEqual(['S']);
    expect([...reachableValues(variants, { color: 'Sand' }, 'size')].sort()).toEqual(['M', 'S']);
  });
});

describe('Watch — strap only', () => {
  const variants = [
    variant({ strap: 'Leather' }, { price: 100_000 }),
    variant({ strap: 'Metal' }, { price: 120_000 }),
  ];

  it('renders a Strap selector without any dimension being hardcoded', () => {
    const [dimension] = buildOptionDimensions(variants);
    expect(dimension.key).toBe('strap');
    expect(dimension.label).toBe('Strap');
    expect(dimension.values.map((v) => v.value)).toEqual(['Leather', 'Metal']);
  });

  it('resolves each strap to its own price', () => {
    expect(resolveVariant(variants, { strap: 'Leather' })?.price).toBe(100_000);
    expect(resolveVariant(variants, { strap: 'Metal' })?.price).toBe(120_000);
  });

  it('cannot be purchased before a strap is chosen', () => {
    expect(resolveVariant(variants, {})).toBeNull();
  });
});

describe('Necklace — length only', () => {
  const variants = [variant({ length: '16in' }), variant({ length: '18in' })];

  it('renders a Length selector', () => {
    expect(buildOptionDimensions(variants).map((d) => d.label)).toEqual(['Length']);
  });

  it('resolves an exact length', () => {
    expect(resolveVariant(variants, { length: '18in' })?.id).toBe(variants[1].id);
    expect(resolveVariant(variants, { length: '20in' })).toBeNull();
  });
});

describe('Wallet — colour and finish', () => {
  const variants = [
    variant({ color: 'Tan', colorHex: '#b5793a', finish: 'Matte' }),
    variant({ color: 'Tan', colorHex: '#b5793a', finish: 'Pebbled' }),
    variant({ color: 'Black', colorHex: '#111111', finish: 'Matte' }),
  ];

  it('handles multiple dimensions where one is a swatch', () => {
    const dimensions = buildOptionDimensions(variants);
    expect(dimensions.map((d) => [d.key, d.kind])).toEqual([
      ['color', 'swatch'],
      ['finish', 'choice'],
    ]);
  });

  it('greys out a finish that the chosen colour does not come in', () => {
    expect([...reachableValues(variants, { color: 'Black' }, 'finish')]).toEqual(['Matte']);
  });

  it('refuses the unstocked Black / Pebbled combination', () => {
    expect(resolveVariant(variants, { color: 'Black', finish: 'Pebbled' })).toBeNull();
  });
});

describe('Scarf — one size, no selectable options', () => {
  const variants = [variant({})];

  it('exposes no dimensions', () => {
    expect(buildOptionDimensions(variants)).toEqual([]);
  });

  it('is recognised as having nothing to choose', () => {
    expect(hasNoSelectableOptions(variants)).toBe(true);
  });

  it('resolves immediately so the product is purchasable', () => {
    expect(resolveVariant(variants, {})?.id).toBe(variants[0].id);
  });

  it('is not confused with a product that has one real choice', () => {
    expect(hasNoSelectableOptions([variant({ size: 'One size' })])).toBe(false);
  });
});

describe('inactive variants', () => {
  const variants = [
    variant({ size: 'S' }),
    variant({ size: 'M' }, { isActive: false }),
  ];

  it('never offers an option only an inactive variant carries', () => {
    expect(buildOptionDimensions(variants)[0].values.map((v) => v.value)).toEqual(['S']);
  });

  it('refuses to resolve to an inactive variant', () => {
    expect(resolveVariant(variants, { size: 'M' })).toBeNull();
  });
});

describe('pre-selection', () => {
  it('pre-selects a dimension that offers only one value', () => {
    const variants = [variant({ strap: 'Leather', size: 'S' }), variant({ strap: 'Leather', size: 'M' })];
    expect(initialSelection(variants)).toEqual({ strap: 'Leather' });
  });

  it('never chooses between real alternatives', () => {
    const variants = [variant({ size: 'S' }), variant({ size: 'M' })];
    expect(initialSelection(variants)).toEqual({});
  });
});

describe('data faults', () => {
  it('refuses to guess when two variants share an option tuple', () => {
    const variants = [variant({ size: 'S' }), variant({ size: 'S' })];
    expect(resolveVariant(variants, { size: 'S' })).toBeNull();
  });

  it('ignores blank option values rather than offering an empty choice', () => {
    expect(buildOptionDimensions([variant({ size: '  ' })])).toEqual([]);
  });

  it('does not match a variant carrying extra dimensions', () => {
    const variants = [variant({ size: 'S' }), variant({ size: 'S', color: 'Ink' })];
    // Dimensions are {size, color}; the size-only variant cannot satisfy both.
    expect(resolveVariant(variants, { size: 'S', color: 'Ink' })?.id).toBe(variants[1].id);
  });
});

describe('selection description', () => {
  it('summarises a selection in dimension order', () => {
    const variants = [variant({ size: 'XL', color: 'Sand', colorHex: '#e4d3b8' })];
    const dimensions = buildOptionDimensions(variants);
    expect(describeSelection(variants[0], dimensions)).toBe('XL · Sand');
  });
});

describe('variant imagery follows the colour, not the size', () => {
  /**
   * A garment in five sizes is five variant rows per colour, and the
   * catalogue hangs the photograph off exactly one of them. Resolving by
   * variant id alone therefore found the shot for Sand/XL and nothing for
   * Sand/M — so choosing a size blanked the gallery and choosing a colour
   * only moved it if you landed on the right size.
   */
  const detail = {
    variants: [
      { id: 'sand-s', sku: 'H-SAND-S', price: 12800, compareAtPrice: null, currency: 'USD', options: { color: 'Sand', size: 'S' }, isActive: true },
      { id: 'sand-m', sku: 'H-SAND-M', price: 12800, compareAtPrice: null, currency: 'USD', options: { color: 'Sand', size: 'M' }, isActive: true },
      { id: 'ink-s', sku: 'H-INK-S', price: 12800, compareAtPrice: null, currency: 'USD', options: { color: 'Ink', size: 'S' }, isActive: true },
      { id: 'ink-m', sku: 'H-INK-M', price: 12800, compareAtPrice: null, currency: 'USD', options: { color: 'Ink', size: 'M' }, isActive: true },
    ],
    // One photograph per colour, each attached to a single size.
    images: [
      { url: '/sand.jpg', variantId: 'sand-s' },
      { url: '/ink.jpg', variantId: 'ink-m' },
    ],
  };

  it('gives every size of a colour that colour’s photograph', () => {
    const variants = toSelectableVariants(detail);
    const urlOf = (id: string) => variants.find((v) => v.id === id)?.imageUrl;

    expect(urlOf('sand-s')).toBe('/sand.jpg');
    expect(urlOf('sand-m')).toBe('/sand.jpg'); // the one that used to be null
    expect(urlOf('ink-s')).toBe('/ink.jpg'); // and this one
    expect(urlOf('ink-m')).toBe('/ink.jpg');
  });

  it('prefers a photograph attached to the exact variant', () => {
    const withOwnShot = {
      ...detail,
      images: [...detail.images, { url: '/sand-m-special.jpg', variantId: 'sand-m' }],
    };
    const variants = toSelectableVariants(withOwnShot);

    expect(variants.find((v) => v.id === 'sand-m')?.imageUrl).toBe('/sand-m-special.jpg');
    expect(variants.find((v) => v.id === 'sand-s')?.imageUrl).toBe('/sand.jpg');
  });

  it('leaves imagery null when a product has no colour at all', () => {
    const noColour = {
      variants: [
        { id: 'one', sku: 'S-1', price: 9900, compareAtPrice: null, currency: 'USD', options: { strap: 'Leather' }, isActive: true },
      ],
      images: [{ url: '/unrelated.jpg', variantId: 'someone-else' }],
    };
    expect(toSelectableVariants(noColour)[0].imageUrl).toBeNull();
  });
});

describe('the photograph a partial selection should show', () => {
  const sandS = variant({ size: 'S', colour: 'Sand' }, { imageUrl: '/sand.jpg' });
  const sandM = variant({ size: 'M', colour: 'Sand' }, { imageUrl: '/sand.jpg' });
  const charcoalS = variant({ size: 'S', colour: 'Charcoal' }, { imageUrl: '/charcoal.jpg' });
  const charcoalM = variant({ size: 'M', colour: 'Charcoal' }, { imageUrl: '/charcoal.jpg' });
  const variants = [sandS, sandM, charcoalS, charcoalM];

  it('follows a colour before any size is chosen', () => {
    // The bug this covers: the gallery only moved once every dimension was
    // set, so comparing two colours showed the same picture twice.
    const shown = variantForDisplay(variants, { size: '', colour: 'Charcoal' });
    expect(shown?.imageUrl).toBe('/charcoal.jpg');
  });

  it('prefers the exact variant once the selection is complete', () => {
    const shown = variantForDisplay(variants, { size: 'M', colour: 'Charcoal' });
    expect(shown?.id).toBe(charcoalM.id);
  });

  it('shows nothing for a size alone, rather than jumping to the first image', () => {
    // A size carries no colour information, so there is no better picture to
    // move to — and moving anyway would yank the gallery for no reason.
    expect(variantForDisplay(variants, { size: 'M', colour: '' })).toBeNull();
  });

  it('ignores an inactive variant when choosing the photograph', () => {
    const discontinued = variant({ size: 'S', colour: 'Sage' }, {
      imageUrl: '/sage.jpg',
      isActive: false,
    });
    expect(variantForDisplay([...variants, discontinued], { size: '', colour: 'Sage' })).toBeNull();
  });

  it('matches a colour regardless of how it was capitalised', () => {
    const shown = variantForDisplay(variants, { size: '', colour: 'charcoal' });
    expect(shown?.imageUrl).toBe('/charcoal.jpg');
  });

  it('returns null for a product with no colour dimension at all', () => {
    const plain = [variant({ size: 'S' }), variant({ size: 'M' })];
    expect(variantForDisplay(plain, { size: '' })).toBeNull();
  });
});

/**
 * The buy button and the stock line, which used to disagree.
 *
 * ── The reported failure ───────────────────────────────────────────────────
 * "Sometimes after choosing the options the button still looks disabled."
 * Picking a SIZE before a COLOUR printed a red "Unavailable" beside a size
 * with twenty-five in stock, while the button read "Choose an option" — so
 * the page both told the shopper the garment could not be had and implied
 * they had not chosen anything.
 *
 * The cause was one boolean doing two jobs. `resolveVariant` returns null
 * for "not finished choosing" and for "that combination does not exist",
 * and both the label and the stock line read that null as the second.
 */
describe('buyState', () => {
  const shirt: SelectableVariant[] = [
    variant({ size: 'S', color: 'White' }),
    variant({ size: 'M', color: 'White' }),
    variant({ size: 'S', color: 'Blue' }),
  ];
  const dims = buildOptionDimensions(shirt);

  it('asks for the dimension that is actually missing', () => {
    // Size chosen, colour not. The bug: this said "Unavailable".
    const state = buyState(dims, { size: 'S' }, null, false);
    expect(state.availability).toBe('unknown');
    expect(state.missing).toEqual(['colour']);
    expect(state.label).toBe('Choose a colour');
    expect(state.disabled).toBe(true);
  });

  it('asks for a size when the colour came first', () => {
    const state = buyState(dims, { color: 'White' }, null, false);
    expect(state.missing).toEqual(['size']);
    expect(state.label).toBe('Choose a size');
  });

  it('never calls a selection unavailable before it is complete', () => {
    // The heart of it: "not yet known" must not render as "no".
    const partials: Selection[] = [{}, { size: 'S' }, { color: 'Blue' }];
    for (const selection of partials) {
      expect(buyState(dims, selection, null, false).availability).not.toBe('unavailable');
    }
  });

  it('offers the bag once the selection resolves', () => {
    const state = buyState(dims, { size: 'S', color: 'Blue' }, shirt[2], false);
    expect(state).toEqual({
      label: 'Add to bag',
      disabled: false,
      availability: 'in-stock',
      missing: [],
    });
  });

  it('says sold out — not "choose an option" — for a complete but dead combination', () => {
    // M/Blue is not made. The shopper HAS chosen everything, so telling them
    // to choose is both false and a dead end.
    const state = buyState(dims, { size: 'M', color: 'Blue' }, null, false);
    expect(state.availability).toBe('unavailable');
    expect(state.disabled).toBe(true);
    expect(state.label).toMatch(/sold out/i);
    expect(state.label).not.toMatch(/choose/i);
  });

  it('reads as English, not as a template slot', () => {
    const colour = buyState(dims, { size: 'S' }, null, false);
    expect(colour.label).toBe('Choose a colour');
    // A vowel-initial dimension takes "an".
    const odd = buildOptionDimensions([
      variant({ edition: 'First' }),
      variant({ edition: 'Second' }),
    ]);
    expect(buyState(odd, {}, null, false).label).toBe('Choose an edition');
  });

  it('handles a product with nothing to choose', () => {
    const only = variant({});
    expect(buyState([], {}, only, true).label).toBe('Add to bag');
    expect(buyState([], {}, null, true)).toMatchObject({
      label: 'Unavailable',
      disabled: true,
      availability: 'unavailable',
    });
  });
});
