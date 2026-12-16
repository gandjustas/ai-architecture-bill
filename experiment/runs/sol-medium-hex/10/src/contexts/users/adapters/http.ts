import { Router } from 'express';
import { bodyObject } from '../../../http/body.js';
import type { RegisterUser, UserSessions } from '../application/use-cases.js';

export function usersRouter(register: RegisterUser, sessions: UserSessions): Router {
  const router = Router();

  router.post('/register', async (request, response) => {
    const { email, password, region } = bodyObject(request.body);
    response.status(201).json(await register.execute(email, password, region));
  });

  router.post('/login', async (request, response) => {
    const { email, password } = bodyObject(request.body);
    response.json(await sessions.login(email, password));
  });

  return router;
}
