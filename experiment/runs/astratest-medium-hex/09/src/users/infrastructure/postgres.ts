import type { Pool } from 'pg'
import type { Role, User, UserRepository } from '../application'
export class PgUsers implements UserRepository {
  constructor(private db: Pool) {}
  async register(email: string, hash: string, region: string) {
    return (await this.db.query<User>('INSERT INTO users(email,password_hash,region) VALUES ($1,$2,$3) ON CONFLICT(email) DO NOTHING RETURNING id,email,role,region',[email,hash,region])).rows[0]
  }
  async find(email: string) {
    return (await this.db.query<User & {passwordHash:string}>('SELECT id,email,role,region,password_hash AS "passwordHash" FROM users WHERE email=$1',[email])).rows[0]
  }
  async saveSession(id: string, digest: string) {
    await this.db.query("INSERT INTO sessions(user_id,digest,expires_at) VALUES ($1,$2,now()+interval '1 day')",[id,digest])
  }
  async bySession(digest: string) {
    return (await this.db.query<User>('SELECT u.id,u.email,u.role,u.region FROM users u JOIN sessions s ON u.id=s.user_id WHERE digest=$1 AND expires_at>now()',[digest])).rows[0]
  }
  async setRole(email: string, role: Role, region?: string) {
    return (await this.db.query('UPDATE users SET role=$2,region=COALESCE($3,region) WHERE email=$1',[email,role,region])).rowCount === 1
  }
}
