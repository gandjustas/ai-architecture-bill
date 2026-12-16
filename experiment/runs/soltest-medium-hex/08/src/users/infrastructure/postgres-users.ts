import type { Queryable } from '../../infrastructure/database';
import type { User } from '../contract';
import type { Account } from '../domain';
import type { UsersRepository } from '../ports';

export class PostgresUsers implements UsersRepository {
  constructor(private readonly db: Queryable) {}

  async insert(account: Account): Promise<boolean> {
    const result = await this.db.query(
      'INSERT INTO users (id, email, password_hash, role) VALUES ($1, $2, $3, $4) ON CONFLICT (email) DO NOTHING',
      [account.id, account.email, account.passwordHash, account.role],
    );
    return result.rowCount === 1;
  }

  async findAccount(email: string): Promise<Account | null> {
    const result = await this.db.query<Account>(
      'SELECT id, email, role, password_hash AS "passwordHash" FROM users WHERE email = $1', [email],
    );
    return result.rows[0] ?? null;
  }

  async addSession(userId: string, tokenHash: string, expiresAt: Date): Promise<void> {
    await this.db.query(
      'INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, $3)',
      [tokenHash, userId, expiresAt],
    );
  }

  async findSession(tokenHash: string, now: Date): Promise<User | null> {
    const result = await this.db.query<User>(
      `SELECT users.id, users.email, users.role FROM sessions
       JOIN users ON users.id = sessions.user_id
       WHERE sessions.token_hash = $1 AND sessions.expires_at > $2`,
      [tokenHash, now],
    );
    return result.rows[0] ?? null;
  }
}
