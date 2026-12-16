import { Principal } from '../../shared/kernel/principal';
import { User } from '../domain/user';

/** Outbound port: persistence of users. Implemented in infrastructure. */
export interface UserRepository {
  findById(id: string): Promise<User | null>;
  findByEmail(email: string): Promise<User | null>;
  /** Throws a `conflict` DomainError (`email_taken`) if the email already exists. */
  add(user: User): Promise<void>;
  setRegion(userId: string, region: string): Promise<void>;
}

export interface PasswordHasher {
  hash(plain: string): Promise<string>;
  verify(plain: string, hash: string): Promise<boolean>;
}

/** What a token vouches for; the rest of the principal (the region) is read from the user at each request. */
export type TokenClaims = Pick<Principal, 'userId' | 'role'>;

export interface TokenService {
  issue(claims: TokenClaims): string;
  /** Returns the claims of a valid, unexpired token, otherwise null. */
  verify(token: string): TokenClaims | null;
}
