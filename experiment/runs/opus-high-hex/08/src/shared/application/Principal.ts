import { ForbiddenError } from '../domain/errors';
import type { Role } from '../domain/Role';

export type { Role } from '../domain/Role';

/** Аутентифицированный пользователь, от имени которого выполняется use case. */
export interface Principal {
  readonly userId: string;
  readonly role: Role;
}

/**
 * Права, которые use cases проверяют вместо конкретных ролей. Права «на своё»
 * (своя корзина, свои заказы, свои платежи) есть у любого пользователя и проверяются
 * владением; здесь перечислены только права на чужие данные и служебные действия.
 */
export type Permission =
  /** Видеть любые заказы (а не только свои). */
  | 'orders.view_any'
  /** Отменять любые заказы; отмена оплаченного заказа запускает возврат денег. */
  | 'orders.cancel_any'
  /** Начинать сборку заказов (после этого заказ нельзя отменить). */
  | 'orders.assemble'
  /** Отмечать заказы доставленными. */
  | 'orders.deliver'
  /** Видеть любые платежи (а не только свои). */
  | 'payments.view_any'
  /** Создавать и изменять товары каталога. */
  | 'catalog.manage'
  /** Просматривать пользователей и назначать им роли. */
  | 'users.manage';

/**
 * Матрица «роль -> права» — единственное место, где роли связаны с полномочиями.
 * Возврат денег отдельным правом не выдаётся: он происходит только при отмене оплаченного
 * заказа его владельцем или обладателем orders.cancel_any. У поддержки нет ни того, ни другого,
 * поэтому сделать возврат она не может.
 */
const ROLE_PERMISSIONS: Readonly<Record<Role, ReadonlySet<Permission>>> = {
  customer: new Set(),
  manager: new Set(['orders.view_any']),
  support: new Set(['payments.view_any']),
  admin: new Set([
    'orders.view_any',
    'orders.cancel_any',
    'orders.assemble',
    'orders.deliver',
    'payments.view_any',
    'catalog.manage',
    'users.manage',
  ]),
};

export function hasPermission(principal: Principal, permission: Permission): boolean {
  return ROLE_PERMISSIONS[principal.role]?.has(permission) ?? false;
}

export function assertPermission(principal: Principal, permission: Permission): void {
  if (!hasPermission(principal, permission)) {
    throw new ForbiddenError(`Permission "${permission}" is required`);
  }
}
