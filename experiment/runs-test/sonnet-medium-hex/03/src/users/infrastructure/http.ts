import { Router } from 'express';
import { RegisterUser, LoginUser } from '../application/useCases';
import { wrap } from '../../shared/infrastructure/http';

export function usersRouter(register: RegisterUser, login: LoginUser): Router {
  const r = Router();
  r.post('/auth/register', wrap(async (req, res) => {
    // role is never taken from the request: public registration creates customers only
    res.status(201).json(await register.execute({ email: req.body?.email, password: req.body?.password }));
  }));
  r.post('/auth/login', wrap(async (req, res) => {
    res.json(await login.execute({ email: req.body?.email, password: req.body?.password }));
  }));
  return r;
}
