import { Router } from 'express';
import { asyncHandler } from '../../../platform/http/asyncHandler';
import { principalOf, requireAuth } from '../../../platform/http/auth';
import { bodyOf, optionalString, requireString } from '../../../platform/http/validation';
import type { GetCurrentUser } from '../../application/GetCurrentUser';
import type { LoginUser } from '../../application/LoginUser';
import type { RegisterUser } from '../../application/RegisterUser';

export function createAuthRouter(useCases: {
  registerUser: RegisterUser;
  loginUser: LoginUser;
  getCurrentUser: GetCurrentUser;
}): Router {
  const router = Router();

  router.post(
    '/register',
    asyncHandler(async (req, res) => {
      const body = bodyOf(req);
      const user = await useCases.registerUser.execute({
        email: requireString(body, 'email'),
        password: requireString(body, 'password'),
        region: optionalString(body, 'region') ?? null,
      });
      res.status(201).json(user);
    }),
  );

  router.post(
    '/login',
    asyncHandler(async (req, res) => {
      const body = bodyOf(req);
      const result = await useCases.loginUser.execute({
        email: requireString(body, 'email'),
        password: requireString(body, 'password'),
      });
      res.json(result);
    }),
  );

  router.get(
    '/me',
    requireAuth,
    asyncHandler(async (_req, res) => {
      res.json(await useCases.getCurrentUser.execute(principalOf(res)));
    }),
  );

  return router;
}
