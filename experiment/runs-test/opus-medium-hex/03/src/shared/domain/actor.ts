/** Authenticated caller identity shared by all bounded contexts (shared kernel). */
export type Role = 'customer' | 'admin';

export interface Actor {
  userId: string;
  role: Role;
}

export const isAdmin = (actor: Actor): boolean => actor.role === 'admin';
