import type { Region } from './region';

/**
 * Общее ядро (shared kernel): кто выполняет действие.
 * Контексты получают Actor от входного адаптера и не зависят от контекста users.
 * Что разрешено каждой роли, решает сам контекст (см. accessPolicy в orders и payments).
 *
 * - customer — покупатель: работает только со своими корзиной, заказами и платежами;
 * - manager  — менеджер: видит все заказы;
 * - support  — поддержка: видит все платежи, но не проводит возвраты;
 * - admin    — администратор: управляет каталогом и ролями, отменяет любые заказы.
 */
export type Role = 'customer' | 'manager' | 'support' | 'admin';

export const ROLES: readonly Role[] = ['customer', 'manager', 'support', 'admin'];

export interface Actor {
  readonly userId: string;
  readonly role: Role;
  /** Регион сотрудника: персонал работает только с заказами и платежами своего региона. Нет — нет доступа к чужим. */
  readonly region?: Region | null;
}

export function isRole(value: unknown): value is Role {
  return typeof value === 'string' && (ROLES as readonly string[]).includes(value);
}

export function isAdmin(actor: Actor): boolean {
  return actor.role === 'admin';
}

export function hasRole(actor: Actor, roles: readonly Role[]): boolean {
  return roles.includes(actor.role);
}
