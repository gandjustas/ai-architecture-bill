/** Password hashing/verification port (outbound). Implemented in infrastructure. */
export interface PasswordHasher {
  hash(plain: string): Promise<string>;
  verify(plain: string, hash: string): Promise<boolean>;
}
