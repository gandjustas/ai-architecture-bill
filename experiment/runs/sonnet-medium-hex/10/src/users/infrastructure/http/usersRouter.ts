import { RequestHandler, Router } from 'express';
import { Role } from '../../../shared/domain/ports';
import { actorOf, asyncHandler, str } from '../../../shared/infrastructure/http/http';
import { CreateStaffUser } from '../../application/use-cases/CreateStaffUser';
import { LoginUser } from '../../application/use-cases/LoginUser';
import { RegisterUser } from '../../application/use-cases/RegisterUser';

export function createUsersRouter(
  uc: { register: RegisterUser; login: LoginUser; createStaff: CreateStaffUser },
  auth: RequestHandler,
): Router {
  const r = Router();

  // Публичная регистрация создаёт только покупателей.
  r.post('/register', asyncHandler(async (req, res) => {
    const user = await uc.register.execute({
      email: str(req.body?.email, 'email'),
      password: str(req.body?.password, 'password'),
      role: 'customer',
      region: req.body?.region === undefined ? null : str(req.body.region, 'region'),
    });
    res.status(201).json(user);
  }));

  r.post('/login', asyncHandler(async (req, res) => {
    res.json(await uc.login.execute({
      email: str(req.body?.email, 'email'),
      password: str(req.body?.password, 'password'),
    }));
  }));

  // Создание сотрудников (manager/support/admin) - только администратор.
  r.post('/staff', auth, asyncHandler(async (req, res) => {
    res.status(201).json(await uc.createStaff.execute(actorOf(req), {
      email: str(req.body?.email, 'email'),
      password: str(req.body?.password, 'password'),
      role: str(req.body?.role, 'role') as Role,
      region: str(req.body?.region, 'region'),
    }));
  }));

  return r;
}
