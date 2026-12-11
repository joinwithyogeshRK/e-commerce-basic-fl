import { z } from 'zod';

/**
 * Validation schemas live beside their domain and are the single definition of
 * what the system accepts. The HTTP layer parses with these; TypeScript types
 * are inferred from them, so a schema change breaks compilation at every call
 * site rather than failing silently at runtime.
 */

export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(3)
  .max(320)
  .email('Enter a valid email address');

/**
 * Minimum length is the control that actually matters; composition rules push
 * users toward predictable patterns. 12 characters, no arbitrary ceiling below
 * the KDF's own limit. (NIST SP 800-63B.)
 */
export const passwordSchema = z
  .string()
  .min(12, 'Use at least 12 characters')
  .max(200, 'Password is too long');

export const loginSchema = z.object({
  email: emailSchema,
  // Not `passwordSchema`: an existing account may predate a policy change, and
  // rejecting it at login would lock the user out of their own account.
  password: z.string().min(1).max(200),
});

export const registerSchema = z.object({
  email: emailSchema,
  password: passwordSchema,
  firstName: z.string().trim().min(1).max(100).optional(),
  lastName: z.string().trim().min(1).max(100).optional(),
});

export const addressSchema = z.object({
  type: z.enum(['shipping', 'billing']).default('shipping'),
  fullName: z.string().trim().min(2).max(200),
  phone: z.string().trim().min(7).max(32),
  line1: z.string().trim().min(4).max(255),
  line2: z.string().trim().max(255).optional(),
  city: z.string().trim().min(2).max(120),
  state: z.string().trim().min(2).max(120),
  postalCode: z.string().trim().min(3).max(24),
  countryCode: z.string().trim().length(2).toUpperCase().default('IN'),
  isDefault: z.boolean().default(false),
});

export type LoginInput = z.infer<typeof loginSchema>;
export type RegisterInput = z.infer<typeof registerSchema>;
export type AddressInput = z.infer<typeof addressSchema>;
