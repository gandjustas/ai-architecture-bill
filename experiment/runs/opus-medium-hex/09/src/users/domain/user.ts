import { Actor, Role } from '../../shared/domain/actor';
import { ValidationError } from '../../shared/domain/errors';
import { Region } from '../../shared/domain/region';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normalizeEmail(raw: string): string {
  const email = raw.trim().toLowerCase();
  if (email.length > 254 || !EMAIL_PATTERN.test(email)) {
    throw new ValidationError('Некорректный email', 'INVALID_EMAIL');
  }
  return email;
}

export function assertPasswordPolicy(password: string): void {
  if (password.length < 8 || password.length > 128) {
    throw new ValidationError('Пароль должен содержать от 8 до 128 символов', 'WEAK_PASSWORD');
  }
}

export interface UserProps {
  id: string;
  email: string;
  passwordHash: string;
  role: Role;
  /**
   * Регион пользователя. Для персонала (менеджер, поддержка, администратор) обязателен:
   * он ограничивает, чьи заказы и платежи сотрудник видит. Покупателю — необязателен.
   */
  region: Region | null;
  createdAt: Date;
}

export class User {
  private constructor(private readonly props: UserProps) {}

  static register(props: UserProps): User {
    if (props.role !== 'customer' && props.region === null) {
      throw new ValidationError('Для сотрудника нужно указать регион', 'REGION_REQUIRED');
    }
    return new User({ ...props, email: normalizeEmail(props.email) });
  }

  static restore(props: UserProps): User {
    return new User({ ...props });
  }

  get id(): string {
    return this.props.id;
  }

  get email(): string {
    return this.props.email;
  }

  get passwordHash(): string {
    return this.props.passwordHash;
  }

  get role(): Role {
    return this.props.role;
  }

  get region(): Region | null {
    return this.props.region;
  }

  get createdAt(): Date {
    return this.props.createdAt;
  }

  toActor(): Actor {
    return { userId: this.id, role: this.role, region: this.region };
  }
}
