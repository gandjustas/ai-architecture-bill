import { Router } from 'express';
import { z } from 'zod';
import { AuthUser, hashPassword, signToken, verifyPassword } from '../auth';
import { isUniqueViolation, pool } from '../db';
import { AppError, conflict } from '../errors';
import { asyncHandler, parse } from '../http';
import { authenticate, currentUser } from '../middleware/auth';
import { permissionsOf } from '../permissions';

const email = z.string().trim().toLowerCase().email().max(254);

const registerSchema = z.object({
  email,
  password: z
    .string()
    .min(8, 'Password must be at least 8 characters')
    // bcrypt only uses the first 72 bytes of the input.
    .refine((p) => Buffer.byteLength(p, 'utf8') <= 72, 'Password must be at most 72 bytes'),
});

const loginSchema = z.object({
  email,
  password: z.string().min(1).max(1024),
});

export const authRouter = Router();

// Self-registration always creates a customer; admins are created via `npm run create-admin`.
authRouter.post(
  '/register',
  asyncHandler(async (req, res) => {
    const body = parse(registerSchema, req.body);
    const passwordHash = await hashPassword(body.password);
    try {
      const { rows } = await pool.query<AuthUser>(
        `INSERT INTO users (email, password_hash, role)
         VALUES ($1, $2, 'customer')
         RETURNING id, email, role`,
        [body.email, passwordHash],
      );
      const user = rows[0];
      res.status(201).json({ token: signToken(user), user });
    } catch (err) {
      if (isUniqueViolation(err)) throw conflict('email_taken', 'Email is already registered');
      throw err;
    }
  }),
);

authRouter.post(
  '/login',
  asyncHandler(async (req, res) => {
    const body = parse(loginSchema, req.body);
    const { rows } = await pool.query<AuthUser & { passwordHash: string }>(
      'SELECT id, email, role, password_hash AS "passwordHash" FROM users WHERE email = $1',
      [body.email],
    );
    const row = rows[0];
    const ok = await verifyPassword(body.password, row?.passwordHash);
    if (!row || !ok) {
      throw new AppError(401, 'invalid_credentials', 'Invalid email or password');
    }
    const user: AuthUser = { id: row.id, email: row.email, role: row.role };
    res.json({ token: signToken(user), user });
  }),
);

authRouter.get('/me', authenticate, (req, res) => {
  const user = currentUser(req);
  res.json({ user, permissions: permissionsOf(user.role) });
});
