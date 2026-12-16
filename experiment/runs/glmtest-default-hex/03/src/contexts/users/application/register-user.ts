import { ConflictError, ForbiddenError } from '../../../shared/errors';
import { User, UserRole, validateEmail, validatePassword } from '../domain/user';
import { PasswordHasher, UserRepository } from '../domain/ports';

export interface RegisterUserInput {
  email: unknown;
  password: unknown;
  role?: unknown;
}

/**
 * Use case: self-service registration. The admin role can only be granted
 * through an explicit bootstrap call (allowAdminRole flag), never from the
 * public API.
 */
export class RegisterUser {
  constructor(
    private readonly users: UserRepository,
    private readonly hasher: PasswordHasher,
  ) {}

  async execute(
    input: RegisterUserInput,
    options: { allowAdminRole?: boolean } = {},
  ): Promise<User> {
    const email = validateEmail(input.email);
    const password = validatePassword(input.password);
    const role: UserRole = input.role === 'admin' ? 'admin' : 'customer';
    if (role === 'admin' && options.allowAdminRole !== true) {
      throw new ForbiddenError('self-registration as admin is not allowed');
    }
    const existing = await this.users.findByEmail(email);
    if (existing) {
      throw new ConflictError('email is already registered');
    }
    const passwordHash = await this.hasher.hash(password);
    return this.users.create({ email, passwordHash, role });
  }
}
