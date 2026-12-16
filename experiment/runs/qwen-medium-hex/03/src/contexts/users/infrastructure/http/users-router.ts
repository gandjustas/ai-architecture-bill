import { Router } from 'express';
import { asyncHandler } from '../../../../shared/infrastructure/http/async-handler';
import { readBody, readString } from '../../../../shared/infrastructure/http/body';
import { Login } from '../../application/use-cases/login';
import { RegisterUser } from '../../application/use-cases/register-user';

export function usersRouter(registerUser: RegisterUser, login: Login): Router {
  const router = Router();

  router.post(
    '/auth/register',
    asyncHandler(async (req, res) => {
      const body = readBody(req.body);
      const user = await registerUser.execute({
        email: readString(body, 'email'),
        password: readString(body, 'password'),
      });
      res.status(201).json(user);
    })
  );

  router.post(
    '/auth/login',
    asyncHandler(async (req, res) => {
      const body = readBody(req.body);
      const result = await login.execute({
        email: readString(body, 'email'),
        password: readString(body, 'password'),
      });
      res.json(result);
    })
  );

  return router;
}
