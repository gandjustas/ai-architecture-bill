import { ConflictError } from '../../../shared/errors';
import { Role } from '../../../shared/actor';
import { Database } from '../../../infrastructure/db';
import { User } from '../domain/user';
import { UserRepository } from '../application/ports';

interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  role: Role;
  region: string | null;
  created_at: Date;
}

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

export class PgUserRepository implements UserRepository {
  constructor(private readonly db: Database) {}

  async findByEmail(email: string): Promise<User | null> {
    const { rows } = await this.db.query<UserRow>('SELECT * FROM users WHERE email = $1', [email]);
    return rows[0] ? toUser(rows[0]) : null;
  }

  async findById(id: string): Promise<User | null> {
    const { rows } = await this.db.query<UserRow>('SELECT * FROM users WHERE id = $1', [id]);
    return rows[0] ? toUser(rows[0]) : null;
  }

  async create(user: User): Promise<void> {
    try {
      await this.db.query(
        'INSERT INTO users (id, email, password_hash, role, region, created_at) VALUES ($1, $2, $3, $4, $5, $6)',
        [user.id, user.email, user.passwordHash, user.role, user.region, user.createdAt],
      );
    } catch (error) {
      if ((error as { code?: string }).code === '23505') {
        throw new ConflictError('email already registered');
      }
      throw error;
    }
  }
}
