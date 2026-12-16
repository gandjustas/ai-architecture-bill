import { randomUUID } from 'node:crypto';
import { ConflictError } from '../../../../shared/domain/errors';
import { assertValidPassword, normalizeEmail, normalizeRegion, User } from '../../domain/user';
import { PasswordHasher } from '../ports/password-hasher';
import { UserRepository } from '../ports/user-repository';

export interface RegisterUserInput {
  email: string;
  password: string;
  region: string;
}

export interface RegisteredUser {
  id: string;
  email: string;
  role: User['role'];
}

export class RegisterUser {
  constructor(
    private readonly users: UserRepository,
    private readonly hasher: PasswordHasher
  ) {}

  async execute(input: RegisterUserInput): Promise<RegisteredUser> {
    const email = normalizeEmail(input.email);
    assertValidPassword(input.password);
    const region = normalizeRegion(input.region);

    if (await this.users.findByEmail(email)) {
      throw new ConflictError('Email is already registered');
    }

    const user: User = {
      id: randomUUID(),
      email,
      passwordHash: await this.hasher.hash(input.password),
      role: 'buyer',
      region,
      createdAt: new Date(),
    };
    await this.users.add(user);
    return { id: user.id, email: user.email, role: user.role };
  }
}
