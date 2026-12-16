import { Actor } from '../../../../shared/domain/actor';

export type AuthContext = Actor;

export interface TokenService {
  issue(context: AuthContext): string;
  verify(token: string): AuthContext;
}
