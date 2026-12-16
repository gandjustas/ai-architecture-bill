import { Router } from 'express';
import { LoginUser, RegisterUser } from '../application/usecases';

export function usersController(register: RegisterUser, login: LoginUser): Router {
  const router = Router();

  router.post('/register', async (req, res) => {
    const result = await register.execute(req.body ?? {});
    res.status(201).json(result);
  });

  router.post('/login', async (req, res) => {
    const result = await login.execute(req.body ?? {});
    res.status(200).json(result);
  });

  return router;
}
