import type { Database } from '../../../infrastructure/postgres.js';
import type { SessionRepository, StoredUser, UserRepository } from '../application/ports.js';
import type { User } from '../domain/user.js';

export class PostgresUsers implements UserRepository {
  constructor(private readonly database: Database) {}

  async create(user: StoredUser): Promise<boolean> {
    const result = await this.database.query(
      `INSERT INTO users (id, email, password_hash, role, region)
       VALUES ($1, $2, $3, $4, $5) ON CONFLICT (email) DO NOTHING`,
      [user.id, user.email, user.passwordHash, user.role, user.region],
    );
    return result.rowCount === 1;
  }

  async findByEmail(email: string): Promise<StoredUser | undefined> {
    const result = await this.database.query<StoredUser>(
      'SELECT id, email, role, region, password_hash AS "passwordHash" FROM users WHERE email = $1',
      [email],
    );
    return result.rows[0];
  }
}

export class PostgresSessions implements SessionRepository {
  constructor(private readonly database: Database) {}

  async create(userId: string, tokenHash: string, expiresAt: Date): Promise<void> {
    await this.database.query(
      'INSERT INTO user_sessions (token_hash, user_id, expires_at) VALUES ($1, $2, $3)',
      [tokenHash, userId, expiresAt],
    );
  }

  async findActiveUser(tokenHash: string): Promise<User | undefined> {
    const result = await this.database.query<User>(
      `SELECT u.id, u.email, u.role, u.region FROM users u
       JOIN user_sessions s ON s.user_id = u.id
       WHERE s.token_hash = $1 AND s.expires_at > CURRENT_TIMESTAMP`,
      [tokenHash],
    );
    return result.rows[0];
  }
}
