import { RequestHandler, Router } from 'express';
import { asyncHandler } from '../../../../shared/presentation/http/async-handler';
import { UsersController } from './users-controller';

export function buildUsersRoutes(deps: {
  controller: UsersController;
  requireAuth: RequestHandler;
}): Router {
  const router = Router();
  router.post('/auth/register', asyncHandler(deps.controller.register));
  router.post('/auth/login', asyncHandler(deps.controller.login));
  router.get('/auth/me', deps.requireAuth, asyncHandler(deps.controller.me));
  return router;
}
