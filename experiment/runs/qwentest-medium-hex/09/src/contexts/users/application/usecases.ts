import { randomUUID } from 'node:crypto';
import { Actor, isRole } from '../../../shared/actor';
import { ConflictError, UnauthorizedError, ValidationError } from '../../../shared/errors';
import {
  assertValidPassword,
  normalizeEmail,
  parseRegion,
  PublicUser,
  toPublicUser,
  User,
} from '../domain/user';
import { PasswordHasher, TokenService, UserRepository } from './ports';

export interface AuthResult {
  token: string;
  user: PublicUser;
}

export class RegisterUser {
  constructor(
    private readonly users: UserRepository,
    private readonly hasher: PasswordHasher,
    private readonly tokens: TokenService,
  ) {}

  async execute(input: {
    email: unknown;
    password: unknown;
    role?: unknown;
    region?: unknown;
  }): Promise<AuthResult> {
    const email = normalizeEmail(input.email);
    assertValidPassword(input.password);
    const role = input.role ?? 'customer';
    if (!isRole(role)) {
      throw new ValidationError('role must be customer, manager, support or admin');
    }
    const region = parseRegion(input.region, role !== 'customer');
    if (await this.users.findByEmail(email)) {
      throw new ConflictError('email already registered');
    }
    const user: User = {
      id: randomUUID(),
      email,
      passwordHash: await this.hasher.hash(input.password),
      role,
      region,
      createdAt: new Date(),
    };
    await this.users.create(user);
    return {
      token: this.tokens.issue({ userId: user.id, role: user.role, region: user.region }),
      user: toPublicUser(user),
    };
  }
}

export class LoginUser {
  constructor(
    private readonly users: UserRepository,
    private readonly hasher: PasswordHasher,
    private readonly tokens: TokenService,
  ) {}

  async execute(input: { email: unknown; password: unknown }): Promise<AuthResult> {
    const email = normalizeEmail(input.email);
    if (typeof input.password !== 'string') {
      throw new UnauthorizedError('invalid credentials');
    }
    const user = await this.users.findByEmail(email);
    if (!user || !(await this.hasher.verify(input.password, user.passwordHash))) {
      throw new UnauthorizedError('invalid credentials');
    }
    return {
      token: this.tokens.issue({ userId: user.id, role: user.role, region: user.region }),
      user: toPublicUser(user),
    };
  }
}

export class Authenticate {
  constructor(private readonly tokens: TokenService) {}

  execute(token: string): Actor {
    const actor = this.tokens.verify(token);
    if (!actor) {
      throw new UnauthorizedError('invalid or expired token');
    }
    return actor;
  }
}
