import { RequestHandler, Router } from 'express';
import { actorOf } from '../../http/middleware';
import { GetCurrentUser, LoginUser, RegisterUser } from '../application/use-cases';

export function usersRouter(deps: {
  register: RegisterUser;
  login: LoginUser;
  me: GetCurrentUser;
  auth: RequestHandler;
}): Router {
  const r = Router();

  r.post('/auth/register', async (req, res) => {
    const user = await deps.register.execute({ email: req.body?.email, password: req.body?.password });
    res.status(201).json(user);
  });

  r.post('/auth/login', async (req, res) => {
    res.json(await deps.login.execute({ email: req.body?.email, password: req.body?.password }));
  });

  r.get('/auth/me', deps.auth, async (_req, res) => {
    res.json(await deps.me.execute(actorOf(res)));
  });

  return r;
}
