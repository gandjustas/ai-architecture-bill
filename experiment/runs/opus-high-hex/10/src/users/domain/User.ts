import { ValidationError } from '../../shared/domain/errors';
import { parseRegion, type Region } from '../../shared/domain/Region';
import { isRole, type Role } from '../../shared/domain/Role';
import { Email } from './Email';

/** Роль пользователя: customer, manager, support или admin (см. shared/domain/Role). */
export type UserRole = Role;

export interface UserSnapshot {
  readonly id: string;
  readonly email: string;
  readonly passwordHash: string;
  readonly role: UserRole;
  /** Регион пользователя (код ISO 3166-2); сотрудники работают с заказами и платежами только своего региона. */
  readonly region: Region | null;
  readonly createdAt: Date;
}

export class User {
  private constructor(
    readonly id: string,
    readonly email: Email,
    readonly passwordHash: string,
    private role_: UserRole,
    private region_: Region | null,
    readonly createdAt: Date,
  ) {}

  static register(params: {
    id: string;
    email: Email;
    passwordHash: string;
    role: UserRole;
    region?: string | null;
    createdAt: Date;
  }): User {
    if (params.passwordHash.length === 0) {
      throw new ValidationError('Password hash must not be empty');
    }
    return new User(
      params.id,
      params.email,
      params.passwordHash,
      User.validRole(params.role),
      User.validRegion(params.region ?? null),
      params.createdAt,
    );
  }

  static restore(snapshot: UserSnapshot): User {
    return new User(
      snapshot.id,
      Email.create(snapshot.email),
      snapshot.passwordHash,
      snapshot.role,
      snapshot.region,
      snapshot.createdAt,
    );
  }

  get role(): UserRole {
    return this.role_;
  }

  get region(): Region | null {
    return this.region_;
  }

  isAdmin(): boolean {
    return this.role_ === 'admin';
  }

  /** Назначение роли (менеджер, поддержка, администратор или снова покупатель). */
  changeRole(role: string): void {
    this.role_ = User.validRole(role);
  }

  /** Назначение региона; null — регион снят (сотрудник перестаёт видеть чужие заказы и платежи). */
  changeRegion(region: string | null): void {
    this.region_ = User.validRegion(region);
  }

  toSnapshot(): UserSnapshot {
    return {
      id: this.id,
      email: this.email.value,
      passwordHash: this.passwordHash,
      role: this.role_,
      region: this.region_,
      createdAt: this.createdAt,
    };
  }

  private static validRole(role: string): UserRole {
    if (!isRole(role)) {
      throw new ValidationError('role must be one of customer, manager, support, admin', 'UNSUPPORTED_ROLE');
    }
    return role;
  }

  private static validRegion(region: string | null): Region | null {
    return region === null ? null : parseRegion(region);
  }
}
