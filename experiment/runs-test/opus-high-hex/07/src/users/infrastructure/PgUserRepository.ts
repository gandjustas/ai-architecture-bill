import type { Role } from '../../shared/domain/Actor';
import { type Database, isUniqueViolation, isUuid } from '../../shared/infrastructure/Database';
import { EmailAlreadyTakenError } from '../domain/errors';
import { User } from '../domain/User';
import type { UserRepository } from '../domain/UserRepository';

interface UserRow {
  id: string;
  email: string;
  name: string;
  password_hash: string;
  role: Role;
  created_at: Date;
}

const toDomain = (r: UserRow): User =>
  User.restore({ id: r.id, email: r.email, name: r.name, passwordHash: r.password_hash, role: r.role, createdAt: r.created_at });

export class PgUserRepository implements UserRepository {
  constructor(private readonly db: Database) {}

  async findById(id: string): Promise<User | null> {
    if (!isUuid(id)) return null;
    const rows = await this.db.query<UserRow>('SELECT * FROM users WHERE id = $1', [id]);
    return rows[0] ? toDomain(rows[0]) : null;
  }

  async findByEmail(email: string): Promise<User | null> {
    const rows = await this.db.query<UserRow>('SELECT * FROM users WHERE email = $1', [email]);
    return rows[0] ? toDomain(rows[0]) : null;
  }

  async save(user: User): Promise<void> {
    await this.db.query('UPDATE users SET role = $2 WHERE id = $1', [user.id, user.role]);
  }

  async list(): Promise<User[]> {
    const rows = await this.db.query<UserRow>('SELECT * FROM users ORDER BY created_at, id');
    return rows.map(toDomain);
  }

  async add(user: User): Promise<void> {
    try {
      await this.db.query(
        'INSERT INTO users (id, email, name, password_hash, role, created_at) VALUES ($1, $2, $3, $4, $5, $6)',
        [user.id, user.email, user.name, user.passwordHash, user.role, user.createdAt],
      );
    } catch (error) {
      if (isUniqueViolation(error)) throw new EmailAlreadyTakenError(user.email);
      throw error;
    }
  }
}
