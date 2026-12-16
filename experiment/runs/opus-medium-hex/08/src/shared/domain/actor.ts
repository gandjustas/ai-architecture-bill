import { ForbiddenError } from './errors';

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
  | 'orders.view_any' // видеть любые заказы
  | 'orders.cancel_any' // отменять любые заказы
  | 'orders.start_assembly' // отмечать начало сборки заказа
  | 'orders.mark_delivered' // отмечать доставку
  | 'payments.view_any' // видеть платежи и возвраты по любым заказам
  | 'payments.refund' // инициировать возврат денег по чужому заказу
  | 'catalog.manage' // создавать и менять товары
  | 'users.manage'; // создавать пользователей с любой ролью

export const ROLE_PERMISSIONS: Readonly<Record<Role, readonly Permission[]>> = {
  customer: [],
  manager: ['orders.view_any', 'orders.start_assembly'],
  support: ['payments.view_any'],
  admin: [
    'orders.view_any',
    'orders.cancel_any',
    'orders.start_assembly',
    'orders.mark_delivered',
    'payments.view_any',
    'payments.refund',
    'catalog.manage',
    'users.manage',
  ],
};

export function can(actor: Actor, permission: Permission): boolean {
  return ROLE_PERMISSIONS[actor.role].includes(permission);
}

export function assertCan(actor: Actor, permission: Permission): void {
  if (!can(actor, permission)) {
    throw new ForbiddenError('Недостаточно прав для операции', `FORBIDDEN_${permission.toUpperCase().replace('.', '_')}`);
  }
}
