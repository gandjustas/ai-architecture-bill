import { Pool } from 'pg';
import { User, UserRole } from '../domain/user';
import { UserRepository } from '../application/ports/user-repository';

type UserRow = {
  id: string;
  email: string;
  password_hash: string;
  role: string;
  region: string;
  created_at: Date;
};

function toDomain(row: UserRow): User {
  return {
    id: row.id,
    email: row.email,
    passwordHash: row.password_hash,
    role: row.role as UserRole,
    region: row.region,
    createdAt: row.created_at,
  };
}

export class PgUserRepository implements UserRepository {
  constructor(private readonly pool: Pool) {}

  async findByEmail(email: string): Promise<User | null> {
    const { rows } = await this.pool.query<UserRow>('SELECT * FROM users WHERE email = $1', [
      email,
    ]);
    return rows[0] ? toDomain(rows[0]) : null;
  }

  async findById(id: string): Promise<User | null> {
    const { rows } = await this.pool.query<UserRow>('SELECT * FROM users WHERE id = $1', [id]);
    return rows[0] ? toDomain(rows[0]) : null;
  }

  async add(user: User): Promise<void> {
    await this.pool.query(
      'INSERT INTO users (id, email, password_hash, role, region, created_at) VALUES ($1, $2, $3, $4, $5, $6)',
      [user.id, user.email, user.passwordHash, user.role, user.region, user.createdAt]
    );
  }

  async updateRole(userId: string, role: UserRole): Promise<boolean> {
    const { rowCount } = await this.pool.query('UPDATE users SET role = $2 WHERE id = $1', [
      userId,
      role,
    ]);
    return (rowCount ?? 0) > 0;
  }
}
