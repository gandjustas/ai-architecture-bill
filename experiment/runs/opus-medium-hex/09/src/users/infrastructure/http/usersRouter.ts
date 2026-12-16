import { RequestHandler, Router } from 'express';
import { isRole, ROLES } from '../../../shared/domain/actor';
import { ValidationError } from '../../../shared/domain/errors';
import { parseRegion } from '../../../shared/domain/region';
import { actorOf, asyncHandler, requirePermission } from '../../../shared/infrastructure/http/http';
import { bodyOf, requireString } from '../../../shared/infrastructure/http/input';
import { CreateUserByAdmin, GetCurrentUser, LoginUser, RegisterCustomer } from '../../application/useCases';

export interface UsersHttpDeps {
  registerCustomer: RegisterCustomer;
  createUserByAdmin: CreateUserByAdmin;
  loginUser: LoginUser;
  getCurrentUser: GetCurrentUser;
  requireAuth: RequestHandler;
}

/** Входящий HTTP-адаптер контекста users: только разбор запроса и вызов use case. */
export function usersRouter(deps: UsersHttpDeps): Router {
  const router = Router();

  router.post(
    '/auth/register',
    asyncHandler(async (req, res) => {
      const body = bodyOf(req);
      const user = await deps.registerCustomer.execute({
        email: requireString(body, 'email'),
        password: requireString(body, 'password'),
        region: body.region === undefined ? null : parseRegion(body.region),
      });
      res.status(201).json(user);
    }),
  );

  router.post(
    '/auth/login',
    asyncHandler(async (req, res) => {
      const body = bodyOf(req);
      res.json(await deps.loginUser.execute(requireString(body, 'email'), requireString(body, 'password')));
    }),
  );

  router.get(
    '/auth/me',
    deps.requireAuth,
    asyncHandler(async (_req, res) => {
      res.json(await deps.getCurrentUser.execute(actorOf(res)));
    }),
  );

  router.post(
    '/users',
    deps.requireAuth,
    requirePermission('users.manage'),
    asyncHandler(async (req, res) => {
      const body = bodyOf(req);
      const role = body.role ?? 'customer';
      if (!isRole(role)) {
        throw new ValidationError(`Поле «role» должно быть одним из: ${ROLES.join(', ')}`);
      }
      const user = await deps.createUserByAdmin.execute(actorOf(res), {
        email: requireString(body, 'email'),
        password: requireString(body, 'password'),
        role,
        // Для сотрудника регион обязателен — это проверяет домен (User.register).
        region: body.region === undefined ? null : parseRegion(body.region),
      });
      res.status(201).json(user);
    }),
  );

  return router;
}
