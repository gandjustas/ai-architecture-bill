import { IdGenerator } from '../../shared/application/ports';
import { Actor, parseRole, requirePermission } from '../../shared/domain/actor';
import { conflict, notFound, unauthorized, validation } from '../../shared/domain/errors';
import { User } from '../domain/user';
import { UserRepository } from '../domain/user-repository';
import { PasswordHasher, TokenService } from './ports';

export interface UserDto {
  id: string;
  email: string;
  role: string;
  region: string | null;
}

export const toUserDto = (u: User): UserDto => ({ id: u.id, email: u.email, role: u.role, region: u.region });

/** Self-registration always creates a customer. */
export class RegisterUser {
  constructor(
    private readonly users: UserRepository,
    private readonly hasher: PasswordHasher,
    private readonly ids: IdGenerator,
  ) {}

  async execute(cmd: { email: unknown; password: unknown }): Promise<UserDto> {
    const email = User.normalizeEmail(cmd.email);
    User.assertPasswordPolicy(cmd.password);
    if (await this.users.findByEmail(email)) throw conflict('email is already registered');
    const user = User.register({
      id: this.ids.next(),
      email,
      passwordHash: await this.hasher.hash(cmd.password),
      role: 'customer',
      region: null,
    });
    await this.users.save(user);
    return toUserDto(user);
  }
}

/** Bootstraps an administrator account (used at startup from configuration). */
export class EnsureAdmin {
  constructor(
    private readonly users: UserRepository,
    private readonly hasher: PasswordHasher,
    private readonly ids: IdGenerator,
  ) {}

  async execute(cmd: { email: string; password: string; region?: string | null }): Promise<UserDto> {
    const email = User.normalizeEmail(cmd.email);
    User.assertPasswordPolicy(cmd.password);
    const existing = await this.users.findByEmail(email);
    if (existing) {
      if (!existing.isAdmin) existing.promoteToAdmin();
      if (cmd.region !== undefined) existing.assignRegion(cmd.region);
      await this.users.save(existing);
      return toUserDto(existing);
    }
    const admin = User.register({
      id: this.ids.next(),
      email,
      passwordHash: await this.hasher.hash(cmd.password),
      role: 'admin',
      region: null,
    });
    if (cmd.region !== undefined) admin.assignRegion(cmd.region);
    await this.users.save(admin);
    return toUserDto(admin);
  }
}

export class LoginUser {
  constructor(
    private readonly users: UserRepository,
    private readonly hasher: PasswordHasher,
    private readonly tokens: TokenService,
  ) {}

  async execute(cmd: { email: unknown; password: unknown }): Promise<{ token: string; user: UserDto }> {
    if (typeof cmd.email !== 'string' || typeof cmd.password !== 'string') {
      throw validation('email and password are required');
    }
    const user = await this.users.findByEmail(cmd.email.trim().toLowerCase());
    if (!user || !(await this.hasher.verify(cmd.password, user.passwordHash))) {
      throw unauthorized('invalid email or password');
    }
    return { token: this.tokens.issue({ userId: user.id, role: user.role, region: user.region }), user: toUserDto(user) };
  }
}

/** Resolves a bearer token to the current actor; the role is re-read from storage. */
export class Authenticate {
  constructor(
    private readonly users: UserRepository,
    private readonly tokens: TokenService,
  ) {}

  async execute(token: string | undefined): Promise<Actor> {
    const claims = token ? this.tokens.verify(token) : null;
    if (!claims) throw unauthorized('authentication required');
    const user = await this.users.findById(claims.userId);
    if (!user) throw unauthorized('authentication required');
    return { userId: user.id, role: user.role, region: user.region };
  }
}

export class GetCurrentUser {
  constructor(private readonly users: UserRepository) {}

  async execute(actor: Actor): Promise<UserDto> {
    const user = await this.users.findById(actor.userId);
    if (!user) throw notFound('user not found');
    return toUserDto(user);
  }
}

/** Administrator assigns a role (customer, manager, support, admin) to a user. */
export class ChangeUserRole {
  constructor(private readonly users: UserRepository) {}

  async execute(actor: Actor, userId: string, role: unknown): Promise<UserDto> {
    requirePermission(actor, 'users.manage_roles');
    const newRole = parseRole(role);
    const user = await this.users.findById(userId);
    if (!user) throw notFound('user not found');
    user.assignRole(newRole, actor.userId);
    await this.users.save(user);
    return toUserDto(user);
  }
}

/** Administrator assigns the region a user (staff member) works in; null removes it. */
export class ChangeUserRegion {
  constructor(private readonly users: UserRepository) {}

  async execute(actor: Actor, userId: string, region: unknown): Promise<UserDto> {
    requirePermission(actor, 'users.manage_roles');
    const user = await this.users.findById(userId);
    if (!user) throw notFound('user not found');
    user.assignRegion(region === null ? null : region);
    await this.users.save(user);
    return toUserDto(user);
  }
}
