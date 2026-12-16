import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { Pool } from 'pg';
import type { Actor } from './api';
import type { Credentials, UserRepository } from './application';

const derive = promisify(scrypt);
export const credentials: Credentials = {
  async hash(password) {
    const salt = randomBytes(16).toString('hex');
    const key = await derive(password, salt, 64) as Buffer;
    return salt + ':' + key.toString('hex');
  },
  async matches(password, encoded) {
    const [salt, hash] = encoded.split(':');
    const key = await derive(password, salt, 64) as Buffer;
    return timingSafeEqual(key, Buffer.from(hash, 'hex'));
  },
  token: () => randomBytes(32).toString('hex'),
  digest: token => createHash('sha256').update(token).digest('hex')
};

export class PgUsers implements UserRepository {
  constructor(private db: Pool) {}
  async create(email: string, hash: string, region: string) {
    return (await this.db.query<Actor>(
      'INSERT INTO users(email,password_hash,region) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING RETURNING id,role,region',
      [email, hash, region])).rows[0];
  }
  async find(email: string) {
    return (await this.db.query<{ id: string; password_hash: string }>(
      'SELECT id,password_hash FROM users WHERE email=$1', [email])).rows[0];
  }
  async saveSession(id: string, digest: string) {
    await this.db.query("INSERT INTO sessions VALUES ($1,$2,now()+interval '24 hours')", [digest,id]);
  }
  async session(digest: string) {
    return (await this.db.query<Actor>(
      'SELECT id,role,region FROM sessions JOIN users ON users.id=user_id WHERE digest=$1 AND expires_at>now()',
      [digest])).rows[0];
  }
}
