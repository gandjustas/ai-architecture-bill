import { Role } from '../shared/actor';

/**
 * User entity of the "users" bounded context.
 * Prices/roles are plain domain concepts; the password is stored only as a hash.
 */
export interface User {
  id: string;
  email: string;
  passwordHash: string;
  role: Role;
  /** Region of the user; scopes staff data access. */
  region: string;
  createdAt: Date;
}

/** User representation safe to expose via HTTP (no password hash). */
export type PublicUser = Omit<User, 'passwordHash'>;

export function toPublicUser(user: User): PublicUser {
  const { passwordHash: _ignored, ...publicUser } = user;
  return publicUser;
}