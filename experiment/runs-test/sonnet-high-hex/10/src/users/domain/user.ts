import { validationError } from '../../shared/kernel/errors';
import { Role } from '../../shared/kernel/principal';

export interface UserProps {
  readonly id: string;
  readonly email: string;
  readonly passwordHash: string;
  readonly role: Role;
  /** Normalized region; required for staff, optional for customers. */
  readonly region: string | null;
  readonly createdAt: Date;
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 128;

export function normalizeEmail(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw validationError('invalid_email', 'email must be a string');
  }
  const email = raw.trim().toLowerCase();
  if (email.length > 254 || !EMAIL_PATTERN.test(email)) {
    throw validationError('invalid_email', 'email is not a valid address');
  }
  return email;
}

export function assertPasswordAcceptable(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw validationError('invalid_password', 'password must be a string');
  }
  if (raw.length < PASSWORD_MIN_LENGTH || raw.length > PASSWORD_MAX_LENGTH) {
    throw validationError(
      'invalid_password',
      `password must be ${PASSWORD_MIN_LENGTH}-${PASSWORD_MAX_LENGTH} characters long`,
    );
  }
  return raw;
}

export class User {
  readonly id: string;
  readonly email: string;
  readonly passwordHash: string;
  readonly role: Role;
  readonly region: string | null;
  readonly createdAt: Date;

  private constructor(props: UserProps) {
    this.id = props.id;
    this.email = props.email;
    this.passwordHash = props.passwordHash;
    this.role = props.role;
    this.region = props.region;
    this.createdAt = props.createdAt;
  }

  static create(props: UserProps): User {
    return new User({ ...props, email: normalizeEmail(props.email) });
  }

  static restore(props: UserProps): User {
    return new User(props);
  }

  /** A copy of the user assigned to the given (already normalized) region. */
  inRegion(region: string): User {
    return new User({ ...this, region });
  }

  isAdmin(): boolean {
    return this.role === 'admin';
  }
}
