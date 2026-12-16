import { ForbiddenError } from './errors';

/**
 * Published language: роли, права и субъект аутентификации известны всем контекстам.
 * Роли назначает контекст users; каждый контекст сам проверяет права в своих use cases.
 *
 *   customer - покупатель: работает только со своими данными;
 *   manager  - менеджер: видит все заказы, отмечает начало сборки;
 *   support  - поддержка: видит платежи; возвраты не делает;
 *   admin    - администратор: видит все заказы и платежи, отменяет любые заказы, отмечает доставку, заводит сотрудников.
 */
export const ROLES = ['customer', 'manager', 'support', 'admin'] as const;
export type Role = (typeof ROLES)[number];

/** Роли сотрудников: их создаёт только администратор. */
export const STAFF_ROLES: readonly Role[] = ['manager', 'support', 'admin'];

export type Permission =
  | 'orders:view-all' // видеть заказы всех покупателей
  | 'orders:cancel-any' // отменять заказы любых покупателей
  | 'orders:deliver' // отмечать заказы доставленными
  | 'orders:start-assembly' // отмечать начало сборки заказа
  | 'payments:view-all' // видеть платежи всех покупателей
  | 'users:manage-staff'; // создавать сотрудников

const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  customer: [],
  manager: ['orders:view-all', 'orders:start-assembly'],
  support: ['payments:view-all'],
  admin: [
    'orders:view-all',
    'orders:cancel-any',
    'orders:deliver',
    'orders:start-assembly',
    'payments:view-all',
    'users:manage-staff',
  ],
};

export interface Principal {
  readonly userId: string;
  readonly role: Role;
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

export function isAdmin(principal: Principal): boolean {
  return principal.role === 'admin';
}
