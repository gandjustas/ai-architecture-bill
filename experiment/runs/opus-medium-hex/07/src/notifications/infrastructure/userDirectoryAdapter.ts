import { UserDirectoryApi } from '../../users/contracts';
import { RecipientDirectory } from '../application/ports';

/** Исходящий адаптер к публичному контракту контекста users. */
export class UserDirectoryAdapter implements RecipientDirectory {
  constructor(private readonly users: UserDirectoryApi) {}

  async emailOf(customerId: string): Promise<string | null> {
    return (await this.users.findContact(customerId))?.email ?? null;
  }
}
