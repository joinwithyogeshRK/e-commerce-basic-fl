import { z } from 'zod';

/**
 * Identity validation.
 *
 * Phone is the authentication identity. There is no password schema and no
 * email-based credential schema anywhere in this module, by design.
 */

/**
 * Loose at the edge, strict in the service.
 *
 * This only rejects obvious junk and caps length; `normalisePhone` does the
 * real E.164 parsing and mobile-line check. Keeping the authoritative rule in
 * one place means the HTTP schema and the service can never disagree.
 */
export const phoneInputSchema = z
  .string()
  .trim()
  .min(6, 'Enter your mobile number')
  .max(24)
  .regex(/^[+0-9()\-.\s]+$/, 'Enter a valid mobile number');

export const countryCodeSchema = z
  .string()
  .trim()
  .length(2)
  .toUpperCase()
  .regex(/^[A-Z]{2}$/, 'Country must be a two-letter ISO code');

export const requestOtpSchema = z.object({
  phone: phoneInputSchema,
  country: countryCodeSchema.optional(),
});

export const verifyOtpSchema = z.object({
  phone: phoneInputSchema,
  // Digits only, bounded. Length is re-checked in the service.
  code: z.string().trim().regex(/^\d{4,8}$/, 'Enter the code from your SMS'),
  country: countryCodeSchema.optional(),
  /** Where to send the user afterwards. Validated as a safe relative path. */
  next: z
    .string()
    .max(512)
    .regex(/^\/(?!\/)[\w\-./?=&%#]*$/, 'Invalid redirect target')
    .optional(),
});

/** Optional contact details — never required, never a login factor. */
export const profileSchema = z.object({
  firstName: z.string().trim().min(1).max(100).optional(),
  lastName: z.string().trim().min(1).max(100).optional(),
  email: z.string().trim().toLowerCase().email().max(320).optional(),
  locale: z.string().trim().max(16).optional(),
});

export const addressSchema = z.object({
  type: z.enum(['shipping', 'billing']).default('shipping'),
  fullName: z.string().trim().min(2).max(200),
  phone: phoneInputSchema,
  line1: z.string().trim().min(4).max(255),
  line2: z.string().trim().max(255).optional(),
  city: z.string().trim().min(2).max(120),
  state: z.string().trim().min(2).max(120),
  postalCode: z.string().trim().min(3).max(24),
  countryCode: countryCodeSchema.default('IN'),
  isDefault: z.boolean().default(false),
});

export type RequestOtpBody = z.infer<typeof requestOtpSchema>;
export type VerifyOtpBody = z.infer<typeof verifyOtpSchema>;
export type ProfileInput = z.infer<typeof profileSchema>;
export type AddressInput = z.infer<typeof addressSchema>;
