import { Router } from 'express';
import { bodyOf } from '../../../infrastructure/http/http-support';
import { LoginUser, RegisterUser } from '../../application/use-cases';

/** Driving adapter: HTTP controllers for the users context. */
export function createUsersRouter(useCases: { register: RegisterUser; login: LoginUser }): Router {
  const router = Router();

  router.post('/auth/register', async (req, res) => {
    const body = bodyOf(req);
    const user = await useCases.register.execute({ email: body.email, password: body.password });
    res.status(201).json(user);
  });

  router.post('/auth/login', async (req, res) => {
    const body = bodyOf(req);
    const result = await useCases.login.execute({ email: body.email, password: body.password });
    res.status(200).json(result);
  });

  return router;
}
