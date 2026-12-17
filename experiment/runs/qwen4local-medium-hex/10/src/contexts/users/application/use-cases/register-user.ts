import { User, Role } from '../../domain/user';
import { UserRepository, PasswordHasher, TokenService } from '../ports';
import { ValidationError, ConflictError } from '../../../../shared/errors';
import { normalizeRegion, MAX_REGION_LENGTH } from '../../../../shared/region';
import { randomId } from '../../../../shared/ids';

export interface RegisterUserInput {
  email: string;
  password: string;
  name: string;
  region: string;
}

export interface AuthResult {
  token: string;
  user: User;
}

/**
 * Use case: регистрация покупателя.
 * Администраторы создаются отдельно (скрипт seed) — саморегистрация с ролью admin запрещена.
 */
export class RegisterUser {
  constructor(
    private readonly deps: {
      users: UserRepository;
      hasher: PasswordHasher;
      tokens: TokenService;
    }
  ) {}

  async execute(input: RegisterUserInput): Promise<AuthResult> {
    const email = (input.email ?? '').trim().toLowerCase();
    const name = (input.name ?? '').trim();
    const password = input.password ?? '';
    const region = normalizeRegion(input.region);

    if (!email || !password || !name) {
      throw new ValidationError('Поля email, name и password обязательны');
    }
    if (!region) {
      throw new ValidationError(`Поле region обязательно (не более ${MAX_REGION_LENGTH} символов)`);
    }
    if (password.length < 8) {
      throw new ValidationError('Пароль должен быть не короче 8 символов');
    }

    if (await this.deps.users.findByEmail(email)) {
      throw new ConflictError('Пользователь с таким email уже зарегистрирован');
    }

    const passwordHash = await this.deps.hasher.hash(password);
    const user = User.create({
      id: randomId(),
      email,
      name,
      passwordHash,
      role: 'customer' as Role,
      region,
    });
    await this.deps.users.save(user);

    return { token: this.deps.tokens.sign({ userId: user.id, role: user.role, region: user.region }), user };
  }
}
