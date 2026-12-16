import { Request, Response } from 'express';
import { currentActor } from '../../../../shared/presentation/http/auth';
import { requireString } from '../../../../shared/presentation/http/validate';
import { LoginUser, RegisterUser } from '../../application/use-cases/authentication';

/**
 * Adapter (HTTP): translates requests into use case calls.
 * No database access here — only input parsing and response mapping.
 */
export class UsersController {
  constructor(
    private readonly registerUser: RegisterUser,
    private readonly loginUser: LoginUser,
  ) {}

  register = async (req: Request, res: Response): Promise<void> => {
    const body = req.body as Record<string, unknown>;
    const output = await this.registerUser.execute({
      email: requireString(body, 'email', { max: 254 }),
      password: requireString(body, 'password', { min: 8, max: 200 }),
      region: requireString(body, 'region', { min: 2, max: 100 }),
    });
    res.status(201).json(output);
  };

  login = async (req: Request, res: Response): Promise<void> => {
    const body = req.body as Record<string, unknown>;
    const output = await this.loginUser.execute({
      email: requireString(body, 'email', { max: 254 }),
      password: requireString(body, 'password'),
    });
    res.status(200).json(output);
  };

  me = async (req: Request, res: Response): Promise<void> => {
    res.status(200).json({ actor: currentActor(req) });
  };
}
