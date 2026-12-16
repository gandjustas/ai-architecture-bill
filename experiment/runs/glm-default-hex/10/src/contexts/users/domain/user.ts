import { ActorRole } from '../../../shared/domain/actor';
import { Region } from '../../../shared/domain/region';
import { ValidationError } from '../../../shared/domain/errors';

export type UserRole = ActorRole;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Value object: email address (always lowercase). */
export class Email {
  private constructor(public readonly value: string) {}

  static create(raw: string): Email {
    if (typeof raw !== 'string') {
      throw new ValidationError('Email must be a string');
    }
    const value = raw.trim().toLowerCase();
    if (!EMAIL_PATTERN.test(value) || value.length > 254) {
      throw new ValidationError('Invalid email address', { email: raw });
    }
    return new Email(value);
  }
}

export class User {
  constructor(
    public readonly id: string,
    public readonly email: Email,
    public readonly passwordHash: string,
    public readonly role: UserRole,
    /** The user's region (buyers deliver there; regional staff work there). */
    public readonly region: Region,
    public readonly createdAt: Date,
  ) {}
}
