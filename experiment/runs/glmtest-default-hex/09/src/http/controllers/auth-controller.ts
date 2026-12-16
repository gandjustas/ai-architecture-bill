import { Router } from 'express';
import { HttpDeps } from '../deps';
import { asyncHandler, requireAuth } from '../middleware';

export function authRouter(deps: HttpDeps): Router {
  const router = Router();

  router.post(
    '/auth/register',
    asyncHandler(async (req, res) => {
      const user = await deps.registerUser.execute({
        email: req.body?.email,
        password: req.body?.password,
        region: req.body?.region,
        role: req.body?.role,
      });
      res.status(201).json({ user: { id: user.id, email: user.email, role: user.role } });
    }),
  );

  router.post(
    '/auth/login',
    asyncHandler(async (req, res) => {
      const result = await deps.loginUser.execute({
        email: req.body?.email,
        password: req.body?.password,
      });
      res.status(200).json(result);
    }),
  );

  router.get(
    '/auth/me',
    requireAuth(deps.authenticate),
    asyncHandler(async (req, res) => {
      const actor = req.actor!;
      res.status(200).json({
        user: {
          id: actor.userId,
          email: actor.email,
          role: actor.role,
          region: actor.region,
        },
      });
    }),
  );

  return router;
}
