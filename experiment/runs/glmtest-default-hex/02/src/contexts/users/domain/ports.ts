import { User, UserRole } from './user';

export interface NewUser {
  email: string;
  passwordHash: string;
  role: UserRole;
}

/** Port: persistence of users. Implemented in the infrastructure layer. */
export interface UserRepository {
  create(user: NewUser): Promise<User>;
  findByEmail(email: string): Promise<User | null>;
  findById(id: string): Promise<User | null>;
}

/** Port: password hashing. Implemented in the infrastructure layer. */
export interface PasswordHasher {
  hash(password: string): Promise<string>;
  verify(password: string, passwordHash: string): Promise<boolean>;
}

export interface TokenPayload {
  userId: string;
  role: UserRole;
}

/** Port: stateless session tokens. Implemented in the infrastructure layer. */
export interface TokenService {
  issue(payload: TokenPayload, ttlSeconds: number): string;
  verify(token: string): TokenPayload | null;
}
