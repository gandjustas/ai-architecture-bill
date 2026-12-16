import { ConflictError } from '../../../shared/errors';
import { Database } from '../../../shared/infrastructure/database';
import { NewUser, UserRepository } from '../domain/ports';
import { User, UserRole, parseUserRole } from '../domain/user';

interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  role: string;
  created_at: Date;
}

function mapRow(row: UserRow): User {
  return {
    id: row.id,
    email: row.email,
    passwordHash: row.password_hash,
    role: parseUserRole(row.role) ?? 'customer',
    createdAt: new Date(row.created_at),
  };
}

export class PgUserRepository implements UserRepository {
  constructor(private readonly db: Database) {}

  async create(user: NewUser): Promise<User> {
    try {
      const rows = await this.db.query<UserRow>(
        `INSERT INTO users (email, password_hash, role)
         VALUES ($1, $2, $3)
         RETURNING id, email, password_hash, role, created_at`,
        [user.email, user.passwordHash, user.role],
      );
      return mapRow(rows[0]);
    } catch (error) {
      if ((error as { code?: string }).code === '23505') {
        throw new ConflictError('email is already registered');
      }
      throw error;
    }
  }

  async findByEmail(email: string): Promise<User | null> {
    const rows = await this.db.query<UserRow>(
      'SELECT id, email, password_hash, role, created_at FROM users WHERE email = $1',
      [email.trim().toLowerCase()],
    );
    return rows[0] ? mapRow(rows[0]) : null;
  }

  async findById(id: string): Promise<User | null> {
    const rows = await this.db.query<UserRow>(
      'SELECT id, email, password_hash, role, created_at FROM users WHERE id = $1::uuid',
      [id],
    );
    return rows[0] ? mapRow(rows[0]) : null;
  }
}
