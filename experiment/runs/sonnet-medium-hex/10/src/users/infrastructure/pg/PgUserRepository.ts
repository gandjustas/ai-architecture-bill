import { Database } from '../../../shared/infrastructure/pg/Database';
import { User } from '../../domain/User';
import { UserRepository } from '../../application/ports/ports';

const toUser = (r: any) => User.restore({
  id: r.id, email: r.email, passwordHash: r.password_hash, role: r.role, region: r.region ?? null, createdAt: r.created_at,
});

export class PgUserRepository implements UserRepository {
  constructor(private readonly db: Database) {}

  async findById(id: string) {
    const rows = await this.db.query('SELECT * FROM users WHERE id = $1', [id]);
    return rows[0] ? toUser(rows[0]) : null;
  }
  async findByEmail(email: string) {
    const rows = await this.db.query('SELECT * FROM users WHERE email = $1', [email]);
    return rows[0] ? toUser(rows[0]) : null;
  }
  async insert(u: User): Promise<boolean> {
    const rows = await this.db.query(
      `INSERT INTO users (id, email, password_hash, role, created_at, region)
       VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (email) DO NOTHING RETURNING id`,
      [u.id, u.email, u.passwordHash, u.role, u.createdAt, u.region]);
    return rows.length > 0;
  }
}
