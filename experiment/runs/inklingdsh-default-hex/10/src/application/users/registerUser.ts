import { randomUUID } from 'crypto';
import { ConflictError, ValidationError } from '../../domain/shared/errors';
import { createUser, User } from '../../domain/users/user';
import { UserRepository } from '../../domain/users/userRepository';
import { PasswordHasher } from './ports/passwordHasher';
import { AuthTokenService } from './ports/authToken';

export interface RegisterUserCommand {
  readonly email: string;
  readonly password: string;
  /** Optional region the customer belongs to. */
  readonly region?: string;
}

export interface AuthResult {
  readonly user: { id: string; email: string; role: string; region: string | null };
  readonly token: string;
}

export class RegisterUserUseCase {
  constructor(
    private readonly users: UserRepository,
    private readonly passwordHasher: PasswordHasher,
    private readonly tokenService: AuthTokenService,
  ) {}

  async execute(command: RegisterUserCommand): Promise<AuthResult> {
    if (!command.email || command.email.trim().length === 0) {
      throw new ValidationError('Email is required');
    }
    if (!command.password || command.password.length < 8) {
      throw new ValidationError('Password must be at least 8 characters');
    }
    const email = command.email.trim().toLowerCase();
    const existing = await this.users.findByEmail(email);
    if (existing) throw new ConflictError('Email is already registered');

    const passwordHash = await this.passwordHasher.hash(command.password);
    const user = createUser({ id: randomUUID(), email, passwordHash, role: 'customer', region: command.region ?? null });
    const saved = await this.users.save(user);
    const token = this.tokenService.issue({ userId: saved.id, email: saved.email, role: saved.role, region: saved.region });
    return { user: this.toDto(saved), token };
  }

  private toDto(user: User) {
    return { id: user.id, email: user.email, role: user.role, region: user.region };
  }
}
