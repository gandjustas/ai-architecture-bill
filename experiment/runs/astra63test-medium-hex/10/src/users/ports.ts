export type User = {
  id: number;
  email: string;
  region: string | null;
  role: "buyer" | "admin" | "manager" | "support";
};
export interface UsersRepository {
  create(
    email: string,
    hash: string,
    role: User["role"],
    region: string,
  ): Promise<User | undefined>;
  find(email: string): Promise<(User & { hash: string }) | undefined>;
  saveSession(userId: number, digest: string): Promise<void>;
  authenticate(digest: string): Promise<User | undefined>;
}
export interface Credentials {
  hash(password: string): Promise<string>;
  verify(password: string, hash: string): Promise<boolean>;
  token(): string;
  digest(token: string): string;
}
