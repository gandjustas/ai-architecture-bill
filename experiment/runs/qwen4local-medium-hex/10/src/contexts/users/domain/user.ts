import { DomainError } from '../../../shared/errors';
import { Region, normalizeRegion } from '../../../shared/region';

/**
 * bounded context: users — доменная модель.
 * Не зависит от Express, PostgreSQL и внешних библиотек.
 */

export type Role = 'customer' | 'admin' | 'manager' | 'support';
export type UserId = string;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const ROLES: readonly Role[] = ['customer', 'admin', 'manager', 'support'];

export interface UserSnapshot {
  id: UserId;
  email: string;
  name: string;
  passwordHash: string;
  role: Role;
  /** Регион пользователя (для сотрудников — регион видимости заказов/платежей). */
  region: Region;
  createdAt: Date;
}

export class User {
  private constructor(private readonly props: UserSnapshot) {}

  static create(input: {
    id: UserId;
    email: string;
    name: string;
    passwordHash: string;
    role: Role;
    region: string;
  }): User {
    const email = input.email.trim().toLowerCase();
    if (!EMAIL_RE.test(email)) {
      throw new DomainError('Некорректный email');
    }
    const name = input.name.trim();
    if (name.length < 1 || name.length > 100) {
      throw new DomainError('Имя должно быть от 1 до 100 символов');
    }
    if (!ROLES.includes(input.role)) {
      throw new DomainError('Неизвестная роль пользователя');
    }
    const region = normalizeRegion(input.region);
    if (!region) {
      throw new DomainError(`Некорректный регион (не более ${MAX_REGION_LENGTH} символов)`);
    }
    if (!input.passwordHash) {
      throw new DomainError('Отсутствует хэш пароля');
    }
    return new User({
      id: input.id,
      email,
      name,
      passwordHash: input.passwordHash,
      role: input.role,
      region,
      createdAt: new Date(),
    });
  }

  /** Восстановление из хранилища (репозиторий). */
  static restore(snapshot: UserSnapshot): User {
    return new User(snapshot);
  }

  get id(): UserId {
    return this.props.id;
  }
  get email(): string {
    return this.props.email;
  }
  get name(): string {
    return this.props.name;
  }
  get passwordHash(): string {
    return this.props.passwordHash;
  }
  get role(): Role {
    return this.props.role;
  }
  get region(): Region {
    return this.props.region;
  }
  get createdAt(): Date {
    return this.props.createdAt;
  }

  isAdmin(): boolean {
    return this.role === 'admin';
  }
}
