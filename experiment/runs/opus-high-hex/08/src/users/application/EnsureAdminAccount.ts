import type { Clock, IdGenerator } from '../../shared/application/ports';
import { Email } from '../domain/Email';
import { EmailAlreadyRegisteredError } from '../domain/errors';
import { PlainPassword } from '../domain/PlainPassword';
import { User } from '../domain/User';
import type { UserRepository } from '../domain/UserRepository';
import type { PasswordHasher } from './ports';

/**
 * Создаёт учётную запись администратора при первом запуске
 * (администратора нельзя зарегистрировать через публичный API).
 */
export class EnsureAdminAccount {
  constructor(
    private readonly users: UserRepository,
    private readonly hasher: PasswordHasher,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
  ) {}

  async execute(input: { email: string; password: string }): Promise<'created' | 'exists'> {
    const email = Email.create(input.email);
    const password = PlainPassword.create(input.password);
    const existing = await this.users.findByEmail(email);
    if (existing) {
      if (!existing.isAdmin()) {
        throw new EmailAlreadyRegisteredError();
      }
      return 'exists';
    }
    const admin = User.register({
      id: this.ids.newId(),
      email,
      passwordHash: await this.hasher.hash(password.value),
      role: 'admin',
      createdAt: this.clock.now(),
    });
    await this.users.add(admin);
    return 'created';
  }
}
