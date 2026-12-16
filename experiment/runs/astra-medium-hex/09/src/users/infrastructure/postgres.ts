import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import { UserRepository } from '../application';
import { Actor } from '../contracts';

export class PgUsers implements UserRepository {
  constructor(private db: Pool) {}
  async register(email: string, hash: string, region: string) {
    const result = await this.db.query<Actor>(
      'INSERT INTO users(id,email,password_hash,region) VALUES ($1,$2,$3,$4) ON CONFLICT(email) DO NOTHING RETURNING id,role,region',
      [randomUUID(), email, hash, region]);
    return result.rows[0] ?? null;
  }
  async credentials(email: string) {
    const result = await this.db.query<Actor & { hash: string }>(
      'SELECT id,role,region,password_hash AS hash FROM users WHERE email=$1', [email]);
    return result.rows[0] ?? null;
  }
  async openSession(id: string, digest: string) {
    await this.db.query("INSERT INTO sessions VALUES ($1,$2,now()+interval '24 hours')", [digest,id]);
  }
  async resolve(digest: string) {
    const result = await this.db.query<Actor>(
      'SELECT u.id,u.role,u.region FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=$1 AND s.expires_at>now()',
      [digest]);
    return result.rows[0] ?? null;
  }
}
