import { User } from '../../domain/user';
import { UserRepository, PasswordHasher, TokenService } from '../ports';
import { UnauthorizedError, ValidationError } from '../../../../shared/errors';

export interface LoginUserInput {
  email: string;
  password: string;
}

export interface AuthResult {
  token: string;
  user: User;
}

/** Use case: вход по email + паролю. */
export class LoginUser {
  constructor(
    private readonly deps: {
      users: UserRepository;
      hasher: PasswordHasher;
      tokens: TokenService;
    }
  ) {}

  async execute(input: LoginUserInput): Promise<AuthResult> {
    const email = (input.email ?? '').trim().toLowerCase();
    const password = input.password ?? '';
    if (!email || !password) {
      throw new ValidationError('Поля email и password обязательны');
    }

    const user = await this.deps.users.findByEmail(email);
    // Не раскрываем, существует ли пользователь: единая ошибка для обоих случаев.
    if (!user || !(await this.deps.hasher.compare(password, user.passwordHash))) {
      throw new UnauthorizedError('Неверный email или пароль');
    }

    return { token: this.deps.tokens.sign({ userId: user.id, role: user.role, region: user.region }), user };
  }
}
