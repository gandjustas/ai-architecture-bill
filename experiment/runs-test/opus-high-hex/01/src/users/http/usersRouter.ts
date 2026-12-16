import { Router, type RequestHandler } from 'express';
import { currentActor } from '../../shared/http/auth';
import { Body } from '../../shared/http/body';
import type { GetUser, LoginUser, RegisterUser } from '../application';

export interface UsersHttpDeps {
  registerUser: RegisterUser;
  loginUser: LoginUser;
  getUser: GetUser;
  requireAuth: RequestHandler;
}

export function usersRouter(deps: UsersHttpDeps): Router {
  const router = Router();

  router.post('/auth/register', async (req, res) => {
    const body = new Body(req.body);
    const email = body.string('email');
    const user = await deps.registerUser.execute({
      email,
      password: body.string('password'),
      name: body.optionalString('name') ?? email.split('@')[0] ?? 'Customer',
    });
    res.status(201).json(user);
  });

  router.post('/auth/login', async (req, res) => {
    const body = new Body(req.body);
    res.json(await deps.loginUser.execute({ email: body.string('email'), password: body.string('password') }));
  });

  router.get('/auth/me', deps.requireAuth, async (_req, res) => {
    res.json(await deps.getUser.execute(currentActor(res).userId));
  });

  return router;
}
