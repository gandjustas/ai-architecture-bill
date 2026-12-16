import { normalizeEmail } from '../domain/User';
import type { UserRepository } from '../domain/UserRepository';
import type { RegisterUser } from './RegisterUser';

/** Создаёт администратора при старте сервиса, если его ещё нет. */
export class EnsureAdmin {
  constructor(
    private readonly users: UserRepository,
    private readonly register: RegisterUser,
  ) {}

  async execute(cmd: { email: string; password: string; name?: string }): Promise<void> {
    const existing = await this.users.findByEmail(normalizeEmail(cmd.email));
    if (existing) return;
    await this.register.create({ email: cmd.email, password: cmd.password, name: cmd.name ?? 'Administrator' }, 'admin');
  }
}
