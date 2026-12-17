import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { query } from '../db';
import { HttpError } from '../utils/http';
import { asyncHandler } from '../utils/asyncHandler';
import {
  authenticate,
  requireAuth,
  signToken,
  AuthUser,
} from '../middleware/auth';

export const authRouter = Router();

interface UserRow {
  id: number;
  email: string;
  name: string;
  role: 'buyer' | 'admin';
}

function toAuthUser(row: UserRow): AuthUser {
  return { id: Number(row.id), email: row.email, name: row.name, role: row.role };
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// POST /api/auth/register
authRouter.post(
  '/register',
  asyncHandler(async (req, res) => {
    const email = String(req.body?.email ?? '').trim().toLowerCase();
    const password = String(req.body?.password ?? '');
    const name = String(req.body?.name ?? '').trim();

    if (!EMAIL_RE.test(email)) throw new HttpError(400, 'Invalid email');
    if (password.length < 6)
      throw new HttpError(400, 'Password must be at least 6 characters');
    if (!name) throw new HttpError(400, 'Field "name" is required');

    const exists = await query('SELECT 1 FROM users WHERE email = $1', [email]);
    if (exists.rowCount) throw new HttpError(409, 'Email is already registered');

    const hash = await bcrypt.hash(password, 10);
    const inserted = await query(
      `INSERT INTO users (email, password_hash, name, role)
       VALUES ($1, $2, $3, 'buyer')
       RETURNING id, email, name, role`,
      [email, hash, name],
    );

    const user = toAuthUser(inserted.rows[0]);
    res.status(201).json({ user, token: signToken(user) });
  }),
);

// POST /api/auth/login
authRouter.post(
  '/login',
  asyncHandler(async (req, res) => {
    const email = String(req.body?.email ?? '').trim().toLowerCase();
    const password = String(req.body?.password ?? '');
    if (!email || !password) {
      throw new HttpError(400, 'Email and password are required');
    }

    const found = await query(
      'SELECT id, email, name, role, password_hash FROM users WHERE email = $1',
      [email],
    );
    const row = found.rows[0];
    if (!row || !(await bcrypt.compare(password, row.password_hash))) {
      throw new HttpError(401, 'Invalid email or password');
    }

    const user = toAuthUser(row);
    res.json({ user, token: signToken(user) });
  }),
);

// GET /api/auth/me
authRouter.get(
  '/me',
  requireAuth,
  (req, res) => {
    res.json({ user: req.user });
  },
);

// Used by other routers to attach the user if a token is present (optional auth).
export { authenticate };