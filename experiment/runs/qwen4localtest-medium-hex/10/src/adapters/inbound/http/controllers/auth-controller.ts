import { Router } from 'express';
import { Container } from '../../../../di/container';
import { asyncHandler } from '../error-handler';
import { toPublicUser } from '../../../../domain/users/user';

/** Inbound adapter: HTTP controller for the users context. */
export function createAuthRouter(container: Container): Router {
  const router = Router();

  router.post(
    '/register',
    asyncHandler(async (req, res) => {
      const { email, password, role, region } = req.body ?? {};
      const user = await container.users.register.execute({ email, password, role, region });
      res.status(201).json(toPublicUser(user));
    }),
  );

  router.post(
    '/login',
    asyncHandler(async (req, res) => {
      const { email, password } = req.body ?? {};
      const { token, user } = await container.users.login.execute({ email, password });
      res.json({ token, user: toPublicUser(user) });
    }),
  );

  return router;
}