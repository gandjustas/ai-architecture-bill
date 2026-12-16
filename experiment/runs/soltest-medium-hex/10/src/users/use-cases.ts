import { AppError } from '../shared/errors';
import { normalizeRegion } from '../shared/region';
import type { Role, StaffRole, User } from './contract';
import { normalizeEmail, validatePassword } from './domain';
import type { Credentials, UsersRepository } from './ports';

const SESSION_TTL_MS = 24 * 60 * 60 * 1000;

export class Users {
  constructor(
    private readonly repository: UsersRepository,
    private readonly credentials: Credentials,
    private readonly newId: () => string,
    private readonly now: () => Date,
  ) {}

  register(email: string, password: string, region: string): Promise<User> {
    return this.createAccount(email, password, 'customer', region);
  }

  createStaff(role: StaffRole, email: string, password: string, region: string): Promise<User> {
    return this.createAccount(email, password, role, region);
  }

  async assignRegion(email: string, region: string): Promise<void> {
    if (!(await this.repository.setRegion(normalizeEmail(email), normalizeRegion(region)))) {
      throw new AppError('NOT_FOUND', 'Account not found');
    }
  }

  async login(email: string, password: string) {
    email = normalizeEmail(email);
    validatePassword(password);
    const account = await this.repository.findAccount(email);
    if (!account || !(await this.credentials.verifyPassword(password, account.passwordHash))) {
      throw new AppError('UNAUTHENTICATED', 'Invalid email or password');
    }

    const user: User = { id: account.id, email: account.email, role: account.role, region: account.region };
    const token = this.credentials.newToken();
    const expiresAt = new Date(this.now().getTime() + SESSION_TTL_MS);
    await this.repository.addSession(user.id, this.credentials.hashToken(token), expiresAt);
    return { user, token, expiresAt };
  }

  async authenticate(token: string): Promise<User> {
    const user = await this.repository.findSession(this.credentials.hashToken(token), this.now());
    if (!user) throw new AppError('UNAUTHENTICATED', 'Session is invalid or expired');
    return user;
  }

  private async createAccount(email: string, password: string, role: Role, region: string): Promise<User> {
    email = normalizeEmail(email);
    validatePassword(password);
    const user: User = { id: this.newId(), email, role, region: normalizeRegion(region) };
    const passwordHash = await this.credentials.hashPassword(password);
    if (!(await this.repository.insert({ ...user, passwordHash }))) {
      throw new AppError('EMAIL_TAKEN', 'Email is already registered');
    }
    return user;
  }
}
