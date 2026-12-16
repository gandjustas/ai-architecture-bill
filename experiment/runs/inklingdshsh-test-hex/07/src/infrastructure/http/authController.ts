import type { Request, Response } from 'express';
import type { RegisterUser } from '../../contexts/users/application/registerUser.js';
import type { LoginUser } from '../../contexts/users/application/loginUser.js';
import type { PublicUser } from '../../contexts/users/domain/user.js';

export interface AuthControllerDeps {
  registerUser: RegisterUser;
  loginUser: LoginUser;
}

export function createAuthController(deps: AuthControllerDeps) {
  return {
    async register(req: Request, res: Response): Promise<void> {
      const user = await deps.registerUser.execute(req.body ?? {});
      res.status(201).json({ user });
    },

    async login(req: Request, res: Response): Promise<void> {
      const { token, user } = await deps.loginUser.execute(req.body ?? {});
      res.status(200).json({ token, user });
    },

    me(req: Request, res: Response): void {
      res.json({ user: req.user as PublicUser });
    },
  };
}
