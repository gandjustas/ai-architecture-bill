import { ForbiddenError } from '../domain/errors';
import type { Region } from '../domain/Region';
import type { Role } from '../domain/Role';

export type { Role } from '../domain/Role';

/** Аутентифицированный пользователь, от имени которого выполняется use case. */
export interface Principal {
  readonly userId: string;
  readonly role: Role;
  /** Регион пользователя; сотрудник без региона не работает ни с чьими заказами и платежами, кроме своих. */
  readonly region: Region | null;
}

/**
 * Права, которые use cases проверяют вместо конкретных ролей. Права «на своё»
 * (своя корзина, свои заказы, свои платежи) есть у любого пользователя и проверяются
 * владением; здесь перечислены только права на чужие данные и служебные действия.
 *
 * Права на чужие заказы и платежи **региональные**: они действуют только для заказов,
 * регион доставки которых совпадает с регионом сотрудника (см. canActInRegion).
 */
export type Permission =
  /** Видеть заказы своего региона (а не только свои). */
  | 'orders.view_any'
  /** Отменять заказы своего региона; отмена оплаченного заказа запускает возврат денег. */
  | 'orders.cancel_any'
  /** Начинать сборку заказов своего региона (после этого заказ нельзя отменить). */
  | 'orders.assemble'
  /** Отмечать доставленными заказы своего региона. */
  | 'orders.deliver'
  /** Возвращать часть позиций оплаченных заказов своего региона с возвратом денег (без отмены заказа). */
  | 'orders.return_items'
  /** Видеть платежи по заказам своего региона (а не только свои). */
  | 'payments.view_any'
  /** Создавать и изменять товары каталога. */
  | 'catalog.manage'
  /** Просматривать пользователей, назначать им роли и регионы. */
  | 'users.manage';

/**
 * Матрица «роль -> права» — единственное место, где роли связаны с полномочиями.
 * Деньги возвращаются при отмене оплаченного заказа (владельцем или обладателем orders.cancel_any)
 * и при возврате части позиций (orders.return_items) — менеджер и администратор, в своём регионе.
 * У поддержки нет ни того, ни другого, поэтому сделать возврат она не может.
 */
const ROLE_PERMISSIONS: Readonly<Record<Role, ReadonlySet<Permission>>> = {
  customer: new Set(),
  manager: new Set(['orders.view_any', 'orders.cancel_any', 'orders.return_items']),
  support: new Set(['payments.view_any']),
  admin: new Set([
    'orders.view_any',
    'orders.cancel_any',
    'orders.assemble',
    'orders.deliver',
    'orders.return_items',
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

/**
 * Региональное право: у сотрудника есть право и его регион совпадает с регионом заказа.
 * Без региона (у сотрудника или у заказа) — нет доступа: правило закрыто по умолчанию.
 */
export function canActInRegion(principal: Principal, permission: Permission, region: Region | null): boolean {
  return hasPermission(principal, permission) && principal.region !== null && region !== null && principal.region === region;
}

/**
 * Регион, которым ограничен список чужих заказов или платежей для сотрудника с этим правом:
 * undefined — права нет (видны только свои), null — право есть, но регион не назначен (не видно ничего).
 */
export function regionScopeOf(principal: Principal, permission: Permission): Region | null | undefined {
  if (!hasPermission(principal, permission)) return undefined;
  return principal.region;
}
