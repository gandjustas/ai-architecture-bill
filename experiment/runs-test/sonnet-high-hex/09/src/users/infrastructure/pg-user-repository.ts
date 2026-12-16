import { PgDatabase, isUniqueViolation } from '../../infrastructure/db/pg-database';
import { conflictError } from '../../shared/kernel/errors';
import { Role } from '../../shared/kernel/principal';
import { UserRepository } from '../application/ports';
import { User } from '../domain/user';

interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  role: Role;
  region: string | null;
  created_at: Date;
}

const toUser = (row: UserRow) =>
  User.restore({
    id: row.id,
    email: row.email,
    passwordHash: row.password_hash,
    role: row.role,
    region: row.region,
    createdAt: row.created_at,
  });

export class PgUserRepository implements UserRepository {
  constructor(private readonly db: PgDatabase) {}

  async findById(id: string): Promise<User | null> {
    const { rows } = await this.db.query<UserRow>('SELECT * FROM users WHERE id = $1', [id]);
    return rows[0] ? toUser(rows[0]) : null;
  }

  async findByEmail(email: string): Promise<User | null> {
    const { rows } = await this.db.query<UserRow>('SELECT * FROM users WHERE email = $1', [email]);
    return rows[0] ? toUser(rows[0]) : null;
  }

  async setRegion(userId: string, region: string): Promise<void> {
    await this.db.query('UPDATE users SET region = $2 WHERE id = $1', [userId, region]);
  }

  async add(user: User): Promise<void> {
    try {
      await this.db.query(
        'INSERT INTO users (id, email, password_hash, role, region, created_at) VALUES ($1, $2, $3, $4, $5, $6)',
        [user.id, user.email, user.passwordHash, user.role, user.region, user.createdAt],
      );
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw conflictError('email_taken', 'A user with this email already exists');
      }
      throw error;
    }
  }
}
