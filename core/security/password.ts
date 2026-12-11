import {
  randomBytes,
  scrypt as scryptCb,
  timingSafeEqual,
  type ScryptOptions,
} from 'node:crypto';
import { promisify } from 'node:util';

// promisify loses the options overload, so the signature is restated here.
const scrypt = promisify(scryptCb) as (
  password: string | Buffer,
  salt: string | Buffer,
  keylen: number,
  options: ScryptOptions
) => Promise<Buffer>;

/**
 * Password hashing with scrypt from Node's standard library.
 *
 * Why not argon2/bcrypt packages: both are native addons. On Vercel's Node
 * runtime a native binary has to match the deployment target exactly, and a
 * mismatch surfaces as a runtime crash in the login path — the one place that
 * must never be fragile. scrypt is memory-hard, is in the Node core crypto
 * module (OpenSSL), carries no supply-chain surface, and is explicitly
 * recommended by OWASP for password storage.
 *
 * Parameters are stored inside the digest so they can be raised later and old
 * hashes still verify; `needsRehash` tells the login path when to upgrade.
 */

const N = 2 ** 16; // CPU/memory cost — ~64 MiB per hash
const r = 8;
const p = 1;
const KEY_LEN = 64;
const SALT_LEN = 16;
const MAX_PASSWORD_BYTES = 1024;

export async function hashPassword(password: string): Promise<string> {
  assertLength(password);
  const salt = randomBytes(SALT_LEN);
  const key = (await scrypt(password.normalize('NFKC'), salt, KEY_LEN, {
    N,
    r,
    p,
    maxmem: 256 * 1024 * 1024,
  }));
  return `scrypt$${N}$${r}$${p}$${salt.toString('base64')}$${key.toString('base64')}`;
}

export async function verifyPassword(password: string, digest: string): Promise<boolean> {
  try {
    assertLength(password);
    const [scheme, nStr, rStr, pStr, saltB64, keyB64] = digest.split('$');
    if (scheme !== 'scrypt') return false;

    const salt = Buffer.from(saltB64, 'base64');
    const expected = Buffer.from(keyB64, 'base64');
    const actual = (await scrypt(password.normalize('NFKC'), salt, expected.length, {
      N: Number(nStr),
      r: Number(rStr),
      p: Number(pStr),
      maxmem: 256 * 1024 * 1024,
    }));

    return actual.length === expected.length && timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

/** True when a stored hash uses weaker parameters than the current policy. */
export function needsRehash(digest: string): boolean {
  const [scheme, nStr] = digest.split('$');
  return scheme !== 'scrypt' || Number(nStr) < N;
}

function assertLength(password: string) {
  if (Buffer.byteLength(password, 'utf8') > MAX_PASSWORD_BYTES) {
    // Unbounded input into a memory-hard KDF is a denial-of-service vector.
    throw new Error('Password exceeds maximum supported length');
  }
}
