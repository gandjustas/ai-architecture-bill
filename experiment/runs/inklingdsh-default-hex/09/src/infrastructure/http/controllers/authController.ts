import { Request, Response } from 'express';
import { RegisterUserUseCase } from '../../../application/users/registerUser';
import { LoginUserUseCase } from '../../../application/users/loginUser';
import { handle } from '../handle';

export class AuthController {
  constructor(
    private readonly registerUser: RegisterUserUseCase,
    private readonly loginUser: LoginUserUseCase,
  ) {}

  register = handle(async (req: Request, res: Response) => {
    const result = await this.registerUser.execute({ email: req.body?.email, password: req.body?.password, region: req.body?.region });
    res.status(201).json(result);
  });

  login = handle(async (req: Request, res: Response) => {
    const result = await this.loginUser.execute({ email: req.body?.email, password: req.body?.password });
    res.json(result);
  });
}
