import { Actor } from '../../shared/domain/actor';
import { UnauthorizedError } from '../../shared/domain/errors';
import { AuthApi } from '../contracts';
import { TokenService, UserRepository } from './ports';

/** Реализация публичного контракта AuthApi. */
export class AuthService implements AuthApi {
  constructor(
    private readonly tokens: TokenService,
    private readonly users: UserRepository,
  ) {}

  async authenticate(token: string): Promise<Actor> {
    const claimed = this.tokens.verify(token);
    if (!claimed) {
      throw new UnauthorizedError('Недействительный или просроченный токен', 'INVALID_TOKEN');
    }
    // Роль и регион берём из хранилища, а не из токена: они могли измениться.
    const user = await this.users.findById(claimed.userId);
    if (!user) {
      throw new UnauthorizedError('Пользователь не найден', 'INVALID_TOKEN');
    }
    return user.toActor();
  }
}
