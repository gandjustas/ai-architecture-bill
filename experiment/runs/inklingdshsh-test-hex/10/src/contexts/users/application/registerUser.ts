import { ConflictError } from '../../../shared/errors.js';
import type { UsersRepository } from '../ports/userRepository.js';
import type { PasswordHasher } from '../ports/passwordHasher.js';
import {
  assertValidEmail,
  assertValidPassword,
  normalizeRegion,
  DEFAULT_ROLE,
  toPublicUser,
  type PublicUser,
} from '../domain/user.js';

export interface RegisterUserDeps {
  users: UsersRepository;
  passwordHasher: PasswordHasher;
}

/** Registration always creates a buyer — admin accounts are provisioned
 *  out-of-band (seed script), never through the public API. */
export class RegisterUser {
  constructor(private readonly deps: RegisterUserDeps) {}

  async execute(input: { email: unknown; password: unknown; region?: unknown }): Promise<PublicUser> {
    assertValidEmail(input.email);
    assertValidPassword(input.password);
    const region = normalizeRegion(input.region);

    const email = input.email.trim().toLowerCase();
    const existing = await this.deps.users.findByEmail(email);
    if (existing) {
      throw new ConflictError('email is already registered');
    }

    const passwordHash = await this.deps.passwordHasher.hash(input.password);
    const user = await this.deps.users.create({
      email,
      passwordHash,
      role: DEFAULT_ROLE,
      region,
    });
    return toPublicUser(user);
  }
}
