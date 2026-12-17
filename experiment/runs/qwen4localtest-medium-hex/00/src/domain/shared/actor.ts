/**
 * Shared domain primitives: actor (who performs an action) and roles.
 * Pure domain code: no Express, no PostgreSQL, no external libraries.
 */

export type Role = 'buyer' | 'admin';

export interface Actor {
  id: string;
  role: Role;
}

export function isAdmin(actor: Actor): boolean {
  return actor.role === 'admin';
}