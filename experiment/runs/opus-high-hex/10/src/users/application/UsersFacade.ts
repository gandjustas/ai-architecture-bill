import type { UserContact, UsersApi } from '../api/UsersApi';
import type { UserRepository } from '../domain/UserRepository';

/** Реализация опубликованного интерфейса контекста users. */
export class UsersFacade implements UsersApi {
  constructor(private readonly users: UserRepository) {}

  async findContact(userId: string): Promise<UserContact | null> {
    const user = await this.users.findById(userId);
    return user ? { userId: user.id, email: user.email.value } : null;
  }
}
