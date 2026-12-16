import type { SqlExecutor } from '../../platform/db/PgDatabase';
import { isUniqueViolation } from '../../platform/db/pgUtils';
import type { Email } from '../domain/Email';
import { EmailAlreadyRegisteredError } from '../domain/errors';
import { User, type UserRole } from '../domain/User';
import type { UserRepository } from '../domain/UserRepository';

interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  role: UserRole;
  created_at: Date;
}

const COLUMNS = 'id, email, password_hash, role, created_at';

export class PgUserRepository implements UserRepository {
  constructor(private readonly db: SqlExecutor) {}

  async findById(id: string): Promise<User | null> {
    const rows = await this.db.query<UserRow>(`SELECT ${COLUMNS} FROM users.users WHERE id = $1`, [id]);
    return rows[0] ? toDomain(rows[0]) : null;
  }

  async findByEmail(email: Email): Promise<User | null> {
    const rows = await this.db.query<UserRow>(`SELECT ${COLUMNS} FROM users.users WHERE email = $1`, [email.value]);
    return rows[0] ? toDomain(rows[0]) : null;
  }

  async add(user: User): Promise<void> {
    const s = user.toSnapshot();
    try {
      await this.db.query(
        'INSERT INTO users.users (id, email, password_hash, role, created_at) VALUES ($1, $2, $3, $4, $5)',
        [s.id, s.email, s.passwordHash, s.role, s.createdAt],
      );
    } catch (error) {
      if (isUniqueViolation(error, 'users_email_key')) throw new EmailAlreadyRegisteredError();
      throw error;
    }
  }
}

function toDomain(row: UserRow): User {
  return User.restore({
    id: row.id,
    email: row.email,
    passwordHash: row.password_hash,
    role: row.role,
    createdAt: row.created_at,
  });
}
