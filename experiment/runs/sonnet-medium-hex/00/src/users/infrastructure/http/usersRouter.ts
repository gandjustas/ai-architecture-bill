import { Router } from 'express';
import { asyncHandler, str } from '../../../shared/infrastructure/http/http';
import { LoginUser } from '../../application/use-cases/LoginUser';
import { RegisterUser } from '../../application/use-cases/RegisterUser';

export function createUsersRouter(uc: { register: RegisterUser; login: LoginUser }): Router {
  const r = Router();

  // Публичная регистрация создаёт только покупателей.
  r.post('/register', asyncHandler(async (req, res) => {
    const user = await uc.register.execute({
      email: str(req.body?.email, 'email'),
      password: str(req.body?.password, 'password'),
      role: 'customer',
    });
    res.status(201).json(user);
  }));

  r.post('/login', asyncHandler(async (req, res) => {
    res.json(await uc.login.execute({
      email: str(req.body?.email, 'email'),
      password: str(req.body?.password, 'password'),
    }));
  }));

  return r;
}
