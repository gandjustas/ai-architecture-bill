import { UnauthorizedError } from '../../../shared/domain/errors';
import { PasswordHasher, TokenService, UserRepository } from '../ports/ports';

export class LoginUser {
  constructor(
    private readonly users: UserRepository,
    private readonly hasher: PasswordHasher,
    private readonly tokens: TokenService,
  ) {}

  async execute(cmd: { email: string; password: string }): Promise<{ token: string }> {
    const user = await this.users.findByEmail(cmd.email.trim().toLowerCase());
    const ok = user !== null && (await this.hasher.verify(cmd.password, user.passwordHash));
    if (!user || !ok) throw new UnauthorizedError('Неверный email или пароль');
    return { token: this.tokens.issue({ userId: user.id, role: user.role, region: user.region }) };
  }
}
