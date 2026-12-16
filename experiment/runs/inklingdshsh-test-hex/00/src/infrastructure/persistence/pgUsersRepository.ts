import type { Pool } from 'pg';
import type { UsersRepository } from '../../contexts/users/ports/userRepository.js';
import type { User, UserRole } from '../../contexts/users/domain/user.js';
import type { TransactionHandle } from '../../shared/transaction.js';

interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  role: string;
  created_at: Date;
}

function rowToUser(row: UserRow): User {
  return {
    id: row.id,
    email: row.email,
    passwordHash: row.password_hash,
    role: row.role as UserRole,
    createdAt: row.created_at,
  };
}

export class PgUsersRepository implements UsersRepository {
  constructor(private readonly pool: Pool) {}

  private exec(tx?: TransactionHandle) {
    return tx ?? this.pool;
  }

  async findByEmail(email: string, exec?: TransactionHandle): Promise<User | null> {
    const res = await this.exec(exec).query<UserRow>('SELECT * FROM users WHERE email = $1', [email]);
    return res.rows[0] ? rowToUser(res.rows[0]) : null;
  }

  async findById(id: string, exec?: TransactionHandle): Promise<User | null> {
    const res = await this.exec(exec).query<UserRow>('SELECT * FROM users WHERE id = $1', [id]);
    return res.rows[0] ? rowToUser(res.rows[0]) : null;
  }

  async create(
    data: { email: string; passwordHash: string; role: UserRole },
    exec?: TransactionHandle,
  ): Promise<User> {
    const res = await this.exec(exec).query<UserRow>(
      'INSERT INTO users (email, password_hash, role) VALUES ($1, $2, $3) RETURNING *',
      [data.email, data.passwordHash, data.role],
    );
    const row = res.rows[0];
    if (!row) throw new Error('failed to create user');
    return rowToUser(row);
  }
}
