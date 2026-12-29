import { z } from 'zod';

/**
 * What an admin may send about a shipment.
 *
 * Every field is optional on its own because the form is filled in two
 * sittings — measurements before the parcel is booked, the airway bill
 * after. The rule that an AWB and a courier must arrive together is a
 * business rule and lives in the service, not here: a schema that enforced
 * it would also refuse a legitimate "just the weight" save.
 */

/** Shiprocket's airway bills are alphanumeric; reject anything with spaces. */
const awb = z
  .string()
  .trim()
  .min(4)
  .max(64)
  .regex(/^[A-Za-z0-9._-]+$/, 'An AWB has no spaces or punctuation beyond . _ -');

const url = z
  .string()
  .trim()
  .max(500)
  .refine((v) => /^https?:\/\//i.test(v), 'A tracking link must be an http(s) URL.');

export const fulfillmentDetailsSchema = z.object({
  providerOrderId: z.string().trim().max(64).nullish(),
  awbCode: awb.nullish(),
  courierName: z.string().trim().max(120).nullish(),
  trackingUrl: url.nullish(),
  /** ISO date. The day it was handed over, which is not always today. */
  shippedAt: z.string().datetime().nullish(),
  weightGrams: z.number().int().min(1).max(100_000).nullish(),
  lengthCm: z.number().int().min(1).max(500).nullish(),
  widthCm: z.number().int().min(1).max(500).nullish(),
  heightCm: z.number().int().min(1).max(500).nullish(),
  notes: z.string().trim().max(1_000).nullish(),
});

export type FulfillmentDetailsInput = z.infer<typeof fulfillmentDetailsSchema>;

export const FULFILLMENT_STATUSES = [
  'paid',
  'processing',
  'ready_to_ship',
  'shipped',
  'in_transit',
  'out_for_delivery',
  'delivered',
  'cancelled',
  'rto',
  'returned',
] as const;

export type FulfillmentStatus = (typeof FULFILLMENT_STATUSES)[number];

export const fulfillmentStatusChangeSchema = z.object({
  toStatus: z.enum(FULFILLMENT_STATUSES),
  /**
   * Mandatory.
   *
   * This is the record someone reads in six months when a customer says the
   * parcel never arrived. "Moved to delivered" with no reason is
   * indistinguishable from a misclick.
   */
  note: z.string().trim().min(3, 'Say why this changed.').max(500),
});

export type FulfillmentStatusChangeInput = z.infer<typeof fulfillmentStatusChangeSchema>;
