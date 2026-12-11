import { describe, expect, it } from 'vitest';
import { normalisePhone, tryNormalisePhone } from '@/core/security/phone';
import { generateOtp, hashOtp, maskPhone, otpMatches } from '@/core/security/otp';

describe('phone normalisation', () => {
  it('collapses every spelling of one number onto a single E.164 identity', () => {
    // If these diverged, the UNIQUE constraint on phone_e164 would be
    // meaningless and one subscriber could hold several accounts.
    const forms = ['+919876543210', '+91 98765 43210', '+91-98765-43210', '09876543210'];
    const results = forms.map((f) => normalisePhone(f, 'IN').e164);
    expect(new Set(results).size).toBe(1);
    expect(results[0]).toBe('+919876543210');
  });

  it('supports international country codes', () => {
    expect(normalisePhone('+447712345678').countryCode).toBe('GB');
    expect(normalisePhone('+971501234567').countryCode).toBe('AE');
    expect(normalisePhone('+6591234567').countryCode).toBe('SG');
    expect(normalisePhone('+61412345678').countryCode).toBe('AU');
  });

  it('refuses a landline, which can never receive the SMS', () => {
    // +44 20 7183 8750 is a London fixed line. Accepting it would create an
    // account that can never sign in again.
    expect(() => normalisePhone('+442071838750')).toThrow(/cannot receive SMS/);
  });

  it('rejects malformed and impossible numbers', () => {
    for (const bad of ['', '   ', 'abcdef', '+1', '12', '+99999999999999999']) {
      expect(() => normalisePhone(bad, 'IN')).toThrow();
    }
  });

  it('returns null rather than throwing on the lookup path', () => {
    expect(tryNormalisePhone('nonsense')).toBeNull();
    expect(tryNormalisePhone('+919876543210')).not.toBeNull();
  });
});

describe('OTP primitives', () => {
  it('generates codes of the right shape and avoids trivial ones', () => {
    const codes = Array.from({ length: 500 }, () => generateOtp());
    for (const c of codes) expect(c).toMatch(/^\d{6}$/);
    expect(codes).not.toContain('123456');
    expect(codes).not.toContain('000000');
  });

  it('is not predictable across a large sample', () => {
    const codes = new Set(Array.from({ length: 2000 }, () => generateOtp()));
    // 2000 draws from a 10^6 space: collisions are expected but clustering
    // would signal a broken generator.
    expect(codes.size).toBeGreaterThan(1900);
  });

  it('binds the digest to the phone number so a hash cannot be replayed', () => {
    const code = '246813';
    const a = hashOtp(code, '+919876543210');
    const b = hashOtp(code, '+919876543211');
    expect(a).not.toBe(b);
    expect(otpMatches(code, '+919876543210', a)).toBe(true);
    expect(otpMatches(code, '+919876543211', a)).toBe(false);
  });

  it('never stores anything resembling the code', () => {
    const hash = hashOtp('246813', '+919876543210');
    expect(hash).not.toContain('246813');
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('rejects a wrong code', () => {
    const hash = hashOtp('246813', '+919876543210');
    expect(otpMatches('246814', '+919876543210', hash)).toBe(false);
    expect(otpMatches('', '+919876543210', hash)).toBe(false);
  });

  it('masks numbers for logs', () => {
    expect(maskPhone('+919876543210')).toBe('+9198*****210');
    expect(maskPhone('+919876543210')).not.toContain('6543');
  });
});
