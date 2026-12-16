import { RequestHandler, Router } from 'express';
import { asyncHandler, principalOf } from '../../../shared/http/http';
import { asObject, optionalString, requiredString } from '../../../shared/http/validation';
import { CreateStaffUser, GetCurrentUser, LoginUser, RegisterUser } from '../../application/useCases';

export interface UsersControllerDeps {
  registerUser: RegisterUser;
  loginUser: LoginUser;
  getCurrentUser: GetCurrentUser;
  createStaffUser: CreateStaffUser;
  auth: RequestHandler;
}

/** HTTP-адаптер контекста users: разбирает запрос, вызывает use case, формирует ответ. */
export function createUsersRouter(deps: UsersControllerDeps): Router {
  const router = Router();

  router.post(
    '/register',
    asyncHandler(async (req, res) => {
      const body = asObject(req.body);
      const user = await deps.registerUser.execute({
        email: requiredString(body, 'email'),
        name: requiredString(body, 'name'),
        password: requiredString(body, 'password'),
        region: optionalString(body, 'region'), // у покупателя необязателен
      });
      res.status(201).json(user);
    }),
  );

  router.post(
    '/login',
    asyncHandler(async (req, res) => {
      const body = asObject(req.body);
      const result = await deps.loginUser.execute({
        email: requiredString(body, 'email'),
        password: requiredString(body, 'password'),
      });
      res.json(result);
    }),
  );

  router.post(
    '/staff',
    deps.auth,
    asyncHandler(async (req, res) => {
      const body = asObject(req.body);
      const user = await deps.createStaffUser.execute(principalOf(res), {
        email: requiredString(body, 'email'),
        name: requiredString(body, 'name'),
        password: requiredString(body, 'password'),
        role: requiredString(body, 'role'),
        region: requiredString(body, 'region'),
      });
      res.status(201).json(user);
    }),
  );

  router.get(
    '/me',
    deps.auth,
    asyncHandler(async (_req, res) => {
      res.json(await deps.getCurrentUser.execute(principalOf(res)));
    }),
  );

  return router;
}
