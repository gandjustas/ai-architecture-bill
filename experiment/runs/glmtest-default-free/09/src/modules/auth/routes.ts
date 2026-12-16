import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../../middleware/auth';
import { parse } from '../../middleware/validate';
import { getUserById, loginUser, registerUser } from './service';
import { notFound } from '../../errors';
import type { Role } from '../../types';

const registerSchema = z.object({
  email: z.string().trim().toLowerCase().email('email must be a valid email address'),
  password: z.string().min(6, 'password must be at least 6 characters long'),
  role: z.enum(['customer', 'manager', 'support', 'admin']).optional(),
  region: z.string().trim().toLowerCase().min(1, 'region is required').max(100),
});

const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email('email must be a valid email address'),
  password: z.string().min(1, 'password is required'),
});

function validateRole(role: unknown): Role {
  if (role === 'admin' || role === 'manager' || role === 'support') {
    return role;
  }
  return 'customer';
}

export const authRouter = Router();

authRouter.post('/register', async (req, res) => {
  const body = parse(registerSchema, req.body);
  const { user, token } = await registerUser(body.email, body.password, validateRole(body.role), body.region);
  res.status(201).json({ token, user });
});

authRouter.post('/login', async (req, res) => {
  const body = parse(loginSchema, req.body);
  const { user, token } = await loginUser(body.email, body.password);
  res.status(200).json({ token, user });
});

authRouter.get('/me', requireAuth, async (req, res) => {
  const user = await getUserById(req.user!.id);
  if (!user) {
    throw notFound('User not found');
  }
  res.status(200).json({ user });
});
