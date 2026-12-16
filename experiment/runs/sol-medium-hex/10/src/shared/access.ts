import { AppError } from './errors.js';

export type Role = 'buyer' | 'admin' | 'manager' | 'support';

export interface Actor {
  id: string;
  role: Role;
  region: string | null;
}

export function requireActorRegion(actor: Actor): string {
  if (!actor.region) {
    throw new AppError('FORBIDDEN', 'A region must be assigned to this account');
  }
  return actor.region;
}
