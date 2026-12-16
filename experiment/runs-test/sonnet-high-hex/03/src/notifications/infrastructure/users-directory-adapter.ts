import { UsersApi } from '../../users';
import { RecipientDirectory } from '../application/ports';

/** Anti-corruption adapter: resolves recipients through the users context's public API. */
export class UsersDirectoryAdapter implements RecipientDirectory {
  constructor(private readonly users: UsersApi) {}

  async findEmail(userId: string): Promise<string | null> {
    return (await this.users.findContact(userId))?.email ?? null;
  }
}
