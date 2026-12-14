-- Retires the obsolete `seller` and `seller_staff` roles and the
-- marketplace-only permissions, left behind when the seller domain was
-- removed in migration 0004.
--
-- These are reference rows, not business records: no customer or
-- administrator data is touched. The guard below makes that guarantee
-- enforceable rather than merely intended — if any user still holds one of
-- these roles on the database this runs against, the migration aborts instead
-- of silently stripping that user's access.
--
-- Pre-checks performed before authoring (development database):
--   users holding seller/seller_staff ......... 0
--   code references to the roles .............. none (auth redirects removed)
--   grants referencing seller permissions ..... revoked by `npm run rbac:sync`
--
-- ROLLBACK
-- There is no automatic down-migration. To restore, run:
--
--   INSERT INTO roles (key, name, is_system) VALUES
--     ('seller', 'Seller', true), ('seller_staff', 'Seller Staff', true);
--   INSERT INTO permissions (key, description) VALUES
--     ('sellers:seller.read_own',        'sellers:seller.read_own'),
--     ('sellers:seller.write_own',       'sellers:seller.write_own'),
--     ('sellers:seller.approve',         'sellers:seller.approve'),
--     ('orders:order.read_seller',       'orders:order.read_seller'),
--     ('orders:order.fulfil_seller',     'orders:order.fulfil_seller'),
--     ('returns:return.manage_seller',   'returns:return.manage_seller');
--
-- Role-to-permission grants are NOT restored by that snippet: they are
-- derived from code, so the correct way to rebuild them is to restore the
-- matching `ROLE_PERMISSIONS` entries and run `npm run rbac:sync -- --apply`.

DO $$
DECLARE
  holders integer;
BEGIN
  SELECT count(*) INTO holders
  FROM user_roles ur
  JOIN roles r ON r.id = ur.role_id
  WHERE r.key IN ('seller', 'seller_staff');

  IF holders > 0 THEN
    RAISE EXCEPTION
      'Refusing to retire seller roles: % user(s) still hold them. Reassign those users first.',
      holders;
  END IF;
END $$;--> statement-breakpoint

-- Grants first: role_permissions references both sides.
DELETE FROM role_permissions
WHERE role_id IN (SELECT id FROM roles WHERE key IN ('seller', 'seller_staff'));--> statement-breakpoint

DELETE FROM role_permissions
WHERE permission_id IN (
  SELECT id FROM permissions
  WHERE key IN (
    'sellers:seller.read_own',
    'sellers:seller.write_own',
    'sellers:seller.approve',
    'orders:order.read_seller',
    'orders:order.fulfil_seller',
    'returns:return.manage_seller'
  )
);--> statement-breakpoint

DELETE FROM roles WHERE key IN ('seller', 'seller_staff');--> statement-breakpoint

-- Permissions are listed explicitly rather than matched with LIKE 'sellers:%',
-- so a future permission that merely contains the word cannot be caught by
-- this migration.
DELETE FROM permissions
WHERE key IN (
  'sellers:seller.read_own',
  'sellers:seller.write_own',
  'sellers:seller.approve',
  'orders:order.read_seller',
  'orders:order.fulfil_seller',
  'returns:return.manage_seller'
);
