import { Actor, assertCan, Role } from '../../shared/domain/actor';
import { Region } from '../../shared/domain/region';
import { ConflictError, NotFoundError, UnauthorizedError } from '../../shared/domain/errors';
import { Clock, IdGenerator } from '../../shared/application/ports';
import { assertPasswordPolicy, normalizeEmail, User } from '../domain/user';
import { PasswordHasher, TokenService, UserRepository } from './ports';
import { toUserView, UserView } from './userView';

export interface RegisterUserCommand {
  email: string;
  password: string;
  /** Регион пользователя; для покупателя необязателен. */
  region?: Region | null;
}

interface CreateUserCommand extends RegisterUserCommand {
  role: Role;
}

/** Общая логика создания пользователя для разных сценариев. */
class UserFactory {
  constructor(
    private readonly users: UserRepository,
    private readonly hasher: PasswordHasher,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
  ) {}

  async create(command: CreateUserCommand): Promise<User> {
    assertPasswordPolicy(command.password);
    const email = normalizeEmail(command.email);
    if (await this.users.findByEmail(email)) {
      throw new ConflictError('Пользователь с таким email уже существует', 'EMAIL_TAKEN');
    }
    const user = User.register({
      id: this.ids.next(),
      email,
      passwordHash: await this.hasher.hash(command.password),
      role: command.role,
      region: command.region ?? null,
      createdAt: this.clock.now(),
    });
    await this.users.save(user);
    return user;
  }
}

/** Самостоятельная регистрация: всегда создаёт покупателя. */
export class RegisterCustomer {
  private readonly factory: UserFactory;

  constructor(users: UserRepository, hasher: PasswordHasher, ids: IdGenerator, clock: Clock) {
    this.factory = new UserFactory(users, hasher, ids, clock);
  }

  async execute(command: RegisterUserCommand): Promise<UserView> {
    return toUserView(await this.factory.create({ ...command, role: 'customer' }));
  }
}

/**
 * Создание пользователя с любой ролью (покупатель, менеджер, поддержка, администратор) —
 * право users.manage (администратор). Самостоятельная регистрация даёт только роль покупателя.
 */
export class CreateUserByAdmin {
  private readonly factory: UserFactory;

  constructor(users: UserRepository, hasher: PasswordHasher, ids: IdGenerator, clock: Clock) {
    this.factory = new UserFactory(users, hasher, ids, clock);
  }

  async execute(actor: Actor, command: CreateUserCommand): Promise<UserView> {
    assertCan(actor, 'users.manage');
    return toUserView(await this.factory.create(command));
  }
}

/** Создаёт первого администратора при старте, если его ещё нет. */
export class EnsureAdminExists {
  private readonly factory: UserFactory;

  constructor(private readonly users: UserRepository, hasher: PasswordHasher, ids: IdGenerator, clock: Clock) {
    this.factory = new UserFactory(users, hasher, ids, clock);
  }

  async execute(command: RegisterUserCommand): Promise<void> {
    if (await this.users.findByEmail(normalizeEmail(command.email))) {
      return;
    }
    await this.factory.create({ ...command, role: 'admin' });
  }
}

export interface LoginResult {
  token: string;
  user: UserView;
}

export class LoginUser {
  constructor(
    private readonly users: UserRepository,
    private readonly hasher: PasswordHasher,
    private readonly tokens: TokenService,
  ) {}

  async execute(email: string, password: string): Promise<LoginResult> {
    const invalid = new UnauthorizedError('Неверный email или пароль', 'INVALID_CREDENTIALS');
    let normalized: string;
    try {
      normalized = normalizeEmail(email);
    } catch {
      throw invalid;
    }
    const user = await this.users.findByEmail(normalized);
    if (!user || !(await this.hasher.verify(password, user.passwordHash))) {
      throw invalid;
    }
    return { token: this.tokens.issue(user.toActor()), user: toUserView(user) };
  }
}

export class GetCurrentUser {
  constructor(private readonly users: UserRepository) {}

  async execute(actor: Actor): Promise<UserView> {
    const user = await this.users.findById(actor.userId);
    if (!user) {
      throw new NotFoundError('Пользователь не найден');
    }
    return toUserView(user);
  }
}
