import type { Actor } from '../../shared/domain/Actor';
import { UnauthorizedError } from '../../shared/domain/errors';
import type { UserRepository } from '../domain/UserRepository';
import type { TokenService } from './ports';

/** Проверяет токен и возвращает актуальные данные субъекта (роль берётся из хранилища). */
export class AuthenticateUser {
  constructor(
    private readonly users: UserRepository,
    private readonly tokens: TokenService,
  ) {}

  async execute(token: string): Promise<Actor> {
    const claims = this.tokens.verify(token);
    if (!claims) throw new UnauthorizedError('invalid_token', 'Token is invalid or expired');
    const user = await this.users.findById(claims.userId);
    if (!user) throw new UnauthorizedError('invalid_token', 'User no longer exists');
    return { userId: user.id, role: user.role, region: user.region };
  }
}
