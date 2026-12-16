import { Failure, normalizeRegion } from '../shared';
import type { Accounts, Actor } from './api';

export interface UserRepository {
  create(email: string, hash: string, region: string): Promise<Actor | undefined>;
  find(email: string): Promise<{ id: string; password_hash: string } | undefined>;
  saveSession(id: string, digest: string): Promise<void>;
  session(digest: string): Promise<Actor | undefined>;
}
export interface Credentials {
  hash(password: string): Promise<string>;
  matches(password: string, encoded: string): Promise<boolean>;
  token(): string;
  digest(token: string): string;
}

function normalize(email: string, password: string) {
  email = email.trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
      || password.length < 8 || password.length > 256)
    throw new Failure('invalid', 'Проверьте email и длину пароля (8–256 символов)');
  return email;
}

export class Users implements Accounts {
  constructor(private repo: UserRepository, private credentials: Credentials) {}
  async register(email: string, password: string, region: string) {
    const key = normalize(email, password);
    const home = normalizeRegion(region);
    const user = await this.repo.create(key, await this.credentials.hash(password), home);
    if (!user) throw new Failure('conflict', 'Email уже занят');
    return user;
  }
  async login(email: string, password: string) {
    const user = await this.repo.find(normalize(email, password));
    if (!user || !await this.credentials.matches(password, user.password_hash))
      throw new Failure('unauthorized', 'Неверный email или пароль');
    const token = this.credentials.token();
    await this.repo.saveSession(user.id, this.credentials.digest(token));
    return { token };
  }
  async authenticate(token: string) {
    const actor = await this.repo.session(this.credentials.digest(token));
    if (!actor) throw new Failure('unauthorized', 'Требуется вход');
    return actor;
  }
}
