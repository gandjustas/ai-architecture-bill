import type { Clock, IdGenerator } from '../../shared/application/ports';
import { Email } from '../domain/Email';
import { EmailAlreadyRegisteredError } from '../domain/errors';
import { PlainPassword } from '../domain/PlainPassword';
import { User } from '../domain/User';
import type { UserRepository } from '../domain/UserRepository';
import { toUserDto, type UserDto } from './dto';
import type { PasswordHasher } from './ports';

/**
 * Самостоятельная регистрация всегда создаёт покупателя. Регион покупателя необязателен и
 * справочный: на доступ покупателя он не влияет (покупатель видит только свои заказы),
 * регион заказа берётся из адреса доставки.
 */
export class RegisterUser {
  constructor(
    private readonly users: UserRepository,
    private readonly hasher: PasswordHasher,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
  ) {}

  async execute(input: { email: string; password: string; region?: string | null }): Promise<UserDto> {
    const email = Email.create(input.email);
    const password = PlainPassword.create(input.password);
    if (await this.users.findByEmail(email)) {
      throw new EmailAlreadyRegisteredError();
    }
    const user = User.register({
      id: this.ids.newId(),
      email,
      passwordHash: await this.hasher.hash(password.value),
      role: 'customer',
      region: input.region ?? null,
      createdAt: this.clock.now(),
    });
    await this.users.add(user);
    return toUserDto(user);
  }
}
