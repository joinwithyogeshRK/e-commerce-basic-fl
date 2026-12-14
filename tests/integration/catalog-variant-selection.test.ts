import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ensureRoles, resetDatabase, teardown } from '../helpers/db';
import { createProduct, ensureDefaultVariant, publishProduct } from '@/modules/catalog/product-service';
import { getProductBySlug } from '@/modules/catalog/repository';

import {
  toSelectableVariants,
  buildOptionDimensions,
  hasNoSelectableOptions,
  initialSelection,
  reachableValues,
  resolveVariant,
} from '@/modules/catalog/variant-options';
import { randomBytes } from 'node:crypto';

/**
 * End-to-end option handling: database -> repository -> view adapter ->
 * option model. The unit tests prove the model in isolation; these prove the
 * real column types, JSONB round-tripping and image joins feed it correctly.
 */

beforeAll(ensureRoles);
beforeEach(resetDatabase);
afterAll(teardown);

const base = {
  shortDescription: 'fixture',
  description: 'A full description.',
  brandId: null,
  currency: 'INR' as const,
  seoTitle: null,
  seoDescription: null,
  categoryIds: [],
  primaryCategoryId: null,
  collectionIds: [],
};

type VariantSpec = { price: string; options: Record<string, string> };

async function publishWith(title: string, specs: VariantSpec[]) {
  const suffix = randomBytes(5).toString('hex');
  const product = await createProduct(
    {
      ...base,
      title: `${title} ${suffix}`,
      productType: 'accessory',
      variants: specs.map((spec, i) => ({
        sku: `SKU-${suffix}-${i}`,
        title: undefined,
        price: spec.price,
        compareAtPrice: null,
        currency: 'INR' as const,
        options: spec.options,
        weightGrams: null,
        isActive: true,
        position: i,
      })),
    },
    null
  );

  if (specs.length === 0) await ensureDefaultVariant(product.id, { price: '2200.00' }, null);
  await publishProduct(product.id, product.version, null);

  const detail = await getProductBySlug(product.slug);
  return { product, detail: detail!, variants: toSelectableVariants(detail!) };
}

describe('watch — strap only', () => {
  it('discovers Strap from the data and prices each strap separately', async () => {
    const { variants } = await publishWith('Harbour Watch', [
      { price: '62000.00', options: { strap: 'Leather' } },
      { price: '68000.00', options: { strap: 'Steel link' } },
    ]);

    const dimensions = buildOptionDimensions(variants);
    expect(dimensions).toHaveLength(1);
    expect(dimensions[0].label).toBe('Strap');
    expect(dimensions[0].values.map((v) => v.value)).toEqual(['Leather', 'Steel link']);

    expect(resolveVariant(variants, {})).toBeNull();
    expect(resolveVariant(variants, { strap: 'Leather' })?.price).toBe(6_200_000);
    expect(resolveVariant(variants, { strap: 'Steel link' })?.price).toBe(6_800_000);
  });
});

describe('necklace — length only', () => {
  it('discovers Length and refuses a length that is not stocked', async () => {
    const { variants } = await publishWith('Meridian Chain', [
      { price: '14000.00', options: { length: '40cm' } },
      { price: '16000.00', options: { length: '50cm' } },
    ]);

    expect(buildOptionDimensions(variants).map((d) => d.label)).toEqual(['Length']);
    expect(resolveVariant(variants, { length: '45cm' })).toBeNull();
    expect(resolveVariant(variants, { length: '50cm' })?.price).toBe(1_600_000);
  });
});

describe('shirt — size and colour', () => {
  it('renders a swatch dimension and a choice dimension together', async () => {
    const { variants } = await publishWith('Linen Shirt', [
      { price: '11800.00', options: { size: 'S', color: 'Sand', colorHex: '#d9c7a6' } },
      { price: '11800.00', options: { size: 'M', color: 'Sand', colorHex: '#d9c7a6' } },
      { price: '11800.00', options: { size: 'S', color: 'Cobalt', colorHex: '#3a56c4' } },
    ]);

    const dimensions = buildOptionDimensions(variants);
    expect(dimensions.map((d) => [d.label, d.kind])).toEqual([
      ['Size', 'choice'],
      ['Colour', 'swatch'],
    ]);
    // colorHex survives the JSONB round trip as metadata, not a dimension.
    expect(dimensions.find((d) => d.key === 'color')!.values[0].hex).toBe('#d9c7a6');
  });

  it('greys out the size a chosen colour does not come in', async () => {
    const { variants } = await publishWith('Linen Shirt', [
      { price: '11800.00', options: { size: 'S', color: 'Sand' } },
      { price: '11800.00', options: { size: 'M', color: 'Sand' } },
      { price: '11800.00', options: { size: 'S', color: 'Cobalt' } },
    ]);

    expect([...reachableValues(variants, { color: 'Cobalt' }, 'size')]).toEqual(['S']);
    expect(resolveVariant(variants, { size: 'M', color: 'Cobalt' })).toBeNull();
  });
});

describe('scarf — nothing to choose', () => {
  it('is immediately purchasable through the default variant', async () => {
    const { variants } = await publishWith('Cashmere Scarf', []);

    expect(hasNoSelectableOptions(variants)).toBe(true);
    expect(buildOptionDimensions(variants)).toHaveLength(0);
    expect(resolveVariant(variants, {})?.price).toBe(220_000);
  });
});

describe('pre-selection against real data', () => {
  it('pre-selects a dimension with a single stocked value', async () => {
    const { variants } = await publishWith('Single Strap Watch', [
      { price: '62000.00', options: { strap: 'Leather', size: '38mm' } },
      { price: '64000.00', options: { strap: 'Leather', size: '42mm' } },
    ]);

    const selection = initialSelection(variants);
    expect(selection).toEqual({ strap: 'Leather' });
    // Still not purchasable: size remains a real choice.
    expect(resolveVariant(variants, selection)).toBeNull();
  });
});

describe('inactive variants are not purchasable', () => {
  it('drops an option carried only by a deactivated variant', async () => {
    const { product, variants: before } = await publishWith('Two Strap Watch', [
      { price: '62000.00', options: { strap: 'Leather' } },
      { price: '68000.00', options: { strap: 'Steel link' } },
    ]);
    expect(buildOptionDimensions(before)[0].values).toHaveLength(2);

    const steel = before.find((v) => v.options.strap === 'Steel link')!;
    const { updateVariant } = await import('@/modules/catalog/product-service');
    const detail = await getProductBySlug(product.slug);
    const row = detail!.variants.find((v) => v.id === steel.id)!;
    await updateVariant(product.id, steel.id, { version: row.version, isActive: false }, null);

    const after = toSelectableVariants((await getProductBySlug(product.slug))!);
    expect(buildOptionDimensions(after)[0].values.map((v) => v.value)).toEqual(['Leather']);
    expect(resolveVariant(after, { strap: 'Steel link' })).toBeNull();
  });
});
