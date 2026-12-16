import type { Principal } from '../../shared/application/Principal';
import type { UserRepository } from '../domain/UserRepository';
import type { TokenService } from './ports';

/**
 * Превращает токен в Principal. Роль берётся из текущей записи пользователя,
 * а не из токена, чтобы изменение роли или удаление пользователя вступало в силу сразу.
 */
export class AuthenticateToken {
  constructor(
    private readonly tokens: TokenService,
    private readonly users: UserRepository,
  ) {}

  async execute(token: string): Promise<Principal | null> {
    const claims = await this.tokens.verify(token);
    if (!claims) return null;
    const user = await this.users.findById(claims.userId);
    if (!user) return null;
    return { userId: user.id, role: user.role };
  }
}
