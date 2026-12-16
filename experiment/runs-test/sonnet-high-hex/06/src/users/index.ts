/**
 * Public API of the users bounded context. Other contexts may import only from
 * this file (and only through their own adapters).
 */

export interface UserContact {
  readonly userId: string;
  readonly email: string;
}

export interface UsersApi {
  findContact(userId: string): Promise<UserContact | null>;
}
