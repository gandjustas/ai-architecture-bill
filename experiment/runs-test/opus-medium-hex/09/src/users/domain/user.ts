import { Role } from '../../shared/domain/actor';
import { parseRegion, Region } from '../../shared/domain/region';
import { conflict, validation } from '../../shared/domain/errors';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface UserProps {
  id: string;
  email: string;
  passwordHash: string;
  role: Role;
  region: Region | null;
}

export class User {
  private constructor(private readonly props: UserProps) {}

  static register(props: UserProps): User {
    return new User({ ...props, email: User.normalizeEmail(props.email) });
  }

  static restore(props: UserProps): User {
    return new User({ ...props });
  }

  static normalizeEmail(email: unknown): string {
    if (typeof email !== 'string' || !EMAIL_RE.test(email.trim())) {
      throw validation('email is invalid');
    }
    return email.trim().toLowerCase();
  }

  static assertPasswordPolicy(password: unknown): asserts password is string {
    if (typeof password !== 'string' || password.length < 8) {
      throw validation('password must be at least 8 characters long');
    }
  }

  get id() {
    return this.props.id;
  }
  get email() {
    return this.props.email;
  }
  get passwordHash() {
    return this.props.passwordHash;
  }
  get role() {
    return this.props.role;
  }
  get region() {
    return this.props.region;
  }
  get isAdmin() {
    return this.props.role === 'admin';
  }

  promoteToAdmin(): void {
    this.props.role = 'admin';
  }

  /** Assigns the region (null removes it). */
  assignRegion(region: unknown): void {
    this.props.region = region === null ? null : parseRegion(region);
  }

  /** Assigns a role. An administrator cannot take the admin role away from themself (avoids lock-out). */
  assignRole(role: Role, assignedBy: string): void {
    if (assignedBy === this.props.id && this.props.role === 'admin' && role !== 'admin') {
      throw conflict('administrator cannot demote themself');
    }
    this.props.role = role;
  }
}
