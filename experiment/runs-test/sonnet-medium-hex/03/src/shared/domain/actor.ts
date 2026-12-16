import { forbidden } from './errors';

export type Role = 'customer' | 'admin';
/** Authenticated caller, passed into use cases. */
export interface Actor {
  userId: string;
  role: Role;
}
export function requireAdmin(actor: Actor): void {
  if (actor.role !== 'admin') throw forbidden('Administrator role required');
}
