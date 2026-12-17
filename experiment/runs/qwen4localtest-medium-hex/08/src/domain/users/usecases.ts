import { randomUUID } from 'crypto';
import { isRole, ROLES, Role } from '../shared/actor';
import {
  BadRequestError,
  ConflictError,
  UnauthorizedError,
} from '../shared/errors';
import { User } from './user';
import { PasswordHasher, TokenService, UserRepository } from './ports';

const EMAIL_RE = /^\S+@\S+\.\S+$/;
const MIN_PASSWORD_LENGTH = 8;

export interface RegisterInput {
  email: string;
  password: string;
  role?: Role;
}

export class RegisterUserUseCase {
  constructor(
    private readonly users: UserRepository,
    private readonly hasher: PasswordHasher,
  ) {}

  async execute(input: RegisterInput): Promise<User> {
    const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : '';
    if (!email || !EMAIL_RE.test(email)) {
      throw new BadRequestError('A valid email is required');
    }
    if (typeof input.password !== 'string' || input.password.length < MIN_PASSWORD_LENGTH) {
      throw new BadRequestError(`Password must be at least ${MIN_PASSWORD_LENGTH} characters`);
    }

    let role: Role = 'buyer';
    if (input.role !== undefined) {
      if (!isRole(input.role)) {
        throw new BadRequestError(`Role must be one of: ${ROLES.join(', ')}`);
      }
      role = input.role;
    }

    if (await this.users.findByEmail(email)) {
      throw new ConflictError('Email is already registered');
    }

    const user: User = {
      id: randomUUID(),
      email,
      passwordHash: await this.hasher.hash(input.password),
      role,
      createdAt: new Date(),
    };
    await this.users.save(user);
    return user;
  }
}

export interface LoginResult {
  token: string;
  user: User;
}

export class LoginUserUseCase {
  constructor(
    private readonly users: UserRepository,
    private readonly hasher: PasswordHasher,
    private readonly tokens: TokenService,
  ) {}

  async execute(input: { email: string; password: string }): Promise<LoginResult> {
    const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : '';
    const user = email ? await this.users.findByEmail(email) : null;
    if (!user || !(await this.hasher.compare(String(input.password ?? ''), user.passwordHash))) {
      throw new UnauthorizedError('Invalid email or password');
    }
    return {
      token: this.tokens.issue({ sub: user.id, role: user.role }),
      user,
    };
  }
}