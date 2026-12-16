import { Router, type RequestHandler } from 'express';
import { currentActor, param } from '../../shared/http/auth';
import { Body } from '../../shared/http/body';
import type { ChangeUserRegion, ChangeUserRole, GetUser, ListUsers, LoginUser, RegisterUser } from '../application';

export interface UsersHttpDeps {
  registerUser: RegisterUser;
  loginUser: LoginUser;
  getUser: GetUser;
  listUsers: ListUsers;
  changeUserRole: ChangeUserRole;
  changeUserRegion: ChangeUserRegion;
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
      region: body.optionalString('region'),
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

  /** Управление пользователями — только администратор. */
  router.get('/users', deps.requireAuth, async (_req, res) => {
    res.json(await deps.listUsers.execute(currentActor(res)));
  });

  router.put('/users/:id/role', deps.requireAuth, async (req, res) => {
    const body = new Body(req.body);
    res.json(await deps.changeUserRole.execute(currentActor(res), param(req, 'id'), body.string('role')));
  });

  router.put('/users/:id/region', deps.requireAuth, async (req, res) => {
    const body = new Body(req.body);
    res.json(await deps.changeUserRegion.execute(currentActor(res), param(req, 'id'), body.string('region')));
  });

  return router;
}
