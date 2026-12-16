import { RequestHandler, Router } from 'express';
import { actorOf } from '../../http/middleware';
import { ChangeUserRegion, ChangeUserRole, GetCurrentUser, LoginUser, RegisterUser } from '../application/use-cases';

export function usersRouter(deps: {
  register: RegisterUser;
  login: LoginUser;
  me: GetCurrentUser;
  changeRole: ChangeUserRole;
  changeRegion: ChangeUserRegion;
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

  r.patch('/users/:id/role', deps.auth, async (req, res) => {
    res.json(await deps.changeRole.execute(actorOf(res), String(req.params.id), req.body?.role));
  });

  r.patch('/users/:id/region', deps.auth, async (req, res) => {
    res.json(await deps.changeRegion.execute(actorOf(res), String(req.params.id), req.body?.region));
  });

  return r;
}
