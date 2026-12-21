import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import { isProduction } from '../config/env';
import { requireAuthSecret } from '../config/env';

/**
 * One-time passcode primitives.
 *
 * Generation uses `crypto.randomInt`, which draws from the OS CSPRNG and is
 * rejection-sampled so the distribution is uniform. `Math.random()` is
 * predictable from a handful of outputs and must never appear on this path.
 *
 * Storage is HMAC-SHA256 keyed with a server-side pepper (AUTH_SECRET) that
 * lives in the environment, not the database. A six-digit code has ~20 bits of
 * entropy, so a plain SHA-256 digest is exhaustible from a database dump in
 * microseconds; the pepper means a dump alone is not enough to recover codes.
 *
 * A slow KDF (scrypt/argon2) is deliberately NOT used. It would not
 * meaningfully raise the cost of a 20-bit search for anyone holding the
 * pepper, and it would hand an attacker a CPU-exhaustion vector on an
 * unauthenticated endpoint. Brute force is instead bounded by the attempt
 * ceiling, the short expiry and the rate limiter.
 */

export const OTP_LENGTH = 6;
export const OTP_TTL_MS = 5 * 60_000;
export const OTP_MAX_ATTEMPTS = 5;
export const OTP_RESEND_COOLDOWN_MS = 60_000;

/** Codes that would look broken or be guessed first. */
const WEAK_CODES = new Set(['000000', '111111', '123456', '654321', '999999']);

export function generateOtp(length = OTP_LENGTH): string {
  const max = 10 ** length;
  for (let i = 0; i < 10; i++) {
    const code = String(randomInt(0, max)).padStart(length, '0');
    if (!WEAK_CODES.has(code)) return code;
  }
  // Astronomically unlikely; fail loudly rather than return a weak code.
  throw new Error('Could not generate an acceptable OTP');
}

/**
 * A fixed development code for one number, or null.
 *
 * ── Why this is allowed to exist at all ────────────────────────────────────
 * Real SMS to Indian numbers needs DLT registration, which takes days. Until
 * it clears there is no way to receive a code, so development needs a
 * predictable way back in.
 *
 * ── Why it can never reach production ──────────────────────────────────────
 * The gate is the first line and it is on `APP_ENV`, not on whether the
 * variable happens to be set. A constant code on a public storefront is not a
 * weakened check, it is the absence of one: anyone could type the owner's
 * number, enter the code and reach the admin. Note that the two codes this
 * was built for, `000000` and `111111`, are both in `WEAK_CODES` above —
 * codes this module refuses to generate precisely because they are guessed
 * first.
 *
 * Returning null falls through to a real random code, so a missing or
 * malformed entry degrades to normal behaviour rather than to a fixed one.
 */
export function fixedOtpFor(phoneE164: string): string | null {
  if (isProduction) return null;

  const configured = process.env.DEV_FIXED_OTPS;
  if (!configured) return null;

  for (const pair of configured.split(',')) {
    const [phone, code] = pair.split(':').map((part) => part.trim());
    if (!phone || !code) continue;
    if (phone !== phoneE164) continue;
    // A fixed code still has to be the shape the verifier expects, or it
    // would be accepted here and rejected at the comparison.
    if (!new RegExp(`^\\d{${OTP_LENGTH}}$`).test(code)) continue;
    return code;
  }

  return null;
}

export function hashOtp(code: string, phoneE164: string): string {
  // The phone number is bound into the digest so a hash captured for one
  // number cannot be replayed against a challenge issued for another.
  return createHmac('sha256', requireAuthSecret())
    .update(`${phoneE164}:${code}`)
    .digest('hex');
}

/** Constant-time comparison — a byte-by-byte early exit leaks the code. */
export function otpMatches(code: string, phoneE164: string, storedHash: string): boolean {
  const computed = Buffer.from(hashOtp(code, phoneE164), 'hex');
  const stored = Buffer.from(storedHash, 'hex');
  return computed.length === stored.length && timingSafeEqual(computed, stored);
}

export const otpExpiry = (from = new Date()): Date => new Date(from.getTime() + OTP_TTL_MS);

/** Masked for logs and UI: +9198*****210. Never log the full number. */
export function maskPhone(phoneE164: string): string {
  if (phoneE164.length < 8) return '***';
  return `${phoneE164.slice(0, 5)}${'*'.repeat(phoneE164.length - 8)}${phoneE164.slice(-3)}`;
}
