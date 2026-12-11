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
  PRODUCT_WRITE_OWN: 'catalog:product.write_own',
  PRODUCT_WRITE_ANY: 'catalog:product.write_any',
  PRODUCT_PUBLISH: 'catalog:product.publish',
  CATEGORY_WRITE: 'catalog:category.write',
  BRAND_WRITE: 'catalog:brand.write',

  // Inventory
  INVENTORY_READ_OWN: 'inventory:stock.read_own',
  INVENTORY_WRITE_OWN: 'inventory:stock.write_own',
  INVENTORY_WRITE_ANY: 'inventory:stock.write_any',

  // Orders
  ORDER_READ_OWN: 'orders:order.read_own',
  ORDER_READ_SELLER: 'orders:order.read_seller',
  ORDER_READ_ANY: 'orders:order.read_any',
  ORDER_FULFIL_SELLER: 'orders:order.fulfil_seller',
  ORDER_WRITE_ANY: 'orders:order.write_any',

  // Returns
  RETURN_REQUEST_OWN: 'returns:return.request_own',
  RETURN_MANAGE_SELLER: 'returns:return.manage_seller',
  RETURN_MANAGE_ANY: 'returns:return.manage_any',

  // Reviews
  REVIEW_WRITE_OWN: 'reviews:review.write_own',
  REVIEW_MODERATE: 'reviews:review.moderate',

  // Sellers
  SELLER_READ_OWN: 'sellers:seller.read_own',
  SELLER_WRITE_OWN: 'sellers:seller.write_own',
  SELLER_APPROVE: 'sellers:seller.approve',

  // Platform administration
  USER_READ_ANY: 'admin:user.read_any',
  USER_WRITE_ANY: 'admin:user.write_any',
  PROMOTION_WRITE: 'admin:promotion.write',
  REPORT_READ: 'admin:report.read',
  AUDIT_READ: 'admin:audit.read',
  SETTINGS_WRITE: 'admin:settings.write',
} as const;

export type Permission = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];

export const ROLES = {
  CUSTOMER: 'customer',
  SELLER: 'seller',
  SELLER_STAFF: 'seller_staff',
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
  [ROLES.SELLER]: [
    PERMISSIONS.SELLER_READ_OWN,
    PERMISSIONS.SELLER_WRITE_OWN,
    PERMISSIONS.PRODUCT_WRITE_OWN,
    PERMISSIONS.INVENTORY_READ_OWN,
    PERMISSIONS.INVENTORY_WRITE_OWN,
    PERMISSIONS.ORDER_READ_SELLER,
    PERMISSIONS.ORDER_FULFIL_SELLER,
    PERMISSIONS.RETURN_MANAGE_SELLER,
  ],
  [ROLES.SELLER_STAFF]: [
    PERMISSIONS.SELLER_READ_OWN,
    PERMISSIONS.PRODUCT_WRITE_OWN,
    PERMISSIONS.INVENTORY_READ_OWN,
    PERMISSIONS.ORDER_READ_SELLER,
    PERMISSIONS.ORDER_FULFIL_SELLER,
  ],
  [ROLES.SUPPORT]: [
    PERMISSIONS.ORDER_READ_ANY,
    PERMISSIONS.USER_READ_ANY,
    PERMISSIONS.RETURN_MANAGE_ANY,
    PERMISSIONS.PRODUCT_READ_ANY,
  ],
  [ROLES.ADMIN]: [
    PERMISSIONS.PRODUCT_READ_ANY,
    PERMISSIONS.PRODUCT_WRITE_ANY,
    PERMISSIONS.PRODUCT_PUBLISH,
    PERMISSIONS.CATEGORY_WRITE,
    PERMISSIONS.BRAND_WRITE,
    PERMISSIONS.INVENTORY_WRITE_ANY,
    PERMISSIONS.ORDER_READ_ANY,
    PERMISSIONS.ORDER_WRITE_ANY,
    PERMISSIONS.RETURN_MANAGE_ANY,
    PERMISSIONS.REVIEW_MODERATE,
    PERMISSIONS.SELLER_APPROVE,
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
 * Tenant isolation. A seller-scoped request must prove the principal holds a
 * grant for that exact seller; platform-wide permissions bypass it explicitly
 * rather than by accident.
 */
export function requireSellerAccess(
  principal: SessionPrincipal | null,
  sellerId: string,
  override: Permission = PERMISSIONS.ORDER_READ_ANY
): SessionPrincipal {
  if (!principal) throw AppError.unauthenticated();
  if (principal.permissions.has(override)) return principal;
  if (!principal.sellerIds.includes(sellerId)) {
    throw AppError.forbidden('This resource belongs to another seller account.');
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
