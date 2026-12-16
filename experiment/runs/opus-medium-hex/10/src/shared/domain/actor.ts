import { ForbiddenError } from './errors';
import { Region, sameRegion } from './region';

/** Роли пользователей. Часть общего ядра: их понимают все контексты. */
export type Role = 'customer' | 'manager' | 'support' | 'admin';

export const ROLES: readonly Role[] = ['customer', 'manager', 'support', 'admin'];

export function isRole(value: unknown): value is Role {
  return typeof value === 'string' && (ROLES as readonly string[]).includes(value);
}

/** Аутентифицированный субъект, от имени которого выполняется use case. */
export interface Actor {
  readonly userId: string;
  readonly role: Role;
  /** Регион пользователя; null — не задан (персонал без региона не видит чужих объектов). */
  readonly region: Region | null;
}

/**
 * Права, которые проверяют use cases. Роли проверяются только через права —
 * так правила доступа описаны в одном месте и не размазаны по коду.
 *
 * Права на «свои» объекты (свои заказы, корзина, свои платежи) не нужны:
 * владелец имеет к ним доступ всегда. Здесь — только доступ к ЧУЖИМ объектам
 * и административные операции.
 */
export type Permission =
  // Права на чужие заказы и платежи действуют только в регионе пользователя (см. canInRegion):
  | 'orders.view_any' // видеть чужие заказы своего региона
  | 'orders.cancel_any' // отменять чужие заказы своего региона
  | 'orders.start_assembly' // отмечать начало сборки заказа своего региона
  | 'orders.mark_delivered' // отмечать доставку заказа своего региона
  | 'orders.return_items' // оформлять возврат части позиций заказа своего региона (без отмены)
  | 'payments.view_any' // видеть платежи и возвраты по заказам своего региона
  | 'payments.refund' // инициировать возврат денег по чужому заказу своего региона
  // Глобальные права:
  | 'catalog.manage' // создавать и менять товары
  | 'users.manage'; // создавать пользователей с любой ролью

export const ROLE_PERMISSIONS: Readonly<Record<Role, readonly Permission[]>> = {
  customer: [],
  // Менеджеру payments.refund нужен для возврата денег за возвращённые позиции.
  manager: ['orders.view_any', 'orders.start_assembly', 'orders.return_items', 'payments.refund'],
  support: ['payments.view_any'],
  admin: [
    'orders.view_any',
    'orders.cancel_any',
    'orders.start_assembly',
    'orders.mark_delivered',
    'orders.return_items',
    'payments.view_any',
    'payments.refund',
    'catalog.manage',
    'users.manage',
  ],
};

export function can(actor: Actor, permission: Permission): boolean {
  return ROLE_PERMISSIONS[actor.role].includes(permission);
}

/**
 * Право на объект конкретного региона: роль имеет право И регион пользователя совпадает
 * с регионом объекта (для заказа — регионом доставки). Персонал без региона — без доступа.
 */
export function canInRegion(actor: Actor, permission: Permission, region: Region | null): boolean {
  return can(actor, permission) && sameRegion(actor.region, region);
}

export function assertCan(actor: Actor, permission: Permission): void {
  if (!can(actor, permission)) {
    throw new ForbiddenError('Недостаточно прав для операции', `FORBIDDEN_${permission.toUpperCase().replace('.', '_')}`);
  }
}
