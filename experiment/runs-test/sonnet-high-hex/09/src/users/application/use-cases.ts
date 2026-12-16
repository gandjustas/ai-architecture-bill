import { conflictError, unauthenticatedError, validationError } from '../../shared/kernel/errors';
import { Clock, IdGenerator } from '../../shared/kernel/ports';
import { normalizeRegion } from '../../shared/kernel/region';
import { isRole, Principal, requireRole, Role } from '../../shared/kernel/principal';
import { assertPasswordAcceptable, normalizeEmail, User } from '../domain/user';
import { PasswordHasher, TokenService, UserRepository } from './ports';

export interface UserView {
  readonly id: string;
  readonly email: string;
  readonly role: Role;
  readonly region: string | null;
}

const toView = (user: User): UserView => ({
  id: user.id,
  email: user.email,
  role: user.role,
  region: user.region,
});

/** Staff are tied to a region (what they may see depends on it); customers may leave it out. */
function parseRegion(raw: unknown, role: Role): string | null {
  if (raw === undefined || raw === null) {
    if (role !== 'customer') {
      throw validationError('invalid_region', `region is required for the role ${role}`);
    }
    return null;
  }
  return normalizeRegion(raw);
}

interface Deps {
  users: UserRepository;
  hasher: PasswordHasher;
  ids: IdGenerator;
  clock: Clock;
}

async function createUser(
  deps: Deps,
  email: unknown,
  password: unknown,
  role: Role,
  rawRegion: unknown,
): Promise<User> {
  const normalized = normalizeEmail(email);
  const plain = assertPasswordAcceptable(password);
  const region = parseRegion(rawRegion, role);
  if (await deps.users.findByEmail(normalized)) {
    throw conflictError('email_taken', 'A user with this email already exists');
  }
  const user = User.create({
    id: deps.ids.next(),
    email: normalized,
    passwordHash: await deps.hasher.hash(plain),
    role,
    region,
    createdAt: deps.clock.now(),
  });
  await deps.users.add(user);
  return user;
}

/** Public registration always creates customers; admins are provisioned separately. */
export class RegisterUser {
  constructor(private readonly deps: Deps) {}

  async execute(input: { email: unknown; password: unknown; region?: unknown }): Promise<UserView> {
    return toView(await createUser(this.deps, input.email, input.password, 'customer', input.region));
  }
}

/** An administrator creates accounts with any role (manager, support, another admin, ...). */
export class CreateUser {
  constructor(private readonly deps: Deps) {}

  async execute(
    principal: Principal,
    input: { email: unknown; password: unknown; role: unknown; region?: unknown },
  ): Promise<UserView> {
    requireRole(principal, 'admin');
    if (!isRole(input.role)) {
      throw validationError('invalid_role', 'role must be one of: customer, manager, support, admin');
    }
    return toView(await createUser(this.deps, input.email, input.password, input.role, input.region));
  }
}

/** Idempotent provisioning of an administrator (used at startup / by operators). */
export class EnsureAdmin {
  constructor(private readonly deps: Deps) {}

  async execute(input: { email: string; password: string; region: string }): Promise<UserView> {
    const existing = await this.deps.users.findByEmail(normalizeEmail(input.email));
    if (existing) {
      if (existing.region === null) {
        // an administrator from before regions existed gets the configured one
        const region = normalizeRegion(input.region);
        await this.deps.users.setRegion(existing.id, region);
        return toView(existing.inRegion(region));
      }
      return toView(existing);
    }
    return toView(await createUser(this.deps, input.email, input.password, 'admin', input.region));
  }
}

export class LoginUser {
  constructor(
    private readonly deps: { users: UserRepository; hasher: PasswordHasher; tokens: TokenService },
  ) {}

  async execute(input: {
    email: unknown;
    password: unknown;
  }): Promise<{ token: string; user: UserView }> {
    const invalid = () => unauthenticatedError('invalid_credentials', 'Invalid email or password');
    if (typeof input.email !== 'string' || typeof input.password !== 'string') {
      throw invalid();
    }
    const user = await this.deps.users.findByEmail(input.email.trim().toLowerCase());
    if (!user || !(await this.deps.hasher.verify(input.password, user.passwordHash))) {
      throw invalid();
    }
    const token = this.deps.tokens.issue({ userId: user.id, role: user.role });
    return { token, user: toView(user) };
  }
}

/** Turns a bearer token into a Principal; used by the HTTP authentication middleware. */
export class AuthenticateToken {
  constructor(private readonly deps: { users: UserRepository; tokens: TokenService }) {}

  async execute(token: string): Promise<Principal> {
    const claims = this.deps.tokens.verify(token);
    if (!claims) {
      throw unauthenticatedError('invalid_token', 'Invalid or expired token');
    }
    const user = await this.deps.users.findById(claims.userId);
    if (!user) {
      throw unauthenticatedError('invalid_token', 'User no longer exists');
    }
    return { userId: user.id, role: user.role, region: user.region };
  }
}
