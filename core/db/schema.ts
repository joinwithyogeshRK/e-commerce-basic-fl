/**
 * Schema barrel.
 *
 * Tables are defined inside their owning domain module so that boundaries are
 * visible in the file tree; this file is the single flat surface that Drizzle
 * Kit and the query builder need.
 */
export * from '@/modules/identity/schema';
export * from '@/modules/catalog/schema';
export * from '@/modules/inventory/schema';
export * from '@/modules/cart/schema';
export * from '@/modules/orders/schema';
export * from '@/modules/payments/schema';
export * from '@/modules/fulfillment/schema';
export * from '@/modules/platform/schema';
