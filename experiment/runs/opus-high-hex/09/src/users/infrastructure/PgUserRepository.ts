import type { SqlExecutor } from '../../platform/db/PgDatabase';
import { isUniqueViolation } from '../../platform/db/pgUtils';
import type { Page } from '../../shared/domain/Page';
import { isRegion } from '../../shared/domain/Region';
import { isRole } from '../../shared/domain/Role';
import type { Email } from '../domain/Email';
import { EmailAlreadyRegisteredError } from '../domain/errors';
import { User } from '../domain/User';
import type { UserRepository } from '../domain/UserRepository';

interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  role: string;
  region: string | null;
  created_at: Date;
}

const COLUMNS = 'id, email, password_hash, role, region, created_at';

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

  async lockById(id: string): Promise<User | null> {
    const rows = await this.db.query<UserRow>(`SELECT ${COLUMNS} FROM users.users WHERE id = $1 FOR UPDATE`, [id]);
    return rows[0] ? toDomain(rows[0]) : null;
  }

  async list(page: Page): Promise<User[]> {
    const rows = await this.db.query<UserRow>(
      `SELECT ${COLUMNS} FROM users.users ORDER BY created_at DESC, id DESC LIMIT $1 OFFSET $2`,
      [page.limit, page.offset],
    );
    return rows.map(toDomain);
  }

  async add(user: User): Promise<void> {
    const s = user.toSnapshot();
    try {
      await this.db.query(
        'INSERT INTO users.users (id, email, password_hash, role, region, created_at) VALUES ($1, $2, $3, $4, $5, $6)',
        [s.id, s.email, s.passwordHash, s.role, s.region, s.createdAt],
      );
    } catch (error) {
      if (isUniqueViolation(error, 'users_email_key')) throw new EmailAlreadyRegisteredError();
      throw error;
    }
  }

  /** Меняются только роль и регион: email и пароль этим сервисом не редактируются. */
  async update(user: User): Promise<void> {
    await this.db.query('UPDATE users.users SET role = $2, region = $3 WHERE id = $1', [
      user.id,
      user.role,
      user.region,
    ]);
  }
}

function toDomain(row: UserRow): User {
  if (!isRole(row.role)) throw new Error(`User ${row.id} has an unknown role "${row.role}"`);
  if (row.region !== null && !isRegion(row.region)) {
    throw new Error(`User ${row.id} has an invalid region "${row.region}"`);
  }
  return User.restore({
    id: row.id,
    email: row.email,
    passwordHash: row.password_hash,
    role: row.role,
    region: row.region,
    createdAt: row.created_at,
  });
}
