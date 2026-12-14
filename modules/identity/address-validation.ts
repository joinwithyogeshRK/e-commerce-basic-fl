import { z } from 'zod';

/**
 * Indian delivery addresses.
 *
 * Validation is specific rather than generic because a wrong PIN code is a
 * parcel that does not arrive. India is the launch market and the only one
 * supported; `countryCode` is constrained accordingly rather than accepting
 * an arbitrary country we cannot ship to.
 */

/**
 * Indian PIN codes are exactly six digits and never begin with zero — the
 * first digit is the postal region, numbered 1–8 (9 is Army Postal Service).
 */
export const indianPinCodeSchema = z
  .string()
  .trim()
  .regex(/^[1-9][0-9]{5}$/, 'Enter a valid 6-digit PIN code.');

/**
 * Indian mobile numbers: 10 digits beginning 6–9, optionally prefixed +91.
 *
 * Normalised to E.164 so it matches the format the authentication module
 * already stores, rather than introducing a second phone representation.
 */
export const indianPhoneSchema = z
  .string()
  .trim()
  .transform((v) => v.replace(/[\s()-]/g, ''))
  .refine(
    (v) => /^(?:\+91)?[6-9][0-9]{9}$/.test(v),
    'Enter a valid 10-digit Indian mobile number.'
  )
  .transform((v) => (v.startsWith('+91') ? v : `+91${v}`));

/** The 28 states and 8 union territories. */
export const INDIAN_STATES = [
  'Andhra Pradesh', 'Arunachal Pradesh', 'Assam', 'Bihar', 'Chhattisgarh', 'Goa',
  'Gujarat', 'Haryana', 'Himachal Pradesh', 'Jharkhand', 'Karnataka', 'Kerala',
  'Madhya Pradesh', 'Maharashtra', 'Manipur', 'Meghalaya', 'Mizoram', 'Nagaland',
  'Odisha', 'Punjab', 'Rajasthan', 'Sikkim', 'Tamil Nadu', 'Telangana', 'Tripura',
  'Uttar Pradesh', 'Uttarakhand', 'West Bengal',
  'Andaman and Nicobar Islands', 'Chandigarh',
  'Dadra and Nagar Haveli and Daman and Diu', 'Delhi', 'Jammu and Kashmir',
  'Ladakh', 'Lakshadweep', 'Puducherry',
] as const;

const addressFields = {
  type: z.enum(['shipping', 'billing']).default('shipping'),
  fullName: z.string().trim().min(2, 'Enter the recipient name.').max(200),
  phone: indianPhoneSchema,
  /** House or building number, and the building name. */
  line1: z.string().trim().min(3, 'Enter the house or building details.').max(255),
  /** Street, area or locality. */
  line2: z.string().trim().max(255).nullish(),
  landmark: z.string().trim().max(200).nullish(),
  city: z.string().trim().min(2).max(120),
  state: z.enum(INDIAN_STATES),
  postalCode: indianPinCodeSchema,
  /**
   * India only for now. Widening this is a business decision about where the
   * brand ships, not a validation relaxation.
   */
  countryCode: z.literal('IN').default('IN'),
  isDefault: z.boolean().default(false),
};

export const createAddressSchema = z.object(addressFields);

export const updateAddressSchema = z.object({
  ...addressFields,
  type: z.enum(['shipping', 'billing']).optional(),
  fullName: addressFields.fullName.optional(),
  phone: indianPhoneSchema.optional(),
  line1: addressFields.line1.optional(),
  city: addressFields.city.optional(),
  state: z.enum(INDIAN_STATES).optional(),
  postalCode: indianPinCodeSchema.optional(),
  countryCode: z.literal('IN').optional(),
  isDefault: z.boolean().optional(),
});

export const addressIdParamSchema = z.object({ addressId: z.uuid() });

export type CreateAddressInput = z.infer<typeof createAddressSchema>;
export type UpdateAddressInput = z.infer<typeof updateAddressSchema>;
