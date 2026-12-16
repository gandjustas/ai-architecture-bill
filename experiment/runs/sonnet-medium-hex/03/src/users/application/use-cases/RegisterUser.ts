import { ConflictError } from '../../../shared/domain/errors';
import { Clock, IdGenerator, Role } from '../../../shared/domain/ports';
import { User } from '../../domain/User';
import { PasswordHasher, UserRepository } from '../ports/ports';

export interface RegisterUserCommand { email: string; password: string; role: Role; }
export interface UserDto { id: string; email: string; role: Role; }

export class RegisterUser {
  constructor(
    private readonly users: UserRepository,
    private readonly hasher: PasswordHasher,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
  ) {}

  async execute(cmd: RegisterUserCommand): Promise<UserDto> {
    User.assertPasswordPolicy(cmd.password);
    const user = User.create({
      id: this.ids.next(),
      email: cmd.email,
      passwordHash: await this.hasher.hash(cmd.password),
      role: cmd.role,
      createdAt: this.clock.now(),
    });
    if (!(await this.users.insert(user))) throw new ConflictError('Пользователь с таким email уже существует');
    return { id: user.id, email: user.email, role: user.role };
  }
}
