import type { Clock, IdGenerator } from '../../shared/application/ports';
import type { Role } from '../../shared/domain/Actor';
import { assertPasswordPolicy, normalizeEmail, User } from '../domain/User';
import { EmailAlreadyTakenError } from '../domain/errors';
import type { UserRepository } from '../domain/UserRepository';
import { toUserDto, type UserDto } from './dto';
import type { PasswordHasher } from './ports';

export interface RegisterUserCommand {
  email: string;
  password: string;
  name: string;
  /** Регион пользователя (необязателен для покупателя). */
  region?: string | null;
}

export class RegisterUser {
  constructor(
    private readonly users: UserRepository,
    private readonly hasher: PasswordHasher,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
  ) {}

  /** Самостоятельная регистрация всегда создаёт покупателя. */
  execute(cmd: RegisterUserCommand): Promise<UserDto> {
    return this.create(cmd, 'customer');
  }

  async create(cmd: RegisterUserCommand, role: Role): Promise<UserDto> {
    const email = normalizeEmail(cmd.email);
    assertPasswordPolicy(cmd.password);
    if (await this.users.findByEmail(email)) {
      throw new EmailAlreadyTakenError(email);
    }
    const user = User.register({
      id: this.ids.next(),
      email,
      name: cmd.name,
      passwordHash: await this.hasher.hash(cmd.password),
      role,
      region: cmd.region ?? null,
      now: this.clock.now(),
    });
    await this.users.add(user);
    return toUserDto(user);
  }
}
