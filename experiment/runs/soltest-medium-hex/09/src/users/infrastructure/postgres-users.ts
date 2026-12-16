import type { Queryable } from '../../infrastructure/database';
import type { User } from '../contract';
import type { Account } from '../domain';
import type { UsersRepository } from '../ports';

export class PostgresUsers implements UsersRepository {
  constructor(private readonly db: Queryable) {}

  async insert(account: Account): Promise<boolean> {
    const result = await this.db.query(
      'INSERT INTO users (id, email, password_hash, role, region) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (email) DO NOTHING',
      [account.id, account.email, account.passwordHash, account.role, account.region],
    );
    return result.rowCount === 1;
  }

  async findAccount(email: string): Promise<Account | null> {
    const result = await this.db.query<Account>(
      'SELECT id, email, role, region, password_hash AS "passwordHash" FROM users WHERE email = $1', [email],
    );
    return result.rows[0] ?? null;
  }

  async setRegion(email: string, region: string): Promise<boolean> {
    const result = await this.db.query('UPDATE users SET region = $2 WHERE email = $1', [email, region]);
    return result.rowCount === 1;
  }

  async addSession(userId: string, tokenHash: string, expiresAt: Date): Promise<void> {
    await this.db.query(
      'INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, $3)',
      [tokenHash, userId, expiresAt],
    );
  }

  async findSession(tokenHash: string, now: Date): Promise<User | null> {
    const result = await this.db.query<User>(
      `SELECT users.id, users.email, users.role, users.region FROM sessions
       JOIN users ON users.id = sessions.user_id
       WHERE sessions.token_hash = $1 AND sessions.expires_at > $2`,
      [tokenHash, now],
    );
    return result.rows[0] ?? null;
  }
}
