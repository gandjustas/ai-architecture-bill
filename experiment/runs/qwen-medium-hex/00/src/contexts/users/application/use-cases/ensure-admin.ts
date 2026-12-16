import { randomUUID } from 'node:crypto';
import { assertValidPassword, normalizeEmail, User } from '../../domain/user';
import { PasswordHasher } from '../ports/password-hasher';
import { UserRepository } from '../ports/user-repository';

export class EnsureAdmin {
  constructor(
    private readonly users: UserRepository,
    private readonly hasher: PasswordHasher
  ) {}

  async execute(input: { email: string; password: string }): Promise<void> {
    const email = normalizeEmail(input.email);
    assertValidPassword(input.password);
    if (await this.users.findByEmail(email)) {
      return;
    }
    const admin: User = {
      id: randomUUID(),
      email,
      passwordHash: await this.hasher.hash(input.password),
      role: 'admin',
      createdAt: new Date(),
    };
    await this.users.add(admin);
  }
}
