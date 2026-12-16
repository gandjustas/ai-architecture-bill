import { isRole, ROLES, type Role } from '../../shared/domain/Actor';
import { parseRegion, type Region } from '../../shared/domain/region';
import { ValidationError } from '../../shared/domain/errors';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const MIN_PASSWORD_LENGTH = 8;

export function normalizeEmail(raw: string): string {
  const email = raw.trim().toLowerCase();
  if (!EMAIL_RE.test(email) || email.length > 254) {
    throw new ValidationError('invalid_email', 'Email is invalid');
  }
  return email;
}

export function assertPasswordPolicy(password: string): void {
  if (password.length < MIN_PASSWORD_LENGTH) {
    throw new ValidationError('weak_password', `Password must be at least ${MIN_PASSWORD_LENGTH} characters long`);
  }
  if (password.length > 200) {
    throw new ValidationError('invalid_password', 'Password is too long');
  }
}

export function parseRole(value: unknown): Role {
  if (!isRole(value)) {
    throw new ValidationError('invalid_role', `role must be one of: ${ROLES.join(', ')}`, { field: 'role' });
  }
  return value;
}

export interface UserProps {
  readonly id: string;
  readonly email: string;
  readonly name: string;
  readonly passwordHash: string;
  role: Role;
  /** Регион пользователя; для персонала — зона ответственности. */
  region: Region | null;
  readonly createdAt: Date;
}

export class User {
  private constructor(private readonly props: UserProps) {}

  static register(input: {
    id: string;
    email: string;
    name: string;
    passwordHash: string;
    role: Role;
    region?: string | null;
    now: Date;
  }): User {
    const name = input.name.trim();
    if (name.length === 0 || name.length > 200) {
      throw new ValidationError('invalid_name', 'Name must be 1..200 characters long');
    }
    return new User({
      id: input.id,
      email: normalizeEmail(input.email),
      name,
      passwordHash: input.passwordHash,
      role: input.role,
      region: input.region == null ? null : parseRegion(input.region),
      createdAt: input.now,
    });
  }

  static restore(props: UserProps): User {
    return new User(props);
  }

  get id(): string { return this.props.id; }
  get email(): string { return this.props.email; }
  get name(): string { return this.props.name; }
  get passwordHash(): string { return this.props.passwordHash; }
  get role(): Role { return this.props.role; }
  get region(): Region | null { return this.props.region; }
  get createdAt(): Date { return this.props.createdAt; }

  /** Назначает роль. Решение «кому можно» принимает use case ChangeUserRole. */
  changeRole(role: Role): void {
    this.props.role = parseRole(role);
  }

  /** Назначает регион. Решение «кому можно» принимает use case ChangeUserRegion. */
  changeRegion(region: string): void {
    this.props.region = parseRegion(region);
  }
}
