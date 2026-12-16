import { Router } from 'express';
import { asyncHandler } from '../utils/asyncHandler';
import { authenticate, signToken } from '../middleware/auth';
import { createUser, login } from '../services/authService';

export const authRouter = Router();

authRouter.post('/register', asyncHandler(async (req, res) => {
  const { email, password, region } = req.body ?? {};
  // Public registration always creates a customer account. Admin accounts
  // are created by an existing admin via POST /api/admin/users.
  const user = await createUser({ email, password, region, role: 'customer' });
  const token = signToken({ id: user.id, email: user.email, role: user.role, region: user.region });
  res.status(201).json({ user, token });
}));

authRouter.post('/login', asyncHandler(async (req, res) => {
  const { email, password } = req.body ?? {};
  const { user, token } = await login({ email, password });
  res.json({ user, token });
}));

authRouter.get('/me', authenticate, asyncHandler(async (req, res) => {
  res.json({ user: req.user });
}));
