/**
 * Общее ядро (shared kernel): кто выполняет действие.
 * Контексты получают Actor от входного адаптера и не зависят от контекста users.
 */
export type Role = 'customer' | 'admin';

export const ROLES: readonly Role[] = ['customer', 'admin'];

export interface Actor {
  readonly userId: string;
  readonly role: Role;
}

export function isAdmin(actor: Actor): boolean {
  return actor.role === 'admin';
}
