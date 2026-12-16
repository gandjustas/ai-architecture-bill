import { Role } from '../../shared/domain/actor';
import { conflict } from '../../shared/domain/errors';
import { Database } from '../../shared/infrastructure/database';
import { User } from '../domain/user';
import { UserRepository } from '../domain/user-repository';

interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  role: Role;
  region: string | null;
}

const toDomain = (r: UserRow) =>
  User.restore({ id: r.id, email: r.email, passwordHash: r.password_hash, role: r.role, region: r.region });

export class PgUserRepository implements UserRepository {
  constructor(private readonly db: Database) {}

  async findById(id: string): Promise<User | null> {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return null;
    const { rows } = await this.db.query<UserRow>('SELECT * FROM users WHERE id = $1', [id]);
    return rows[0] ? toDomain(rows[0]) : null;
  }

  async findByEmail(email: string): Promise<User | null> {
    const { rows } = await this.db.query<UserRow>('SELECT * FROM users WHERE email = $1', [email]);
    return rows[0] ? toDomain(rows[0]) : null;
  }

  async save(user: User): Promise<void> {
    try {
      await this.db.query(
        `INSERT INTO users (id, email, password_hash, role, region) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email,
           password_hash = EXCLUDED.password_hash, role = EXCLUDED.role, region = EXCLUDED.region`,
        [user.id, user.email, user.passwordHash, user.role, user.region],
      );
    } catch (err: any) {
      if (err?.code === '23505') throw conflict('email is already registered');
      throw err;
    }
  }
}
