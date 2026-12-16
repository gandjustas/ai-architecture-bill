import { ValidationError } from '../../shared/domain/errors';
import { isRole, type Role } from '../../shared/domain/Role';
import { Email } from './Email';

/** Роль пользователя: customer, manager, support или admin (см. shared/domain/Role). */
export type UserRole = Role;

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
    private role_: UserRole,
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
    return new User(params.id, params.email, params.passwordHash, User.validRole(params.role), params.createdAt);
  }

  static restore(snapshot: UserSnapshot): User {
    return new User(snapshot.id, Email.create(snapshot.email), snapshot.passwordHash, snapshot.role, snapshot.createdAt);
  }

  get role(): UserRole {
    return this.role_;
  }

  isAdmin(): boolean {
    return this.role_ === 'admin';
  }

  /** Назначение роли (менеджер, поддержка, администратор или снова покупатель). */
  changeRole(role: string): void {
    this.role_ = User.validRole(role);
  }

  toSnapshot(): UserSnapshot {
    return {
      id: this.id,
      email: this.email.value,
      passwordHash: this.passwordHash,
      role: this.role_,
      createdAt: this.createdAt,
    };
  }

  private static validRole(role: string): UserRole {
    if (!isRole(role)) {
      throw new ValidationError('role must be one of customer, manager, support, admin', 'UNSUPPORTED_ROLE');
    }
    return role;
  }
}
