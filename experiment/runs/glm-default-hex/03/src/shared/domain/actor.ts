/**
 * Authenticated principal passed into use cases. Defined in the shared kernel
 * so that every context can perform authorization without importing the
 * users context.
 */

export type ActorRole = 'customer' | 'admin';

export interface Actor {
  readonly userId: string;
  readonly role: ActorRole;
}
