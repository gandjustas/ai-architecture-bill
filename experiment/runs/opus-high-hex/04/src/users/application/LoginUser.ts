import { ValidationError } from '../../shared/domain/errors';
import { Email } from '../domain/Email';
import { InvalidCredentialsError } from '../domain/errors';
import type { UserRepository } from '../domain/UserRepository';
import { toUserDto, type UserDto } from './dto';
import type { PasswordHasher, TokenService } from './ports';

export interface LoginResult {
  readonly accessToken: string;
  readonly tokenType: 'Bearer';
  readonly expiresAt: string;
  readonly user: UserDto;
}

export class LoginUser {
  constructor(
    private readonly users: UserRepository,
    private readonly hasher: PasswordHasher,
    private readonly tokens: TokenService,
  ) {}

  async execute(input: { email: string; password: string }): Promise<LoginResult> {
    let email: Email;
    try {
      email = Email.create(input.email);
    } catch (error) {
      if (error instanceof ValidationError) throw new InvalidCredentialsError();
      throw error;
    }
    const user = await this.users.findByEmail(email);
    if (!user || !(await this.hasher.verify(input.password, user.passwordHash))) {
      throw new InvalidCredentialsError();
    }
    const issued = await this.tokens.issue({ userId: user.id, role: user.role });
    return {
      accessToken: issued.token,
      tokenType: 'Bearer',
      expiresAt: issued.expiresAt.toISOString(),
      user: toUserDto(user),
    };
  }
}
