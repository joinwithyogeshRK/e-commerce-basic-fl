import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Fixed development sign-in codes.
 *
 * One property matters more than the rest: **this must be inert in
 * production**. A constant code on a public storefront is not a weakened
 * check, it is the absence of one — anyone could type the owner's number,
 * enter `000000` and reach the admin.
 *
 * The gate is on `APP_ENV`, not on whether the variable happens to be set,
 * so these load the module twice with different environments rather than
 * trusting a single import.
 */

const ADMIN = '+917837322069';
const TEST = '+917878787878';
const PAIRS = `${ADMIN}:000000,${TEST}:111111`;

/** Loads `fixedOtpFor` fresh against a given APP_ENV. */
async function load(appEnv: string, fixed?: string, prod?: string) {
  vi.resetModules();
  process.env.APP_ENV = appEnv;
  process.env.AUTH_SECRET = process.env.AUTH_SECRET ?? 'x'.repeat(48);
  process.env.APP_BASE_URL = 'https://example.test';
  process.env.DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://u:p@localhost:5432/d';
  if (fixed === undefined) delete process.env.DEV_FIXED_OTPS;
  else process.env.DEV_FIXED_OTPS = fixed;
  if (prod === undefined) delete process.env.PROD_SIGNIN_CODES;
  else process.env.PROD_SIGNIN_CODES = prod;
  return (await import('@/core/security/otp')).fixedOtpFor;
}

const ORIGINAL = { ...process.env };

beforeEach(() => {
  process.env = { ...ORIGINAL };
});

afterEach(() => {
  process.env = { ...ORIGINAL };
  vi.resetModules();
});

describe('a fixed code never applies in production', () => {
  it('returns null in production even when one is configured', async () => {
    const fixedOtpFor = await load('production', PAIRS);
    // The configuration is present and correct, and is still ignored.
    expect(fixedOtpFor(ADMIN)).toBeNull();
    expect(fixedOtpFor(TEST)).toBeNull();
  });

  it('returns the code outside production', async () => {
    const fixedOtpFor = await load('local', PAIRS);
    expect(fixedOtpFor(ADMIN)).toBe('000000');
    expect(fixedOtpFor(TEST)).toBe('111111');
  });
});

describe('anything unclear falls back to a random code', () => {
  it('returns null when nothing is configured', async () => {
    const fixedOtpFor = await load('local');
    expect(fixedOtpFor(ADMIN)).toBeNull();
  });

  it('returns null for a number that is not listed', async () => {
    const fixedOtpFor = await load('local', PAIRS);
    expect(fixedOtpFor('+919999999999')).toBeNull();
  });

  it('matches the full number, not a prefix or suffix', async () => {
    const fixedOtpFor = await load('local', PAIRS);
    expect(fixedOtpFor('917837322069')).toBeNull();
    expect(fixedOtpFor('+9178373220690')).toBeNull();
  });

  it('skips a malformed pair rather than guessing at it', async () => {
    const fixedOtpFor = await load('local', `garbage,${ADMIN}:000000,alsogarbage`);
    // The good pair still works and the noise is ignored.
    expect(fixedOtpFor(ADMIN)).toBe('000000');
  });

  it('rejects a code that is not six digits', async () => {
    // Accepted here it would simply fail at the comparison, which is a
    // confusing way to discover a typo in configuration.
    const short = await load('local', `${ADMIN}:0000`);
    expect(short(ADMIN)).toBeNull();

    const long = await load('local', `${ADMIN}:0000000`);
    expect(long(ADMIN)).toBeNull();

    const alpha = await load('local', `${ADMIN}:00a000`);
    expect(alpha(ADMIN)).toBeNull();
  });

  it('tolerates spacing around the pairs', async () => {
    const fixedOtpFor = await load('local', ` ${ADMIN} : 000000 ,  ${TEST} : 111111 `);
    expect(fixedOtpFor(ADMIN)).toBe('000000');
    expect(fixedOtpFor(TEST)).toBe('111111');
  });
});

/**
 * The production break-glass.
 *
 * Deliberately a different variable from the development one, so that
 * copying a dev value into a live deployment cannot put a guessable code on
 * a public store.
 */
describe('the production break-glass', () => {
  const STRONG = '486886';

  it('lets an allowlisted number sign in with a strong code', async () => {
    const fixedOtpFor = await load('production', undefined, `${ADMIN}:${STRONG}`);
    expect(fixedOtpFor(ADMIN)).toBe(STRONG);
  });

  it('REFUSES a weak code in production', async () => {
    // The whole argument for allowing a standing code rests on the search
    // space being a million. It collapses for a code anyone tries first, so
    // this must refuse rather than merely discourage.
    for (const weak of ['000000', '111111', '123456', '654321', '999999']) {
      const fixedOtpFor = await load('production', undefined, `${ADMIN}:${weak}`);
      expect(fixedOtpFor(ADMIN)).toBeNull();
    }
  });

  it('refuses a weak code without discarding a good one beside it', async () => {
    const fixedOtpFor = await load(
      'production',
      undefined,
      `${ADMIN}:000000,${TEST}:${STRONG}`
    );
    expect(fixedOtpFor(ADMIN)).toBeNull();
    expect(fixedOtpFor(TEST)).toBe(STRONG);
  });

  it('still only matches a listed number', async () => {
    const fixedOtpFor = await load('production', undefined, `${ADMIN}:${STRONG}`);
    expect(fixedOtpFor(TEST)).toBeNull();
    expect(fixedOtpFor('+919999999999')).toBeNull();
  });

  it('is ignored outside production, where the dev variable rules', async () => {
    // Otherwise a production code would quietly become the development one
    // too, and the two environments would stop being distinguishable.
    const fixedOtpFor = await load('local', undefined, `${ADMIN}:${STRONG}`);
    expect(fixedOtpFor(ADMIN)).toBeNull();
  });

  it('does not read the development variable in production', async () => {
    const fixedOtpFor = await load('production', `${ADMIN}:${STRONG}`, undefined);
    expect(fixedOtpFor(ADMIN)).toBeNull();
  });
});
