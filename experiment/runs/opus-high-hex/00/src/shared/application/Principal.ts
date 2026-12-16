import { ForbiddenError } from '../domain/errors';

export type Role = 'customer' | 'admin';

/** Аутентифицированный пользователь, от имени которого выполняется use case. */
export interface Principal {
  readonly userId: string;
  readonly role: Role;
}

export function isAdmin(principal: Principal): boolean {
  return principal.role === 'admin';
}

export function assertAdmin(principal: Principal): void {
  if (!isAdmin(principal)) {
    throw new ForbiddenError('Administrator role is required');
  }
}
