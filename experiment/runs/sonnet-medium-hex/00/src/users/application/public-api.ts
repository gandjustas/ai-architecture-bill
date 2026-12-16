import { Actor } from '../../shared/domain/ports';
import { TokenService } from './ports/ports';

/** Публичный интерфейс контекста users для остальных контекстов/адаптеров. */
export interface UsersApi {
  authenticate(token: string): Actor;
}

export class UsersFacade implements UsersApi {
  constructor(private readonly tokens: TokenService) {}
  authenticate(token: string): Actor { return this.tokens.verify(token); }
}
