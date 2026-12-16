import { ConflictError, ForbiddenError, ValidationError } from '../../../shared/errors';
import {
  User,
  UserRole,
  parseUserRole,
  validateEmail,
  validatePassword,
} from '../domain/user';
import { PasswordHasher, UserRepository } from '../domain/ports';

export interface RegisterUserInput {
  email: unknown;
  password: unknown;
  role?: unknown;
}

/**
 * Use case: self-service registration. Only the customer role is available
 * publicly; staff roles (manager, support, admin) can only be provisioned
 * through an explicit bootstrap call (allowPrivileged flag).
 */
export class RegisterUser {
  constructor(
    private readonly users: UserRepository,
    private readonly hasher: PasswordHasher,
  ) {}

  async execute(
    input: RegisterUserInput,
    options: { allowPrivileged?: boolean } = {},
  ): Promise<User> {
    const email = validateEmail(input.email);
    const password = validatePassword(input.password);
    let role: UserRole = 'customer';
    if (input.role !== undefined && input.role !== null) {
      const parsed = parseUserRole(input.role);
      if (!parsed) {
        throw new ValidationError('role is invalid');
      }
      role = parsed;
    }
    if (role !== 'customer' && options.allowPrivileged !== true) {
      throw new ForbiddenError(`the "${role}" role cannot be self-registered`);
    }
    const existing = await this.users.findByEmail(email);
    if (existing) {
      throw new ConflictError('email is already registered');
    }
    const passwordHash = await this.hasher.hash(password);
    return this.users.create({ email, passwordHash, role });
  }
}
