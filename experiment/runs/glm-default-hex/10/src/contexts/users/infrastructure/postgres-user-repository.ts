import { Pool } from 'pg';
import { ConflictError } from '../../../shared/domain/errors';
import { Region } from '../../../shared/domain/region';
import { Email, User, UserRole } from '../../domain/user';
import { UserRepository } from '../../domain/user-repository';

interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  role: string;
  region: string;
  created_at: Date;
}

/** Adapter: PostgreSQL implementation of the UserRepository port. */
export class PostgresUserRepository implements UserRepository {
  constructor(private readonly pool: Pool) {}

  async findByEmail(email: string): Promise<User | null> {
    const result = await this.pool.query<UserRow>(
      'SELECT id, email, password_hash, role, region, created_at FROM users.users WHERE email = $1',
      [email],
    );
    return result.rows.length > 0 ? mapRow(result.rows[0]) : null;
  }

  async findById(id: string): Promise<User | null> {
    const result = await this.pool.query<UserRow>(
      'SELECT id, email, password_hash, role, region, created_at FROM users.users WHERE id = $1',
      [id],
    );
    return result.rows.length > 0 ? mapRow(result.rows[0]) : null;
  }

  async save(user: User): Promise<void> {
    try {
      await this.pool.query(
        'INSERT INTO users.users (id, email, password_hash, role, region, created_at) VALUES ($1, $2, $3, $4, $5, $6)',
        [user.id, user.email.value, user.passwordHash, user.role, user.region.value, user.createdAt],
      );
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ConflictError('A user with this email already exists');
      }
      throw error;
    }
  }
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === '23505';
}

function mapRow(row: UserRow): User {
  return new User(
    row.id,
    Email.create(row.email),
    row.password_hash,
    row.role as UserRole,
    Region.rehydrate(row.region),
    new Date(row.created_at),
  );
}
