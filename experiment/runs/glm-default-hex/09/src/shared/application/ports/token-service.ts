/**
 * Port: issuing and verifying stateless access tokens.
 * Implemented in shared/infrastructure (HS256 JWT via node:crypto).
 * The claims embed the user's region: regional staff rights are resolved
 * from the token without database lookups.
 */

import { ActorRole } from '../../domain/actor';

export interface AccessTokenClaims {
  userId: string;
  role: ActorRole;
  region: string;
}

export interface TokenService {
  issue(claims: AccessTokenClaims): string;
  verify(token: string): AccessTokenClaims | null;
}
