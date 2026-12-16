import { ValidationError } from '../../shared/kernel/errors';
import { assertNonBlank } from '../../shared/kernel/guards';
import { ROLES, Role } from '../../shared/kernel/principal';

export interface UserProps {
  id: string;
  email: string;
  name: string;
  passwordHash: string;
  role: Role;
  createdAt: Date;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normalizeEmail(email: string): string {
  const normalized = email.trim().toLowerCase();
  if (normalized.length > 254 || !EMAIL_RE.test(normalized)) {
    throw new ValidationError('email is not a valid address');
  }
  return normalized;
}

export function assertValidPassword(password: string): void {
  if (password.length < 8 || password.length > 128) {
    throw new ValidationError('password must be 8 to 128 characters long');
  }
}

export class User {
  private constructor(private readonly props: UserProps) {}

  /** Создание нового пользователя с проверкой инвариантов. */
  static register(input: UserProps): User {
    if (!ROLES.includes(input.role)) throw new ValidationError('unknown role');
    return new User({
      ...input,
      email: normalizeEmail(input.email),
      name: assertNonBlank(input.name, 'name', 100),
    });
  }

  /** Восстановление из хранилища, без повторной валидации. */
  static restore(props: UserProps): User {
    return new User(props);
  }

  get id(): string {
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
  get createdAt(): Date {
    return this.props.createdAt;
  }
}
