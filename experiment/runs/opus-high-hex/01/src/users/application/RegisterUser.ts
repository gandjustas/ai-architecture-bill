import type { Clock, IdGenerator } from '../../shared/application/ports';
import { Email } from '../domain/Email';
import { EmailAlreadyRegisteredError } from '../domain/errors';
import { PlainPassword } from '../domain/PlainPassword';
import { User } from '../domain/User';
import type { UserRepository } from '../domain/UserRepository';
import { toUserDto, type UserDto } from './dto';
import type { PasswordHasher } from './ports';

/** Самостоятельная регистрация всегда создаёт покупателя. */
export class RegisterUser {
  constructor(
    private readonly users: UserRepository,
    private readonly hasher: PasswordHasher,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
  ) {}

  async execute(input: { email: string; password: string }): Promise<UserDto> {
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
      createdAt: this.clock.now(),
    });
    await this.users.add(user);
    return toUserDto(user);
  }
}
