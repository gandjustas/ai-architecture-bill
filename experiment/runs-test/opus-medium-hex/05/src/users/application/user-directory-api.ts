import { UserRepository } from '../domain/user-repository';

/** Published interface of the users context for looking up contact details. */
export interface UserContact {
  userId: string;
  email: string;
}

export interface UserDirectoryApi {
  getContact(userId: string): Promise<UserContact | null>;
}

export class UserDirectory implements UserDirectoryApi {
  constructor(private readonly users: UserRepository) {}

  async getContact(userId: string): Promise<UserContact | null> {
    const user = await this.users.findById(userId);
    return user ? { userId: user.id, email: user.email } : null;
  }
}
