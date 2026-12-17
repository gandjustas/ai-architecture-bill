import { Pool } from 'pg';
import { User, UserSnapshot, Role } from '../../../contexts/users/domain/user';
import { UserRepository } from '../../../contexts/users/application/ports';
import { Region } from '../../../shared/region';

interface UserRow {
  id: string;
  email: string;
  name: string;
  password_hash: string;
  role: string;
  region: string;
  created_at: Date;
}

function toSnapshot(row: UserRow): UserSnapshot {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    passwordHash: row.password_hash,
    role: row.role as Role,
    region: row.region as Region,
    createdAt: row.created_at,
  };
}

/** Infrastructure: реализация порта UserRepository поверх PostgreSQL. */
export class PgUserRepository implements UserRepository {
  constructor(private readonly pool: Pool) {}

  async findByEmail(email: string): Promise<User | null> {
    const { rows } = await this.pool.query<UserRow>(
      'SELECT * FROM users WHERE email = $1',
      [email.toLowerCase()]
    );
    return rows[0] ? User.restore(toSnapshot(rows[0])) : null;
  }

  async findById(id: string): Promise<User | null> {
    const { rows } = await this.pool.query<UserRow>('SELECT * FROM users WHERE id = $1', [id]);
    return rows[0] ? User.restore(toSnapshot(rows[0])) : null;
  }

  async save(user: User): Promise<void> {
    await this.pool.query(
      `INSERT INTO users (id, email, name, password_hash, role, region, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (id) DO UPDATE SET
         email = EXCLUDED.email,
         name = EXCLUDED.name,
         password_hash = EXCLUDED.password_hash,
         role = EXCLUDED.role,
         region = EXCLUDED.region`,
      [
        user.id,
        user.email,
        user.name,
        user.passwordHash,
        user.role,
        user.region,
        user.createdAt,
      ]
    );
  }
}
