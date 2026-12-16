import { ConflictError } from '../../shared/kernel/errors';
import { Role } from '../../shared/kernel/principal';
import { PgDatabase, isUniqueViolation } from '../../shared/infrastructure/pg/PgDatabase';
import { UserRepository } from '../application/ports';
import { User } from '../domain/User';

interface UserRow {
  id: string;
  email: string;
  name: string;
  password_hash: string;
  role: Role;
  region: string | null;
  created_at: Date;
}

export class PgUserRepository implements UserRepository {
  constructor(private readonly db: PgDatabase) {}

  async save(user: User): Promise<void> {
    try {
      await this.db.query(
        `INSERT INTO users (id, email, name, password_hash, role, region, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (id) DO UPDATE
           SET name = EXCLUDED.name, password_hash = EXCLUDED.password_hash, role = EXCLUDED.role,
               region = EXCLUDED.region`,
        [user.id, user.email, user.name, user.passwordHash, user.role, user.region, user.createdAt],
      );
    } catch (error) {
      if (isUniqueViolation(error)) throw new ConflictError('Email is already registered', 'EMAIL_TAKEN');
      throw error;
    }
  }

  async findById(id: string): Promise<User | null> {
    const { rows } = await this.db.query<UserRow>('SELECT * FROM users WHERE id = $1', [id]);
    return rows[0] ? toUser(rows[0]) : null;
  }

  async findByEmail(email: string): Promise<User | null> {
    const { rows } = await this.db.query<UserRow>('SELECT * FROM users WHERE email = $1', [email]);
    return rows[0] ? toUser(rows[0]) : null;
  }
}

function toUser(row: UserRow): User {
  return User.restore({
    id: row.id,
    email: row.email,
    name: row.name,
    passwordHash: row.password_hash,
    role: row.role,
    region: row.region,
    createdAt: row.created_at,
  });
}
