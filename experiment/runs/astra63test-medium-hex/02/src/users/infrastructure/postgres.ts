import type { Pool } from "pg";
import type { UsersRepository, User } from "../ports.js";
export class PgUsers implements UsersRepository {
  constructor(private db: Pool) {}
  async create(email: string, hash: string, role: User["role"]) {
    return (
      await this.db.query<User>(
        "INSERT INTO users(email, hash, role) VALUES($1,$2,$3) ON CONFLICT(email) DO NOTHING RETURNING id,email,role",
        [email, hash, role],
      )
    ).rows[0];
  }
  async find(email: string) {
    return (
      await this.db.query<User & { hash: string }>(
        "SELECT * FROM users WHERE email=$1",
        [email],
      )
    ).rows[0];
  }
  async saveSession(id: number, digest: string) {
    await this.db.query("INSERT INTO sessions(user_id,digest) VALUES($1,$2)", [
      id,
      digest,
    ]);
  }
  async authenticate(digest: string) {
    return (
      await this.db.query<User>(
        "SELECT id,email,role FROM users JOIN sessions ON user_id=id WHERE digest=$1 AND expires_at>now()",
        [digest],
      )
    ).rows[0];
  }
}
