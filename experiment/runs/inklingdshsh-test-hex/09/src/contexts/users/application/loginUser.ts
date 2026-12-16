import { UnauthorizedError } from '../../../shared/errors.js';
import type { UsersRepository } from '../ports/userRepository.js';
import type { PasswordHasher } from '../ports/passwordHasher.js';
import type { TokenService } from '../ports/tokenService.js';
import {
  assertValidEmail,
  toPublicUser,
  type PublicUser,
} from '../domain/user.js';

export interface LoginUserDeps {
  users: UsersRepository;
  passwordHasher: PasswordHasher;
  tokens: TokenService;
}

export class LoginUser {
  constructor(private readonly deps: LoginUserDeps) {}

  async execute(input: { email: unknown; password: unknown }): Promise<{ token: string; user: PublicUser }> {
    assertValidEmail(input.email);
    if (typeof input.password !== 'string' || input.password.length === 0) {
      throw new UnauthorizedError('invalid email or password');
    }

    const user = await this.deps.users.findByEmail(input.email.trim().toLowerCase());
    // Uniform failure mode: never reveal whether the email exists.
    if (!user) {
      throw new UnauthorizedError('invalid email or password');
    }
    const ok = await this.deps.passwordHasher.verify(input.password, user.passwordHash);
    if (!ok) {
      throw new UnauthorizedError('invalid email or password');
    }

    const token = this.deps.tokens.issue({
      userId: user.id,
      email: user.email,
      role: user.role,
      region: user.region,
    });
    return { token, user: toPublicUser(user) };
  }
}
