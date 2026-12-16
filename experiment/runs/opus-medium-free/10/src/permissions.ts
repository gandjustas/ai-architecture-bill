/**
 * Ролевая модель. Обработчики проверяют разрешения, а не названия ролей, поэтому
 * права роли меняются только здесь.
 *
 * Разрешения с суффиксом :region действуют только в регионе сотрудника: заказ доступен,
 * если его регион доставки совпадает с регионом пользователя (users.region). Сотрудник
 * без региона не видит ни одного чужого заказа.
 *
 * | Разрешение            | customer | manager | support | admin |
 * |-----------------------|----------|---------|---------|-------|
 * | orders:read:region    |          |   ✓     |         |  ✓    |
 * | orders:cancel:region  |          |   ✓     |         |  ✓    |
 * | orders:return:region  |          |   ✓     |         |  ✓    |  (возврат денег за часть позиций)
 * | orders:assemble       |          |   ✓     |         |  ✓    |  (в своём регионе)
 * | orders:deliver        |          |         |         |  ✓    |  (в своём регионе)
 * | payments:read:region  |          |         |   ✓     |  ✓    |
 * | refunds:create        |   ✓*     |   ✓     |         |  ✓    |
 * | products:manage       |          |         |         |  ✓    |
 * | users:manage          |          |         |         |  ✓    |
 * | shop:buy              |   ✓      |         |         |       |
 *
 * * Покупатель видит только свои заказы (как владелец, независимо от региона) и может отменить
 *   свой заказ с возвратом. Поддержка видит платежи своего региона, но не может делать возврат:
 *   у неё нет refunds:create и orders:cancel:region.
 */

export const ROLES = ['customer', 'manager', 'support', 'admin'] as const;
export type Role = (typeof ROLES)[number];

export type Permission =
  | 'orders:read:region'
  | 'orders:cancel:region'
  | 'orders:return:region'
  | 'orders:assemble'
  | 'orders:deliver'
  | 'payments:read:region'
  | 'refunds:create'
  | 'products:manage'
  | 'users:manage'
  | 'shop:buy';

const ROLE_PERMISSIONS: Record<Role, ReadonlySet<Permission>> = {
  customer: new Set<Permission>(['shop:buy', 'refunds:create']),
  manager: new Set<Permission>([
    'orders:read:region',
    'orders:cancel:region',
    'orders:return:region',
    'orders:assemble',
    'refunds:create',
  ]),
  support: new Set<Permission>(['payments:read:region']),
  admin: new Set<Permission>([
    'orders:read:region',
    'orders:cancel:region',
    'orders:return:region',
    'orders:assemble',
    'orders:deliver',
    'payments:read:region',
    'refunds:create',
    'products:manage',
    'users:manage',
  ]),
};

export function hasPermission(role: Role, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role]?.has(permission) ?? false;
}
