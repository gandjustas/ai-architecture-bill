import { normalizeEmail } from '../domain/User';
import { InvalidCredentialsError } from '../domain/errors';
import type { UserRepository } from '../domain/UserRepository';
import { toUserDto, type UserDto } from './dto';
import type { PasswordHasher, TokenService } from './ports';

export class LoginUser {
  constructor(
    private readonly users: UserRepository,
    private readonly hasher: PasswordHasher,
    private readonly tokens: TokenService,
  ) {}

  async execute(cmd: { email: string; password: string }): Promise<{ token: string; user: UserDto }> {
    let email: string;
    try {
      email = normalizeEmail(cmd.email);
    } catch {
      throw new InvalidCredentialsError();
    }
    const user = await this.users.findByEmail(email);
    if (!user || !(await this.hasher.verify(cmd.password, user.passwordHash))) {
      throw new InvalidCredentialsError();
    }
    return { token: this.tokens.issue({ userId: user.id, role: user.role }), user: toUserDto(user) };
  }
}
