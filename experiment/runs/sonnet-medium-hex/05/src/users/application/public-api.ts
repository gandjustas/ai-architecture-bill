import { Actor } from '../../shared/domain/ports';
import { TokenService, UserRepository } from './ports/ports';

/** Публичный интерфейс контекста users для остальных контекстов/адаптеров. */
export interface UsersApi {
  authenticate(token: string): Actor;
  getEmail(userId: string): Promise<string | null>;
}

export class UsersFacade implements UsersApi {
  constructor(private readonly tokens: TokenService, private readonly users: UserRepository) {}
  async getEmail(userId: string) { return (await this.users.findById(userId))?.email ?? null; }
  authenticate(token: string): Actor { return this.tokens.verify(token); }
}
