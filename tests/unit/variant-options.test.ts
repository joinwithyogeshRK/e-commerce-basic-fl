import { describe, expect, it } from 'vitest';
import {
  buildOptionDimensions,
  describeSelection,
  hasNoSelectableOptions,
  humaniseKey,
  initialSelection,
  reachableValues,
  resolveVariant,
  selectableOptions,
  type SelectableVariant,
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
