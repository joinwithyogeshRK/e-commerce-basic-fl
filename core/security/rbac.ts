import { AppError } from '../errors/app-error';
import type { SessionPrincipal } from './session';

/**
 * Permission catalogue.
 *
 * Permissions are `domain:resource.action`. Keeping the canonical list in code
 * gives compile-time safety at call sites; the database rows are the runtime
 * source of truth and are reconciled from this list by the seed script.
 */
export const PERMISSIONS = {
  // Catalog
  PRODUCT_READ_ANY: 'catalog:product.read_any',
  PRODUCT_WRITE: 'catalog:product.write',
  PRODUCT_PUBLISH: 'catalog:product.publish',
  PRODUCT_ARCHIVE: 'catalog:product.archive',
  PRODUCT_DELETE: 'catalog:product.delete',
  CATEGORY_WRITE: 'catalog:category.write',
  COLLECTION_WRITE: 'catalog:collection.write',
  MEDIA_WRITE: 'catalog:media.write',
  BRAND_WRITE: 'catalog:brand.write',

  // Inventory (Phase 4)
  INVENTORY_READ: 'inventory:stock.read',
  INVENTORY_WRITE: 'inventory:stock.write',

  // Orders
  ORDER_READ_OWN: 'orders:order.read_own',
  ORDER_READ_ANY: 'orders:order.read_any',
  ORDER_WRITE_ANY: 'orders:order.write_any',

  // Returns
  RETURN_REQUEST_OWN: 'returns:return.request_own',
  RETURN_MANAGE_ANY: 'returns:return.manage_any',

  // Reviews
  REVIEW_WRITE_OWN: 'reviews:review.write_own',
  REVIEW_MODERATE: 'reviews:review.moderate',

  // Platform administration
  USER_READ_ANY: 'admin:user.read_any',
  USER_WRITE_ANY: 'admin:user.write_any',
  PROMOTION_WRITE: 'admin:promotion.write',
  REPORT_READ: 'admin:report.read',
  AUDIT_READ: 'admin:audit.read',
  SETTINGS_WRITE: 'admin:settings.write',
} as const;

export type Permission = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];

/**
 * Roles. Single brand, so there is no seller tier: staff who manage the
 * catalogue are `catalog_manager`, a deliberately narrow role that can edit
 * and publish products but cannot touch users, orders or settings.
 */
export const ROLES = {
  CUSTOMER: 'customer',
  CATALOG_MANAGER: 'catalog_manager',
  SUPPORT: 'support',
  ADMIN: 'admin',
  SUPER_ADMIN: 'super_admin',
} as const;

export type RoleKey = (typeof ROLES)[keyof typeof ROLES];

/** Default grants, applied by the seed script. */
export const ROLE_PERMISSIONS: Record<RoleKey, Permission[]> = {
  [ROLES.CUSTOMER]: [
    PERMISSIONS.ORDER_READ_OWN,
    PERMISSIONS.RETURN_REQUEST_OWN,
    PERMISSIONS.REVIEW_WRITE_OWN,
  ],
  [ROLES.CATALOG_MANAGER]: [
    PERMISSIONS.PRODUCT_READ_ANY,
    PERMISSIONS.PRODUCT_WRITE,
    PERMISSIONS.PRODUCT_PUBLISH,
    PERMISSIONS.PRODUCT_ARCHIVE,
    PERMISSIONS.CATEGORY_WRITE,
    PERMISSIONS.COLLECTION_WRITE,
    PERMISSIONS.MEDIA_WRITE,
    PERMISSIONS.INVENTORY_READ,
  ],
  [ROLES.SUPPORT]: [
    PERMISSIONS.ORDER_READ_ANY,
    PERMISSIONS.USER_READ_ANY,
    PERMISSIONS.RETURN_MANAGE_ANY,
    PERMISSIONS.PRODUCT_READ_ANY,
  ],
  [ROLES.ADMIN]: [
    PERMISSIONS.PRODUCT_READ_ANY,
    PERMISSIONS.PRODUCT_WRITE,
    PERMISSIONS.PRODUCT_PUBLISH,
    PERMISSIONS.PRODUCT_ARCHIVE,
    PERMISSIONS.PRODUCT_DELETE,
    PERMISSIONS.CATEGORY_WRITE,
    PERMISSIONS.COLLECTION_WRITE,
    PERMISSIONS.MEDIA_WRITE,
    PERMISSIONS.BRAND_WRITE,
    PERMISSIONS.INVENTORY_READ,
    PERMISSIONS.INVENTORY_WRITE,
    PERMISSIONS.ORDER_READ_ANY,
    PERMISSIONS.ORDER_WRITE_ANY,
    PERMISSIONS.RETURN_MANAGE_ANY,
    PERMISSIONS.REVIEW_MODERATE,
    PERMISSIONS.USER_READ_ANY,
    PERMISSIONS.USER_WRITE_ANY,
    PERMISSIONS.PROMOTION_WRITE,
    PERMISSIONS.REPORT_READ,
    PERMISSIONS.AUDIT_READ,
  ],
  [ROLES.SUPER_ADMIN]: Object.values(PERMISSIONS),
};

/* ------------------------------------------------------------------ *
 *  Checks
 * ------------------------------------------------------------------ */

export function can(principal: SessionPrincipal | null, permission: Permission): boolean {
  return !!principal && principal.permissions.has(permission);
}

export function requirePermission(
  principal: SessionPrincipal | null,
  permission: Permission
): SessionPrincipal {
  if (!principal) throw AppError.unauthenticated();
  if (!principal.permissions.has(permission)) {
    throw AppError.forbidden(`Missing permission: ${permission}`);
  }
  return principal;
}

export function requireAnyPermission(
  principal: SessionPrincipal | null,
  permissions: Permission[]
): SessionPrincipal {
  if (!principal) throw AppError.unauthenticated();
  if (!permissions.some((p) => principal.permissions.has(p))) {
    throw AppError.forbidden(`Missing one of: ${permissions.join(', ')}`);
  }
  return principal;
}

/**
 * Ownership check for customer-owned resources.
 *
 * Every handler that loads a resource by id from the URL must call this, which
 * is what stops `/account/orders/<someone-elses-id>` from leaking data. The
 * error is 404 rather than 403 on purpose: a 403 would confirm the id exists.
 */
export function requireOwnership(
  principal: SessionPrincipal | null,
  ownerUserId: string | null | undefined,
  resource = 'Resource'
): SessionPrincipal {
  if (!principal) throw AppError.unauthenticated();
  if (!ownerUserId || ownerUserId !== principal.userId) {
    throw AppError.notFound(resource);
  }
  return principal;
}
