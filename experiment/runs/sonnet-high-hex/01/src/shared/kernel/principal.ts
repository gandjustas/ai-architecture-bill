/**
 * Published language: роль и субъект аутентификации известны всем контекстам.
 * Владелец понятий - контекст users, но остальным контекстам нужен только этот минимальный контракт.
 */
export const ROLES = ['customer', 'admin'] as const;
export type Role = (typeof ROLES)[number];

export interface Principal {
  readonly userId: string;
  readonly role: Role;
}

/** Порт проверки токена. Реализует контекст users, используют HTTP-адаптеры всех контекстов. */
export interface Authenticator {
  authenticate(token: string): Promise<Principal | null>;
}

export function isAdmin(principal: Principal): boolean {
  return principal.role === 'admin';
}
