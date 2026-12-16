import { RequestHandler, Router } from 'express';
import { bodyOf, principalOf } from '../../../infrastructure/http/http-support';
import { CreateUser, LoginUser, RegisterUser } from '../../application/use-cases';

/** Driving adapter: HTTP controllers for the users context. */
export function createUsersRouter(
  useCases: { register: RegisterUser; login: LoginUser; createUser: CreateUser },
  authenticated: RequestHandler,
): Router {
  const router = Router();

  router.post('/auth/register', async (req, res) => {
    const body = bodyOf(req);
    const user = await useCases.register.execute({
      email: body.email,
      password: body.password,
      region: body.region,
    });
    res.status(201).json(user);
  });

  router.post('/auth/login', async (req, res) => {
    const body = bodyOf(req);
    const result = await useCases.login.execute({ email: body.email, password: body.password });
    res.status(200).json(result);
  });

  // staff accounts: only administrators create users with a role other than customer
  router.post('/users', authenticated, async (req, res) => {
    const body = bodyOf(req);
    const user = await useCases.createUser.execute(principalOf(res), {
      email: body.email,
      password: body.password,
      role: body.role,
      region: body.region,
    });
    res.status(201).json(user);
  });

  return router;
}
