import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler';
import { HttpError } from '../lib/errors';
import { getString, requireBody } from '../lib/validate';
import { requireAuth, signToken } from '../middleware/auth';
import { loginUser, registerUser, getUserById } from './auth.service';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const authRouter = Router();

function requireEmail(obj: Record<string, unknown>): string {
  const email = getString(obj, 'email', { max: 255 });
  if (!EMAIL_RE.test(email)) {
    throw new HttpError(400, 'Некорректный email');
  }
  return email;
}

authRouter.post(
  '/register',
  asyncHandler(async (req, res) => {
    const body = requireBody(req.body);
    const email = requireEmail(body);
    const password = getString(body, 'password', { min: 8, max: 128 });
    const name = getString(body, 'name', { min: 1, max: 100 });

    const user = await registerUser(email, password, name);
    res.status(201).json({ user, token: signToken(user.id, user.role) });
  }),
);

authRouter.post(
  '/login',
  asyncHandler(async (req, res) => {
    const body = requireBody(req.body);
    const email = requireEmail(body);
    const password = getString(body, 'password', { min: 8, max: 128 });

    const user = await loginUser(email, password);
    res.json({ user, token: signToken(user.id, user.role) });
  }),
);

authRouter.get(
  '/me',
  requireAuth,
  asyncHandler(async (req, res) => {
    res.json(await getUserById(req.user!.id));
  }),
);
