import { Actor, Identity } from './contracts';
import { Failure } from '../shared/errors';
import { regionName } from '../shared/region';

export interface UserRepository {
  register(email: string, hash: string, region: string): Promise<Actor | null>;
  credentials(email: string): Promise<(Actor & { hash: string }) | null>;
  openSession(id: string, digest: string): Promise<void>;
  resolve(digest: string): Promise<Actor | null>;
}
export interface Secrets {
  hash(password: string): Promise<string>;
  verify(password: string, encoded: string): Promise<boolean>;
  token(): string;
  digest(token: string): string;
}
function credentials(email: unknown, password: unknown) {
  if (typeof email !== 'string' || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) ||
      typeof password !== 'string' || password.length < 8 || password.length > 256)
    throw new Failure('invalid', 'Проверьте email и пароль (8–256 символов)');
  return { email: email.trim().toLowerCase(), password };
}
export class Users implements Identity {
  constructor(private repo: UserRepository, private secrets: Secrets) {}
  async register(email: unknown, password: unknown, regionInput: unknown) {
    const data = credentials(email, password);
    const region = regionName(regionInput);
    const actor = await this.repo.register(data.email, await this.secrets.hash(data.password), region);
    if (!actor) throw new Failure('conflict', 'Email уже зарегистрирован');
    return actor;
  }
  async login(email: unknown, password: unknown) {
    const data = credentials(email, password);
    const user = await this.repo.credentials(data.email);
    if (!user || !await this.secrets.verify(data.password, user.hash))
      throw new Failure('unauthorized', 'Неверный email или пароль');
    const token = this.secrets.token();
    await this.repo.openSession(user.id, this.secrets.digest(token));
    return { token };
  }
  async authenticate(token: string) {
    const actor = await this.repo.resolve(this.secrets.digest(token));
    if (!actor) throw new Failure('unauthorized', 'Требуется вход');
    return actor;
  }
}
