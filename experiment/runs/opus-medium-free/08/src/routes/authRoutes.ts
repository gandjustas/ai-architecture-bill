import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { pool } from '../db';
import { asyncHandler, conflict, unauthorized } from '../errors';
import { AuthedRequest, requireAuth, Role, signToken } from '../auth';

const router = Router();

const credentialsSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(8).max(128),
});

interface UserRow {
  id: number;
  email: string;
  password_hash: string;
  role: Role;
}

// Регистрация всегда создаёт покупателя. Администратор заводится при старте (см. bootstrap).
router.post(
  '/register',
  asyncHandler(async (req, res) => {
    const { email, password } = credentialsSchema.parse(req.body);
    const hash = await bcrypt.hash(password, 10);
    const result = await pool.query<UserRow>(
      `INSERT INTO users (email, password_hash, role) VALUES ($1, $2, 'customer')
       ON CONFLICT (email) DO NOTHING
       RETURNING id, email, role`,
      [email, hash],
    );
    const user = result.rows[0];
    if (!user) throw conflict('User with this email already exists');
    res.status(201).json({ user: { id: user.id, email: user.email, role: user.role }, token: signToken(user) });
  }),
);

router.post(
  '/login',
  asyncHandler(async (req, res) => {
    const { email, password } = credentialsSchema.parse(req.body);
    const result = await pool.query<UserRow>(
      'SELECT id, email, password_hash, role FROM users WHERE email = $1',
      [email],
    );
    const user = result.rows[0];
    const ok = user ? await bcrypt.compare(password, user.password_hash) : false;
    if (!user || !ok) throw unauthorized('Invalid email or password');
    res.json({ user: { id: user.id, email: user.email, role: user.role }, token: signToken(user) });
  }),
);

router.get('/me', requireAuth, (req, res) => {
  res.json({ user: (req as AuthedRequest).user });
});

export default router;
