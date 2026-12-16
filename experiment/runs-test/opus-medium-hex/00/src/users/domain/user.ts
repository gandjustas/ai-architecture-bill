import { Role } from '../../shared/domain/actor';
import { validation } from '../../shared/domain/errors';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface UserProps {
  id: string;
  email: string;
  passwordHash: string;
  role: Role;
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
  get isAdmin() {
    return this.props.role === 'admin';
  }

  promoteToAdmin(): void {
    this.props.role = 'admin';
  }
}
