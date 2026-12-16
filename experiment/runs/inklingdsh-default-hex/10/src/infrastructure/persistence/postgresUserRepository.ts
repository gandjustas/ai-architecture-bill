import { Pool } from 'pg';
import { User, UserRole } from '../../domain/users/user';
import { UserRepository } from '../../domain/users/userRepository';

interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  role: UserRole;
  region: string | null;
  created_at: Date;
}

const COLUMNS = 'id, email, password_hash, role, region, created_at';

function toUser(row: UserRow): User {
  return {
    id: row.id,
    email: row.email,
    passwordHash: row.password_hash,
    role: row.role,
    region: row.region,
    createdAt: row.created_at,
  };
}

export class PostgresUserRepository implements UserRepository {
  constructor(private readonly pool: Pool) {}

  async findByEmail(email: string): Promise<User | null> {
    const { rows } = await this.pool.query<UserRow>(
      `SELECT ${COLUMNS} FROM users WHERE email = $1`,
      [email.trim().toLowerCase()],
    );
    return rows[0] ? toUser(rows[0]) : null;
  }

  async findById(id: string): Promise<User | null> {
    const { rows } = await this.pool.query<UserRow>(
      `SELECT ${COLUMNS} FROM users WHERE id = $1`,
      [id],
    );
    return rows[0] ? toUser(rows[0]) : null;
  }

  async save(user: User): Promise<User> {
    const { rows } = await this.pool.query<UserRow>(
      `INSERT INTO users (id, email, password_hash, role, region, created_at)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (id) DO UPDATE SET
         email = EXCLUDED.email,
         password_hash = EXCLUDED.password_hash,
         role = EXCLUDED.role,
         region = EXCLUDED.region
       RETURNING ${COLUMNS}`,
      [user.id, user.email, user.passwordHash, user.role, user.region, user.createdAt],
    );
    return toUser(rows[0]!);
  }
}
