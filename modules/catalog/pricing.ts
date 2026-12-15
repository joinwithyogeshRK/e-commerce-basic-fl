import { and, eq, isNull, sql } from 'drizzle-orm';
import type { Tx } from '@/core/db/client';
import { productVariants, products } from './schema';

/**
 * Denormalised price recomputation.
 *
 * `products.min_price`, `max_price` and `on_sale` exist so a listing can sort
 * and filter on price without joining variants. That is a cache, and a cache
 * that is updated by hand eventually disagrees with its source. Every variant
 * write therefore ends here, inside the same transaction, recomputing all
 * three from the variants that actually exist.
 *
 * The aggregate runs in Postgres on `numeric`, never in JavaScript on floats,
 * so the stored range is exactly a value some variant really has.
 *
 * `currency` belongs to the same cache and was omitted from it, so the field
 * the listing renders drifted from the variants it claims to describe: the
 * seeded cashmere scarf served `220.00 USD` on a variant priced `220.00 INR`.
 * It is recomputed here on one condition — the active variants must agree.
 * With zero variants there is nothing to derive from, and with several
 * currencies there is no single right answer, so in both cases the stored
 * value is left alone and `assertVariantCurrency` is what prevents the
 * disagreement arising in the first place.
 */
export async function recomputeProductPricing(productId: string, tx: Tx): Promise<void> {
  await tx.execute(sql`
    update ${products} p
    set min_price = agg.min_price,
        max_price = agg.max_price,
        on_sale   = agg.on_sale,
        currency  = coalesce(agg.currency, p.currency),
        updated_at = now()
    from (
      select
        min(v.price)  as min_price,
        max(v.price)  as max_price,
        coalesce(bool_or(v.compare_at_price is not null and v.compare_at_price > v.price), false) as on_sale,
        case when count(distinct v.currency) = 1 then min(v.currency) end as currency
      from ${productVariants} v
      where v.product_id = ${productId}
        and v.is_active = true
        and v.deleted_at is null
    ) agg
    where p.id = ${productId}
  `);
}

/**
 * Whether a product currently satisfies the publishability rules.
 *
 * Checked in the service before a publish so the administrator gets a list of
 * what is missing. The database CHECK constraint is still the authority — this
 * produces a good error message, it does not replace the guarantee.
 */
export async function publishBlockers(productId: string, tx: Tx): Promise<string[]> {
  const [row] = await tx
    .select({
      description: products.description,
      activeVariants: sql<number>`(
        select count(*)::int from ${productVariants} v
        where v.product_id = ${products}.id and v.is_active = true and v.deleted_at is null
      )`,
    })
    .from(products)
    .where(eq(products.id, productId))
    .limit(1);

  const blockers: string[] = [];
  if (!row) return ['The product no longer exists.'];
  if (!row.description || row.description.trim().length === 0) {
    blockers.push('A product description is required before publishing.');
  }
  if (Number(row.activeVariants) === 0) {
    blockers.push('At least one active variant with a price is required before publishing.');
  }
  return blockers;
}

/** Active, non-deleted variant predicate — shared by pricing and reads. */
export const activeVariant = () =>
  and(eq(productVariants.isActive, true), isNull(productVariants.deletedAt));
