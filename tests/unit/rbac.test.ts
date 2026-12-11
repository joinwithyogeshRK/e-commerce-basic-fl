import { describe, expect, it } from 'vitest';
import {
  PERMISSIONS,
  ROLES,
  ROLE_PERMISSIONS,
  can,
  requireOwnership,
  requirePermission,
  requireSellerAccess,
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
  sellerIds: [],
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

  it('isolates sellers from each other', () => {
    const seller = principal({ sellerIds: ['seller-a'] });
    expect(() => requireSellerAccess(seller, 'seller-a')).not.toThrow();
    expect(() => requireSellerAccess(seller, 'seller-b')).toThrow(/another seller/);
  });

  it('lets a platform-wide permission cross seller boundaries explicitly', () => {
    const admin = principal({ permissions: new Set([PERMISSIONS.ORDER_READ_ANY]) });
    expect(() => requireSellerAccess(admin, 'any-seller')).not.toThrow();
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
      PERMISSIONS.PRODUCT_WRITE_ANY,
      PERMISSIONS.SETTINGS_WRITE,
      PERMISSIONS.AUDIT_READ,
    ]) {
      expect(customerPerms.has(admin)).toBe(false);
    }
  });

  it('gives a seller no cross-tenant or platform permission', () => {
    const sellerPerms = new Set<string>(ROLE_PERMISSIONS[ROLES.SELLER]);
    expect(sellerPerms.has(PERMISSIONS.PRODUCT_WRITE_ANY)).toBe(false);
    expect(sellerPerms.has(PERMISSIONS.ORDER_READ_ANY)).toBe(false);
    expect(sellerPerms.has(PERMISSIONS.INVENTORY_WRITE_ANY)).toBe(false);
    expect(sellerPerms.has(PERMISSIONS.USER_READ_ANY)).toBe(false);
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
