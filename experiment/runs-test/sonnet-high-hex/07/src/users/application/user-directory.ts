import { UserContact, UsersApi } from '../index';
import { UserRepository } from './ports';

/** Implementation of the users context's public API. */
export class UserDirectory implements UsersApi {
  constructor(private readonly deps: { users: UserRepository }) {}

  async findContact(userId: string): Promise<UserContact | null> {
    const user = await this.deps.users.findById(userId);
    return user ? { userId: user.id, email: user.email } : null;
  }
}
