/**
 * Port: password hashing. Implemented in shared/infrastructure (scrypt),
 * consumed by the users context.
 */

export interface PasswordHasher {
  hash(password: string): Promise<string>;
  verify(password: string, hash: string): Promise<boolean>;
}
