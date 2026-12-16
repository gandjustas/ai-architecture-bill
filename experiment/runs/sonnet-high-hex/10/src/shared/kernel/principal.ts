import { ForbiddenError } from './errors';
import { Region } from './region';

/**
 * Published language: роли, права и субъект аутентификации известны всем контекстам.
 * Роли назначает контекст users; каждый контекст сам проверяет права в своих use cases.
 *
 *   customer - покупатель: работает только со своими данными;
 *   manager  - менеджер: видит заказы своего региона, отмечает начало сборки, возвращает деньги за часть позиций;
 *   support  - поддержка: видит платежи по заказам своего региона; возвраты не делает;
 *   admin    - администратор: видит заказы и платежи своего региона, отменяет заказы своего региона,
 *              возвращает деньги за часть позиций, отмечает доставку, заводит сотрудников.
 *
 * У пользователя есть регион (обязателен у сотрудников). Права «на чужих» (orders:view-all, orders:cancel-any,
 * payments:view-all и др.) действуют только в пределах региона сотрудника: см. canInRegion / assertCanInRegion.
 * Сотрудник без региона не получает доступа ни к чьим заказам и платежам.
 */
export const ROLES = ['customer', 'manager', 'support', 'admin'] as const;
export type Role = (typeof ROLES)[number];

/** Роли сотрудников: их создаёт только администратор. */
export const STAFF_ROLES: readonly Role[] = ['manager', 'support', 'admin'];

/** Права, действующие на чужие данные, ограничены регионом сотрудника (canInRegion). */
export type Permission =
  | 'orders:view-all' // видеть заказы других покупателей (своего региона)
  | 'orders:cancel-any' // отменять заказы других покупателей (своего региона)
  | 'orders:deliver' // отмечать заказы доставленными (своего региона)
  | 'orders:refund-items' // возвращать деньги за часть позиций заказа без отмены (заказы своего региона)
  | 'orders:start-assembly' // отмечать начало сборки заказа (своего региона)
  | 'payments:view-all' // видеть платежи других покупателей (по заказам своего региона)
  | 'users:manage-staff'; // создавать сотрудников

const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  customer: [],
  manager: ['orders:view-all', 'orders:start-assembly', 'orders:refund-items'],
  support: ['payments:view-all'],
  admin: [
    'orders:view-all',
    'orders:cancel-any',
    'orders:deliver',
    'orders:refund-items',
    'orders:start-assembly',
    'payments:view-all',
    'users:manage-staff',
  ],
};

export interface Principal {
  readonly userId: string;
  readonly role: Role;
  /** Регион пользователя (нормализованный, см. region.ts); у покупателя может быть null, у сотрудника задан всегда. */
  readonly region: Region | null;
}

/** Порт проверки токена. Реализует контекст users, используют HTTP-адаптеры всех контекстов. */
export interface Authenticator {
  authenticate(token: string): Promise<Principal | null>;
}

export function can(principal: Principal, permission: Permission): boolean {
  return ROLE_PERMISSIONS[principal.role].includes(permission);
}

export function assertCan(principal: Principal, permission: Permission, message = 'Access denied'): void {
  if (!can(principal, permission)) throw new ForbiddenError(message);
}

/**
 * Право действует на объект региона `region`: роль даёт право И регион сотрудника совпадает с регионом объекта.
 * Пользователь без региона не имеет доступа ни к одному региону.
 */
export function canInRegion(principal: Principal, permission: Permission, region: Region): boolean {
  return can(principal, permission) && principal.region !== null && principal.region === region;
}

export function isAdmin(principal: Principal): boolean {
  return principal.role === 'admin';
}
