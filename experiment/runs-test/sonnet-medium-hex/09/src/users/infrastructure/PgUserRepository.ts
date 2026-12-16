import { Pool } from 'pg';
import { UserRepository } from '../application/ports';
import { User } from '../domain/User';

const map = (r: any): User => ({ id: r.id, email: r.email, passwordHash: r.password_hash, role: r.role, region: r.region, createdAt: r.created_at });

export const usersSchema = `
CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL
);
ALTER TABLE users ADD COLUMN IF NOT EXISTS region TEXT;
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('customer','manager','support','admin'))`;

export class PgUserRepository implements UserRepository {
  constructor(private pool: Pool) {}
  async create(u: User): Promise<boolean> {
    const r = await this.pool.query(
      'INSERT INTO users (id,email,password_hash,role,created_at,region) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (email) DO NOTHING',
      [u.id, u.email, u.passwordHash, u.role, u.createdAt, u.region]);
    return r.rowCount === 1;
  }
  async findByEmail(email: string) {
    const r = await this.pool.query('SELECT * FROM users WHERE email=$1', [email]);
    return r.rows[0] ? map(r.rows[0]) : null;
  }
  async findById(id: string) {
    const r = await this.pool.query('SELECT * FROM users WHERE id=$1', [id]);
    return r.rows[0] ? map(r.rows[0]) : null;
  }
}
