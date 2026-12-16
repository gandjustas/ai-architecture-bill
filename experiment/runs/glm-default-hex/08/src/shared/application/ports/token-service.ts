/**
 * Port: issuing and verifying stateless access tokens.
 * Implemented in shared/infrastructure (HS256 JWT via node:crypto).
 */

import { ActorRole } from '../../domain/actor';

export interface AccessTokenClaims {
  userId: string;
  role: ActorRole;
}

export interface TokenService {
  issue(claims: AccessTokenClaims): string;
  verify(token: string): AccessTokenClaims | null;
}
