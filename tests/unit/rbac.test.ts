import { describe, expect, it } from 'vitest';
import {
  PERMISSIONS,
  ROLES,
  ROLE_PERMISSIONS,
  can,
  requireOwnership,
  requirePermission,
} from '@/core/security/rbac';
import type { SessionPrincipal } from '@/core/security/session';

const principal = (over: Partial<SessionPrincipal> = {}): SessionPrincipal => ({
  sessionId: 's1',
  userId: 'user-1',
  phoneE164: '+919876543210',
  email: null,
  status: 'active',
  roles: [ROLES.CUSTOMER],
  permissions: new Set<string>(),
  ...over,
});

describe('authorisation', () => {
  it('denies anonymous callers', () => {
    expect(can(null, PERMISSIONS.ORDER_READ_ANY)).toBe(false);
    expect(() => requirePermission(null, PERMISSIONS.ORDER_READ_ANY)).toThrow(/Authentication/);
  });

  it('denies a permission the principal was not granted', () => {
    const p = principal({ permissions: new Set([PERMISSIONS.ORDER_READ_OWN]) });
    expect(() => requirePermission(p, PERMISSIONS.ORDER_READ_ANY)).toThrow(/Missing permission/);
  });

  it('gives a catalog manager no user, order or settings permission', () => {
    const perms = new Set<string>(ROLE_PERMISSIONS[ROLES.CATALOG_MANAGER]);
    expect(perms.has(PERMISSIONS.PRODUCT_WRITE)).toBe(true);
    expect(perms.has(PERMISSIONS.PRODUCT_PUBLISH)).toBe(true);
    // Narrow by design: catalogue staff are not administrators.
    expect(perms.has(PERMISSIONS.USER_READ_ANY)).toBe(false);
    expect(perms.has(PERMISSIONS.USER_WRITE_ANY)).toBe(false);
    expect(perms.has(PERMISSIONS.ORDER_READ_ANY)).toBe(false);
    expect(perms.has(PERMISSIONS.SETTINGS_WRITE)).toBe(false);
    expect(perms.has(PERMISSIONS.PRODUCT_DELETE)).toBe(false);
  });

  it('returns 404, not 403, when a customer probes another customer id', () => {
    const p = principal();
    // A 403 would confirm the resource exists. Enumeration must not be possible.
    try {
      requireOwnership(p, 'someone-else', 'Order');
      throw new Error('should have thrown');
    } catch (e) {
      expect((e as { code: string }).code).toBe('NOT_FOUND');
    }
    expect(() => requireOwnership(p, 'user-1')).not.toThrow();
  });

  it('gives a customer no administrative permission', () => {
    const customerPerms = new Set<string>(ROLE_PERMISSIONS[ROLES.CUSTOMER]);
    for (const admin of [
      PERMISSIONS.USER_WRITE_ANY,
      PERMISSIONS.ORDER_READ_ANY,
      PERMISSIONS.PRODUCT_WRITE,
      PERMISSIONS.SETTINGS_WRITE,
      PERMISSIONS.AUDIT_READ,
    ]) {
      expect(customerPerms.has(admin)).toBe(false);
    }
  });

  it('grants super_admin every declared permission', () => {
    expect(new Set(ROLE_PERMISSIONS[ROLES.SUPER_ADMIN]).size).toBe(
      Object.values(PERMISSIONS).length
    );
  });

  it('declares no permission that is not in the catalogue', () => {
    const catalogue = new Set<string>(Object.values(PERMISSIONS));
    for (const [role, perms] of Object.entries(ROLE_PERMISSIONS)) {
      for (const p of perms) {
        expect(catalogue.has(p), `${role} references unknown permission ${p}`).toBe(true);
      }
    }
  });
});
