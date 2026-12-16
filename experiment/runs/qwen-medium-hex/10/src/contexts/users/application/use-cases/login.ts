import { UnauthorizedError } from '../../../../shared/domain/errors';
import { normalizeEmail } from '../../domain/user';
import { PasswordHasher } from '../ports/password-hasher';
import { TokenService } from '../ports/token-service';
import { UserRepository } from '../ports/user-repository';

export interface LoginInput {
  email: string;
  password: string;
}

export class Login {
  constructor(
    private readonly users: UserRepository,
    private readonly hasher: PasswordHasher,
    private readonly tokens: TokenService
  ) {}

  async execute(input: LoginInput): Promise<{ token: string }> {
    const email = normalizeEmail(input.email);
    const user = await this.users.findByEmail(email);
    if (!user || !(await this.hasher.verify(input.password, user.passwordHash))) {
      throw new UnauthorizedError('Invalid email or password');
    }
    return { token: this.tokens.issue({ userId: user.id, role: user.role, region: user.region }) };
  }
}
