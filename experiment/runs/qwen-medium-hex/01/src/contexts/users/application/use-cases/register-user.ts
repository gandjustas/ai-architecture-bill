import { randomUUID } from 'node:crypto';
import { ConflictError } from '../../../../shared/domain/errors';
import { assertValidPassword, normalizeEmail, User } from '../../domain/user';
import { PasswordHasher } from '../ports/password-hasher';
import { UserRepository } from '../ports/user-repository';

export interface RegisterUserInput {
  email: string;
  password: string;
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

    if (await this.users.findByEmail(email)) {
      throw new ConflictError('Email is already registered');
    }

    const user: User = {
      id: randomUUID(),
      email,
      passwordHash: await this.hasher.hash(input.password),
      role: 'buyer',
      createdAt: new Date(),
    };
    await this.users.add(user);
    return { id: user.id, email: user.email, role: user.role };
  }
}
