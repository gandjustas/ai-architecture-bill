import type { Pool } from "pg";
import type { UsersRepository, User } from "../ports.js";
export class PgUsers implements UsersRepository {
  constructor(private db: Pool) {}
  async create(
    email: string,
    hash: string,
    role: User["role"],
    region: string,
  ) {
    return (
      await this.db.query<User>(
        "INSERT INTO users(email, hash, role,region) VALUES($1,$2,$3,$4) ON CONFLICT(email) DO NOTHING RETURNING id,email,role,region",
        [email, hash, role, region],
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
        "SELECT id,email,role,region FROM users JOIN sessions ON user_id=id WHERE digest=$1 AND expires_at>now()",
        [digest],
      )
    ).rows[0];
  }
}
