import { ConflictError, NotFoundError, UnauthorizedError, ValidationError } from '../../shared/kernel/errors';
import { Authenticator, Principal, Role, STAFF_ROLES, assertCan } from '../../shared/kernel/principal';
import { Clock, IdGenerator } from '../../shared/kernel/ports';
import { User, assertValidPassword, normalizeEmail } from '../domain/User';
import { UserContact, UsersApi } from '../public-api';
import { PasswordHasher, TokenService, UserRepository } from './ports';

export interface UserView {
  id: string;
  email: string;
  name: string;
  role: Role;
  /** Регион пользователя; null - не указан (допустимо только у покупателя). */
  region: string | null;
}

export function toUserView(user: User): UserView {
  return { id: user.id, email: user.email, name: user.name, role: user.role, region: user.region };
}

export interface RegisterUserCommand {
  email: string;
  name: string;
  password: string;
  /** Регион пользователя. Обязателен для сотрудников, у покупателя можно не указывать. */
  region?: string | null;
  /** Публичная регистрация всегда создаёт покупателя; роль admin задаёт только EnsureAdminUser. */
  role?: Role;
}

export class RegisterUser {
  constructor(
    private readonly users: UserRepository,
    private readonly hasher: PasswordHasher,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
  ) {}

  async execute(command: RegisterUserCommand): Promise<UserView> {
    const email = normalizeEmail(command.email);
    assertValidPassword(command.password);
    if (await this.users.findByEmail(email)) {
      throw new ConflictError('Email is already registered', 'EMAIL_TAKEN');
    }

    const user = User.register({
      id: this.ids.next(),
      email,
      name: command.name,
      passwordHash: await this.hasher.hash(command.password),
      role: command.role ?? 'customer',
      region: command.region ?? null, // нормализует и требует регион у сотрудников доменный User.register
      createdAt: this.clock.now(),
    });
    await this.users.save(user);
    return toUserView(user);
  }
}

/** Создание сотрудника (manager / support / admin). Доступно только пользователям с правом users:manage-staff. */
export class CreateStaffUser {
  constructor(private readonly register: RegisterUser) {}

  async execute(
    principal: Principal,
    input: { email: string; name: string; password: string; role: string; region: string },
  ): Promise<UserView> {
    assertCan(principal, 'users:manage-staff', 'Only an administrator can create staff accounts');
    const role = STAFF_ROLES.find((r) => r === input.role);
    if (!role) throw new ValidationError(`role must be one of: ${STAFF_ROLES.join(', ')}`);
    // Регион сотрудника задаёт администратор: он определяет, чьи заказы и платежи сотрудник видит
    return this.register.execute({
      email: input.email,
      name: input.name,
      password: input.password,
      role,
      region: input.region,
    });
  }
}

export class LoginUser {
  constructor(
    private readonly users: UserRepository,
    private readonly hasher: PasswordHasher,
    private readonly tokens: TokenService,
  ) {}

  async execute(input: { email: string; password: string }): Promise<{ token: string; user: UserView }> {
    const invalid = new UnauthorizedError('Invalid email or password');

    let email: string;
    try {
      email = normalizeEmail(input.email);
    } catch {
      throw invalid;
    }

    const user = await this.users.findByEmail(email);
    if (!user || !(await this.hasher.verify(input.password, user.passwordHash))) throw invalid;

    const token = this.tokens.issue({ userId: user.id, role: user.role });
    return { token, user: toUserView(user) };
  }
}

export class GetCurrentUser {
  constructor(private readonly users: UserRepository) {}

  async execute(principal: Principal): Promise<UserView> {
    const user = await this.users.findById(principal.userId);
    if (!user) throw new NotFoundError('User not found');
    return toUserView(user);
  }
}

/** Создаёт администратора при старте приложения, если его ещё нет. */
export class EnsureAdminUser {
  constructor(
    private readonly users: UserRepository,
    private readonly register: RegisterUser,
  ) {}

  async execute(input: { email: string; password: string; region: string }): Promise<void> {
    if (await this.users.findByEmail(normalizeEmail(input.email))) return;
    await this.register.execute({
      email: input.email,
      password: input.password,
      name: 'Administrator',
      role: 'admin',
      region: input.region,
    });
  }
}

/** Реализация публичного контракта users для других контекстов (контакты для уведомлений). */
export class UsersFacade implements UsersApi {
  constructor(private readonly users: UserRepository) {}

  async getContact(userId: string): Promise<UserContact | null> {
    const user = await this.users.findById(userId);
    return user ? { userId: user.id, email: user.email, name: user.name } : null;
  }
}

/** Реализация порта Authenticator, который использует HTTP-слой всех контекстов. */
export class AuthenticateToken implements Authenticator {
  constructor(
    private readonly tokens: TokenService,
    private readonly users: UserRepository,
  ) {}

  async authenticate(token: string): Promise<Principal | null> {
    const claims = this.tokens.verify(token);
    if (!claims) return null;
    const user = await this.users.findById(claims.userId);
    // Роль и регион берём из актуальной записи, а не из токена
    return user ? { userId: user.id, role: user.role, region: user.region } : null;
  }
}
