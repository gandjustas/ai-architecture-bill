import type { Role } from '../../../shared/access.js';
import { AppError } from '../../../shared/errors.js';
import { parseRegion } from '../../../shared/region.js';
import { credentials } from '../domain/user.js';
import type { User } from '../domain/user.js';
import type {
  PasswordHasher, SessionAuthenticator, SessionRepository, SessionTokens, UserRepository,
} from './ports.js';

export class RegisterUser {
  constructor(
    private readonly users: UserRepository,
    private readonly passwords: PasswordHasher,
    private readonly nextId: () => string,
  ) {}

  async execute(email: unknown, password: unknown, inputRegion: unknown, role: Role = 'buyer'): Promise<User> {
    const input = credentials(email, password);
    const region = parseRegion(inputRegion);
    const user = { id: this.nextId(), email: input.email, role, region };
    const passwordHash = await this.passwords.hash(input.password);
    if (!await this.users.create({ ...user, passwordHash })) {
      throw new AppError('CONFLICT', 'Email is already registered');
    }
    return user;
  }
}

const SESSION_TTL_SECONDS = 24 * 60 * 60;

export class UserSessions implements SessionAuthenticator {
  constructor(
    private readonly users: UserRepository,
    private readonly sessions: SessionRepository,
    private readonly passwords: PasswordHasher,
    private readonly tokens: SessionTokens,
    private readonly now: () => Date,
  ) {}

  async login(email: unknown, password: unknown) {
    const input = credentials(email, password);
    const registered = await this.users.findByEmail(input.email);
    const matches = await this.passwords.matches(input.password, registered?.passwordHash ?? '');
    if (!registered || !matches) {
      throw new AppError('UNAUTHENTICATED', 'Invalid email or password');
    }

    const user = { id: registered.id, email: registered.email, role: registered.role, region: registered.region };
    const token = this.tokens.issue();
    const expiresAt = new Date(this.now().getTime() + SESSION_TTL_SECONDS * 1000);
    await this.sessions.create(user.id, this.tokens.hash(token), expiresAt);
    return { user, token, expiresAt };
  }

  async authenticate(token: string): Promise<User> {
    const user = await this.sessions.findActiveUser(this.tokens.hash(token));
    if (!user) {
      throw new AppError('UNAUTHENTICATED', 'Invalid or expired session');
    }
    return user;
  }
}
