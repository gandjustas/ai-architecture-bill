import { UnauthorizedError, ValidationError } from '../../domain/shared/errors';
import { UserRepository } from '../../domain/users/userRepository';
import { PasswordHasher } from './ports/passwordHasher';
import { AuthTokenService } from './ports/authToken';
import { AuthResult } from './registerUser';

export interface LoginUserCommand {
  readonly email: string;
  readonly password: string;
}

export class LoginUserUseCase {
  constructor(
    private readonly users: UserRepository,
    private readonly passwordHasher: PasswordHasher,
    private readonly tokenService: AuthTokenService,
  ) {}

  async execute(command: LoginUserCommand): Promise<AuthResult> {
    if (!command.email || !command.password) {
      throw new ValidationError('Email and password are required');
    }
    const email = command.email.trim().toLowerCase();
    const user = await this.users.findByEmail(email);

    // Use the same error for unknown email / wrong password to avoid leaking which one failed.
    const ok = user ? await this.passwordHasher.verify(command.password, user.passwordHash) : false;
    if (!user || !ok) throw new UnauthorizedError('Invalid email or password');

    const token = this.tokenService.issue({ userId: user.id, email: user.email, role: user.role, region: user.region });
    return { user: { id: user.id, email: user.email, role: user.role, region: user.region }, token };
  }
}
