import { UnauthorizedError, ValidationError } from '../../../shared/errors';
import { Region } from '../../../shared/regions';
import { UserRole } from '../domain/user';
import { PasswordHasher, TokenService, UserRepository } from '../domain/ports';

export interface LoginResult {
  token: string;
  user: { id: string; email: string; role: UserRole; region: Region };
}

/** Use case: exchange credentials for a session token. */
export class LoginUser {
  constructor(
    private readonly users: UserRepository,
    private readonly hasher: PasswordHasher,
    private readonly tokens: TokenService,
    private readonly tokenTtlSeconds: number,
  ) {}

  async execute(input: { email: unknown; password: unknown }): Promise<LoginResult> {
    if (typeof input.email !== 'string' || typeof input.password !== 'string') {
      throw new ValidationError('email and password are required');
    }
    const email = input.email.trim().toLowerCase();
    const user = await this.users.findByEmail(email);
    if (!user) {
      throw new UnauthorizedError('invalid email or password');
    }
    const passwordOk = await this.hasher.verify(input.password, user.passwordHash);
    if (!passwordOk) {
      throw new UnauthorizedError('invalid email or password');
    }
    const token = await this.tokens.issue(
      { userId: user.id, role: user.role },
      this.tokenTtlSeconds,
    );
    return {
      token,
      user: { id: user.id, email: user.email, role: user.role, region: user.region },
    };
  }
}
