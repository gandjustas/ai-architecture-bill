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
 *
 * Администратор работает с заказами только своего региона, поэтому регион задаётся
 * вместе с учётной записью (ADMIN_REGION). Существующему администратору без региона
 * регион назначается при запуске; уже назначенный регион не перезаписывается —
 * его меняет другой администратор через API.
 */
export class EnsureAdminAccount {
  constructor(
    private readonly users: UserRepository,
    private readonly hasher: PasswordHasher,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
  ) {}

  async execute(input: {
    email: string;
    password: string;
    region?: string | null;
  }): Promise<'created' | 'exists' | 'region_assigned'> {
    const email = Email.create(input.email);
    const password = PlainPassword.create(input.password);
    const region = input.region ?? null;
    const existing = await this.users.findByEmail(email);
    if (existing) {
      if (!existing.isAdmin()) {
        throw new EmailAlreadyRegisteredError();
      }
      if (region !== null && existing.region === null) {
        existing.changeRegion(region);
        await this.users.update(existing);
        return 'region_assigned';
      }
      return 'exists';
    }
    const admin = User.register({
      id: this.ids.newId(),
      email,
      passwordHash: await this.hasher.hash(password.value),
      role: 'admin',
      region,
      createdAt: this.clock.now(),
    });
    await this.users.add(admin);
    return 'created';
  }
}
