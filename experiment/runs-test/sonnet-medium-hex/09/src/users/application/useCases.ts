import { Actor, requireAdmin, Role, ROLES } from '../../shared/domain/actor';
import { conflict, unauthorized, validation } from '../../shared/domain/errors';
import { Clock, IdGenerator } from '../../shared/application/ports';
import { parseRegion } from '../../shared/domain/region';
import { normalizeEmail, User, validatePassword } from '../domain/User';
import { PasswordHasher, TokenService, UserRepository } from './ports';

export interface UserView { id: string; email: string; role: Role; region: string | null }
const view = (u: User): UserView => ({ id: u.id, email: u.email, role: u.role, region: u.region });

export class RegisterUser {
  constructor(private users: UserRepository, private hasher: PasswordHasher, private ids: IdGenerator, private clock: Clock) {}
  async execute(input: { email: unknown; password: unknown; role?: Role; region?: string | null }): Promise<UserView> {
    const email = normalizeEmail(input.email);
    const password = validatePassword(input.password);
    const user: User = {
      id: this.ids.next(), email, passwordHash: await this.hasher.hash(password),
      role: input.role ?? 'customer', region: input.region ?? null, createdAt: this.clock.now()
    };
    if (!(await this.users.create(user))) throw conflict('email already registered', 'email_taken');
    return view(user);
  }
}

/** Staff accounts (manager, support, admin) can only be created by an administrator. */
export class CreateUserByAdmin {
  constructor(private register: RegisterUser) {}
  async execute(actor: Actor, input: { email: unknown; password: unknown; role: unknown; region?: unknown }): Promise<UserView> {
    requireAdmin(actor);
    if (typeof input.role !== 'string' || !(ROLES as readonly string[]).includes(input.role)) {
      throw validation(`role must be one of: ${ROLES.join(', ')}`);
    }
    // staff accounts belong to a region; it limits which orders / payments they can see
    const staff = input.role !== 'customer';
    const region = staff || input.region !== undefined ? parseRegion(input.region) : null;
    return this.register.execute({ email: input.email, password: input.password, role: input.role as Role, region });
  }
}

export class LoginUser {
  constructor(private users: UserRepository, private hasher: PasswordHasher, private tokens: TokenService) {}
  async execute(input: { email: unknown; password: unknown }): Promise<{ token: string; user: UserView }> {
    if (typeof input.email !== 'string' || typeof input.password !== 'string') throw validation('email and password are required');
    const user = await this.users.findByEmail(input.email.trim().toLowerCase());
    if (!user || !(await this.hasher.verify(input.password, user.passwordHash))) throw unauthorized('Invalid credentials');
    return { token: this.tokens.issue({ userId: user.id, role: user.role, region: user.region }), user: view(user) };
  }
}

export class Authenticate {
  constructor(private users: UserRepository, private tokens: TokenService) {}
  async execute(token: string): Promise<Actor> {
    const claims = this.tokens.verify(token);
    if (!claims) throw unauthorized('Invalid or expired token');
    const user = await this.users.findById(claims.userId);
    if (!user) throw unauthorized('Unknown user');
    return { userId: user.id, role: user.role, region: user.region };
  }
}
