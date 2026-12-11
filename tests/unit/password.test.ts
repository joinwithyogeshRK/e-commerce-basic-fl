import { describe, expect, it } from 'vitest';
import { hashPassword, needsRehash, verifyPassword } from '@/core/security/password';

describe('password hashing', () => {
  it('verifies a correct password', async () => {
    const digest = await hashPassword('correct horse battery staple');
    expect(await verifyPassword('correct horse battery staple', digest)).toBe(true);
  });

  it('rejects an incorrect password', async () => {
    const digest = await hashPassword('correct horse battery staple');
    expect(await verifyPassword('Correct horse battery staple', digest)).toBe(false);
    expect(await verifyPassword('', digest)).toBe(false);
  });

  it('salts: the same password hashes differently every time', async () => {
    const a = await hashPassword('same-password');
    const b = await hashPassword('same-password');
    expect(a).not.toBe(b);
    expect(await verifyPassword('same-password', a)).toBe(true);
    expect(await verifyPassword('same-password', b)).toBe(true);
  });

  it('never stores the plaintext', async () => {
    const digest = await hashPassword('hunter2');
    expect(digest).not.toContain('hunter2');
    expect(digest.startsWith('scrypt$')).toBe(true);
  });

  it('returns false rather than throwing on a malformed digest', async () => {
    expect(await verifyPassword('x', 'not-a-digest')).toBe(false);
    expect(await verifyPassword('x', '')).toBe(false);
    expect(await verifyPassword('x', 'bcrypt$2a$10$abc')).toBe(false);
  });

  it('normalises unicode so equivalent inputs verify', async () => {
    const composed = 'café';            // U+00E9
    const decomposed = 'café';    // e + combining acute
    const digest = await hashPassword(composed);
    expect(await verifyPassword(decomposed, digest)).toBe(true);
  });

  it('refuses unbounded input into a memory-hard KDF', async () => {
    await expect(hashPassword('a'.repeat(5000))).rejects.toThrow();
  });

  it('flags legacy digests for rehash', () => {
    expect(needsRehash('scrypt$1024$8$1$salt$hash')).toBe(true);
    expect(needsRehash('argon2id$v=19$...')).toBe(true);
  });
});
