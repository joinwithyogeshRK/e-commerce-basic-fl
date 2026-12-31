import { describe, expect, it } from 'vitest';
import {
  PERMISSIONS,
  ROLES,
  ROLE_PERMISSIONS,
  can,
  requireOwnership,
  requirePermission,
  highestRole,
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

/**
 * Which role the audit trail records when somebody holds several.
 *
 * ── The bug this exists to prevent ─────────────────────────────────────────
 * `recordAudit` stored `actor.roles[0]` — whichever the role join happened
 * to return first. Every staff account also holds `customer`, and that is
 * the one it kept, so the trail showed a *customer* clearing the store's
 * settings and deleting product images. An audit log exists to say who did
 * a thing and what they were entitled to do it as; recording the least
 * privileged of their roles answers that question backwards.
 */
describe('highestRole', () => {
  it('picks the privileged role, not the first one listed', () => {
    // The real shape: every staff account carries `customer` too.
    expect(highestRole(['customer', 'super_admin'])).toBe('super_admin');
    expect(highestRole(['customer', 'admin'])).toBe('admin');
    expect(highestRole(['customer', 'support'])).toBe('support');
  });

  it('does not depend on the order they arrive in', () => {
    expect(highestRole(['super_admin', 'customer'])).toBe('super_admin');
    expect(highestRole(['customer', 'super_admin'])).toBe('super_admin');
  });

  it('ranks the roles as the permission model does', () => {
    expect(highestRole(['support', 'catalog_manager'])).toBe('catalog_manager');
    expect(highestRole(['catalog_manager', 'admin'])).toBe('admin');
    expect(highestRole(['admin', 'super_admin'])).toBe('super_admin');
  });

  it('reports a role it has never heard of rather than dropping it', () => {
    // A role added to the database before it is added here must still show
    // up in the trail — an unattributed action is worse than an odd label.
    expect(highestRole(['warehouse_picker'])).toBe('warehouse_picker');
    // But a known privileged role still wins.
    expect(highestRole(['warehouse_picker', 'super_admin'])).toBe('super_admin');
  });

  it('says nothing when there is nothing to say', () => {
    expect(highestRole([])).toBeNull();
    expect(highestRole(undefined)).toBeNull();
  });
});
