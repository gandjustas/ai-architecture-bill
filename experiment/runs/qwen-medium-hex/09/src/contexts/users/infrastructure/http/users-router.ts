import { RequestHandler, Router } from 'express';
import { parseRole } from '../../../../shared/domain/actor';
import { asyncHandler } from '../../../../shared/infrastructure/http/async-handler';
import { readBody, readString } from '../../../../shared/infrastructure/http/body';
import { ChangeUserRole } from '../../application/use-cases/change-user-role';
import { Login } from '../../application/use-cases/login';
import { RegisterUser } from '../../application/use-cases/register-user';

export interface UsersRouterDeps {
  registerUser: RegisterUser;
  login: Login;
  changeUserRole: ChangeUserRole;
  requireAuth: RequestHandler;
  requireAdmin: RequestHandler;
}

export function usersRouter(deps: UsersRouterDeps): Router {
  const router = Router();

  router.post(
    '/auth/register',
    asyncHandler(async (req, res) => {
      const body = readBody(req.body);
      const user = await deps.registerUser.execute({
        email: readString(body, 'email'),
        password: readString(body, 'password'),
        region: readString(body, 'region'),
      });
      res.status(201).json(user);
    })
  );

  router.post(
    '/auth/login',
    asyncHandler(async (req, res) => {
      const body = readBody(req.body);
      const result = await deps.login.execute({
        email: readString(body, 'email'),
        password: readString(body, 'password'),
      });
      res.json(result);
    })
  );

  router.patch(
    '/users/:id/role',
    deps.requireAuth,
    deps.requireAdmin,
    asyncHandler(async (req, res) => {
      const body = readBody(req.body);
      await deps.changeUserRole.execute({
        userId: req.params.id,
        role: parseRole(readString(body, 'role')),
      });
      res.status(204).end();
    })
  );

  return router;
}
