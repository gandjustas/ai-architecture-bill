/**
 * Ролевая модель. Обработчики проверяют разрешения, а не названия ролей, поэтому
 * права роли меняются только здесь.
 *
 * | Разрешение          | customer | manager | support | admin |
 * |---------------------|----------|---------|---------|-------|
 * | orders:read:all     |          |   ✓     |         |  ✓    |
 * | orders:cancel:any   |          |         |         |  ✓    |
 * | orders:assemble     |          |   ✓     |         |  ✓    |
 * | orders:deliver      |          |         |         |  ✓    |
 * | payments:read       |          |         |   ✓     |  ✓    |
 * | refunds:create      |   ✓*     |         |         |  ✓    |
 * | products:manage     |          |         |         |  ✓    |
 * | users:manage        |          |         |         |  ✓    |
 * | shop:buy            |   ✓      |         |         |       |
 *
 * * Покупатель может отменить свой оплаченный заказ с возвратом. Его собственные заказы,
 *   включая их платежи, доступны ему как владельцу, без orders:read:all.
 * Поддержка видит платежи и возвраты (payments:read), но не может делать возврат:
 * у неё нет refunds:create и orders:cancel:any.
 */

export const ROLES = ['customer', 'manager', 'support', 'admin'] as const;
export type Role = (typeof ROLES)[number];

export type Permission =
  | 'orders:read:all'
  | 'orders:cancel:any'
  | 'orders:assemble'
  | 'orders:deliver'
  | 'payments:read'
  | 'refunds:create'
  | 'products:manage'
  | 'users:manage'
  | 'shop:buy';

const ROLE_PERMISSIONS: Record<Role, ReadonlySet<Permission>> = {
  customer: new Set<Permission>(['shop:buy', 'refunds:create']),
  manager: new Set<Permission>(['orders:read:all', 'orders:assemble']),
  support: new Set<Permission>(['payments:read']),
  admin: new Set<Permission>([
    'orders:read:all',
    'orders:cancel:any',
    'orders:assemble',
    'orders:deliver',
    'payments:read',
    'refunds:create',
    'products:manage',
    'users:manage',
  ]),
};

export function hasPermission(role: Role, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role]?.has(permission) ?? false;
}
