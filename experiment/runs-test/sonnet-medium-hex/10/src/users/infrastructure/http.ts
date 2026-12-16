import { RequestHandler, Router } from 'express';
import { RegisterUser, LoginUser, CreateUserByAdmin } from '../application/useCases';
import { actorOf, wrap } from '../../shared/infrastructure/http';

export function usersRouter(register: RegisterUser, login: LoginUser, auth: RequestHandler, createByAdmin: CreateUserByAdmin): Router {
  const r = Router();
  r.post('/auth/register', wrap(async (req, res) => {
    // role is never taken from the request: public registration creates customers only
    res.status(201).json(await register.execute({ email: req.body?.email, password: req.body?.password }));
  }));
  r.post('/auth/login', wrap(async (req, res) => {
    res.json(await login.execute({ email: req.body?.email, password: req.body?.password }));
  }));
  r.post('/users', auth, wrap(async (req, res) => {
    res.status(201).json(await createByAdmin.execute(actorOf(res), { email: req.body?.email, password: req.body?.password, role: req.body?.role, region: req.body?.region }));
  }));
  return r;
}
