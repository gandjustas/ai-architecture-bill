import { ForbiddenError } from './errors';

/** Роль пользователя. Часть общего ядра: её понимают все контексты. */
export type Role = 'customer' | 'admin';

export const ROLES: readonly Role[] = ['customer', 'admin'];

export function isRole(value: unknown): value is Role {
  return typeof value === 'string' && (ROLES as readonly string[]).includes(value);
}

/** Аутентифицированный субъект, от имени которого выполняется use case. */
export interface Actor {
  readonly userId: string;
  readonly role: Role;
}

export function isAdmin(actor: Actor): boolean {
  return actor.role === 'admin';
}

export function assertAdmin(actor: Actor): void {
  if (!isAdmin(actor)) {
    throw new ForbiddenError('Операция доступна только администратору');
  }
}
