/**
 * Authenticated principal passed into use cases. Defined in the shared kernel
 * so that every context can perform authorization without importing the
 * users context.
 */

export type ActorRole = 'customer' | 'manager' | 'support' | 'admin';

const ACTOR_ROLES: readonly ActorRole[] = ['customer', 'manager', 'support', 'admin'];

export function isActorRole(value: unknown): value is ActorRole {
  return typeof value === 'string' && (ACTOR_ROLES as readonly string[]).includes(value);
}

export interface Actor {
  readonly userId: string;
  readonly role: ActorRole;
}
