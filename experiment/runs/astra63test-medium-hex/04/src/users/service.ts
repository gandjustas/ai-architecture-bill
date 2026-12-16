import { check } from "../shared.js";
import type { Credentials, UsersRepository, User } from "./ports.js";
function credentials(email: unknown, password: unknown) {
  check(
    typeof email === "string" &&
      email.length <= 254 &&
      /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()),
  );
  check(
    typeof password === "string" &&
      password.length >= 8 &&
      password.length <= 256,
  );
  return { email: email.trim().toLowerCase(), password };
}
export class Users {
  constructor(
    private repo: UsersRepository,
    private crypto: Credentials,
  ) {}
  async register(
    address: unknown,
    secret: unknown,
    role: User["role"] = "buyer",
  ) {
    const { email, password } = credentials(address, secret);
    const user = await this.repo.create(
      email,
      await this.crypto.hash(password),
      role,
    );
    check(user, "email_taken");
    return user;
  }
  async login(address: unknown, secret: unknown) {
    const { email, password } = credentials(address, secret);
    const user = await this.repo.find(email);
    check(
      user && (await this.crypto.verify(password, user.hash)),
      "unauthorized",
    );
    const token = this.crypto.token();
    await this.repo.saveSession(user.id, this.crypto.digest(token));
    return { token, user: { id: user.id, email, role: user.role } };
  }
  async authenticate(token?: string) {
    check(token, "unauthorized");
    const user = await this.repo.authenticate(this.crypto.digest(token));
    check(user, "unauthorized");
    return user;
  }
}
