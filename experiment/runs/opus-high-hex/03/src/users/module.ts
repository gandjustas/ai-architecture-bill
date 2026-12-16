import type { Router } from 'express';
import type { SqlExecutor } from '../platform/db/PgDatabase';
import type { Authenticator } from '../platform/http/auth';
import type { Clock, IdGenerator } from '../shared/application/ports';
import type { UsersApi } from './api/UsersApi';
import { AuthenticateToken } from './application/AuthenticateToken';
import { EnsureAdminAccount } from './application/EnsureAdminAccount';
import { GetCurrentUser } from './application/GetCurrentUser';
import { LoginUser } from './application/LoginUser';
import { RegisterUser } from './application/RegisterUser';
import { UsersFacade } from './application/UsersFacade';
import { HmacTokenService } from './infrastructure/HmacTokenService';
import { PgUserRepository } from './infrastructure/PgUserRepository';
import { ScryptPasswordHasher } from './infrastructure/ScryptPasswordHasher';
import { createAuthRouter } from './interface/http/authRoutes';

export interface UsersModule {
  readonly router: Router;
  readonly authenticator: Authenticator;
  readonly ensureAdminAccount: EnsureAdminAccount;
  readonly api: UsersApi;
}

/** Сборка контекста users: связывает порты с адаптерами. */
export function createUsersModule(deps: {
  db: SqlExecutor;
  ids: IdGenerator;
  clock: Clock;
  tokenSecret: string;
  tokenTtlSeconds: number;
}): UsersModule {
  const users = new PgUserRepository(deps.db);
  const hasher = new ScryptPasswordHasher();
  const tokens = new HmacTokenService(deps.tokenSecret, deps.tokenTtlSeconds, deps.clock);
  const authenticateToken = new AuthenticateToken(tokens, users);

  return {
    router: createAuthRouter({
      registerUser: new RegisterUser(users, hasher, deps.ids, deps.clock),
      loginUser: new LoginUser(users, hasher, tokens),
      getCurrentUser: new GetCurrentUser(users),
    }),
    authenticator: { authenticate: (token) => authenticateToken.execute(token) },
    ensureAdminAccount: new EnsureAdminAccount(users, hasher, deps.ids, deps.clock),
    api: new UsersFacade(users),
  };
}
