import { ValidationError } from '../../shared/domain/errors';
import { Email } from './Email';

export type UserRole = 'customer' | 'admin';

export interface UserSnapshot {
  readonly id: string;
  readonly email: string;
  readonly passwordHash: string;
  readonly role: UserRole;
  readonly createdAt: Date;
}

export class User {
  private constructor(
    readonly id: string,
    readonly email: Email,
    readonly passwordHash: string,
    readonly role: UserRole,
    readonly createdAt: Date,
  ) {}

  static register(params: {
    id: string;
    email: Email;
    passwordHash: string;
    role: UserRole;
    createdAt: Date;
  }): User {
    if (params.passwordHash.length === 0) {
      throw new ValidationError('Password hash must not be empty');
    }
    return new User(params.id, params.email, params.passwordHash, params.role, params.createdAt);
  }

  static restore(snapshot: UserSnapshot): User {
    return new User(snapshot.id, Email.create(snapshot.email), snapshot.passwordHash, snapshot.role, snapshot.createdAt);
  }

  isAdmin(): boolean {
    return this.role === 'admin';
  }

  toSnapshot(): UserSnapshot {
    return {
      id: this.id,
      email: this.email.value,
      passwordHash: this.passwordHash,
      role: this.role,
      createdAt: this.createdAt,
    };
  }
}
