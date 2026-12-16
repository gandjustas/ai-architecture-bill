import type { UsersApi } from '../../users/api/UsersApi';
import type { RecipientDirectory } from '../application/ports';

/** Адаптер: порт notifications -> опубликованный API контекста users. */
export class UsersRecipientDirectory implements RecipientDirectory {
  constructor(private readonly users: UsersApi) {}

  async findEmail(customerId: string): Promise<string | null> {
    return (await this.users.findContact(customerId))?.email ?? null;
  }
}
