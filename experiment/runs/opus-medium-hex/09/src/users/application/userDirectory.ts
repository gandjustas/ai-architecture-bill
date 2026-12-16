import { UserContact, UserDirectoryApi } from '../contracts';
import { UserRepository } from './ports';

/** Реализация публичного контракта UserDirectoryApi. */
export class UserDirectoryService implements UserDirectoryApi {
  constructor(private readonly users: UserRepository) {}

  async findContact(userId: string): Promise<UserContact | null> {
    const user = await this.users.findById(userId);
    return user ? { userId: user.id, email: user.email } : null;
  }
}
