import { ValidationError } from '../../shared/domain/errors';
import { normalizeRegion } from '../../shared/domain/region';
import { Role } from '../../shared/domain/ports';

export interface UserProps {
  id: string;
  email: string;
  passwordHash: string;
  role: Role;
  region: string | null;
  createdAt: Date;
}

export class User {
  private constructor(private readonly props: UserProps) {}

  static create(props: UserProps): User {
    const email = props.email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new ValidationError('Некорректный email');
    const region = props.region ? normalizeRegion(props.region) : null;
    if (props.role !== 'customer' && region === null) {
      throw new ValidationError('Для сотрудников регион обязателен');
    }
    return new User({ ...props, email, region });
  }

  static restore(props: UserProps): User { return new User(props); }

  /** Правило пароля — часть домена; хеширование — деталь инфраструктуры. */
  static assertPasswordPolicy(password: string): void {
    if (password.length < 8) throw new ValidationError('Пароль должен содержать минимум 8 символов');
  }

  get id() { return this.props.id; }
  get email() { return this.props.email; }
  get passwordHash() { return this.props.passwordHash; }
  get role() { return this.props.role; }
  get region() { return this.props.region; }
  get createdAt() { return this.props.createdAt; }
}
