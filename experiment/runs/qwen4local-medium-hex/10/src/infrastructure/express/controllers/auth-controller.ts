import { Request, Response } from 'express';
import { RegisterUser } from '../../../contexts/users/application/use-cases/register-user';
import { LoginUser } from '../../../contexts/users/application/use-cases/login-user';
import { GetProfile } from '../../../contexts/users/application/use-cases/get-profile';
import { User, Role } from '../../../contexts/users/domain/user';

/**
 * HTTP-контроллер users.
 * Только извлечение данных запроса и вызов use cases; к БД не обращается.
 */

function publicUser(user: User) {
  return { id: user.id, email: user.email, name: user.name, role: user.role, region: user.region };
}

export interface AuthControllerDeps {
  registerUser: RegisterUser;
  loginUser: LoginUser;
  getProfile: GetProfile;
}

export function createAuthController(deps: AuthControllerDeps) {
  return {
    async register(req: Request, res: Response): Promise<void> {
      const { email, password, name, region } = req.body ?? {};
      const result = await deps.registerUser.execute({ email, password, name, region: String(region ?? '') });
      res.status(201).json({ token: result.token, user: publicUser(result.user) });
    },

    async login(req: Request, res: Response): Promise<void> {
      const { email, password } = req.body ?? {};
      const result = await deps.loginUser.execute({ email, password });
      res.json({ token: result.token, user: publicUser(result.user) });
    },

    async me(req: Request, res: Response): Promise<void> {
      // req.user гарантирован middleware requireAuth.
      const userId = req.user!.id as string;
      const user = await deps.getProfile.execute(userId);
      res.json({ user: publicUser(user) });
    },
  };
}

// Реэкспорт типа для использования в других контроллерах.
export type { Role };
