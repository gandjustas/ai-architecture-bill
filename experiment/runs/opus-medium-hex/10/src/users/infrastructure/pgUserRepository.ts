import { ConflictError } from '../../shared/domain/errors';
import { Database, isUniqueViolation } from '../../shared/infrastructure/database';
import { isRole } from '../../shared/domain/actor';
import { parseRegion } from '../../shared/domain/region';
import { UserRepository } from '../application/ports';
import { User } from '../domain/user';

interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  role: string;
  region: string | null;
  created_at: Date;
}

function toDomain(row: UserRow): User {
  if (!isRole(row.role)) {
    throw new Error(`Неизвестная роль в БД: ${row.role}`);
  }
  return User.restore({
    id: row.id,
    email: row.email,
    passwordHash: row.password_hash,
    role: row.role,
    region: row.region === null ? null : parseRegion(row.region),
    createdAt: row.created_at,
  });
}

export class PgUserRepository implements UserRepository {
  constructor(private readonly db: Database) {}

  async findById(id: string): Promise<User | null> {
    const rows = await this.db.query<UserRow>('SELECT * FROM users.users WHERE id = $1', [id]);
    return rows[0] ? toDomain(rows[0]) : null;
  }

  async findByEmail(email: string): Promise<User | null> {
    const rows = await this.db.query<UserRow>('SELECT * FROM users.users WHERE email = $1', [email]);
    return rows[0] ? toDomain(rows[0]) : null;
  }

  async save(user: User): Promise<void> {
    try {
      await this.db.query(
        `INSERT INTO users.users (id, email, password_hash, role, region, created_at)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (id) DO UPDATE
           SET email = EXCLUDED.email, password_hash = EXCLUDED.password_hash,
               role = EXCLUDED.role, region = EXCLUDED.region`,
        [user.id, user.email, user.passwordHash, user.role, user.region, user.createdAt],
      );
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ConflictError('Пользователь с таким email уже существует', 'EMAIL_TAKEN');
      }
      throw error;
    }
  }
}
