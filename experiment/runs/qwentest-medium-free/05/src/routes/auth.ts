import { Router } from 'express';
import { pool } from '../db';
import { HttpError } from '../errors';
import { hashPassword, issueToken, ROLES, verifyPassword, type Role } from '../auth';
import { requireEmail, requireString } from '../validation';

export const authRouter = Router();

authRouter.post('/register', async (req, res) => {
  const email = requireEmail(req.body?.email);
  const password = requireString(req.body?.password, 'password');
  if (password.length < 6) {
    throw new HttpError(400, 'password must be at least 6 characters');
  }
  const role: Role = req.body?.role === undefined ? 'buyer' : req.body.role;
  if (!ROLES.includes(role)) {
    throw new HttpError(400, `role must be one of: ${ROLES.join(', ')}`);
  }
  const passwordHash = await hashPassword(password);
  const { rows } = await pool.query<{ id: number }>(
    'INSERT INTO users (email, password_hash, role) VALUES ($1, $2, $3) RETURNING id',
    [email, passwordHash, role]
  );
  const user = { id: rows[0].id, email, role };
  res.status(201).json({ user, token: issueToken(user.id) });
});

authRouter.post('/login', async (req, res) => {
  const email = requireEmail(req.body?.email);
  const password = requireString(req.body?.password, 'password');
  const { rows } = await pool.query<{
    id: number;
    email: string;
    role: Role;
    password_hash: string;
  }>('SELECT id, email, role, password_hash FROM users WHERE email = $1', [email]);
  const row = rows[0];
  if (!row || !(await verifyPassword(password, row.password_hash))) {
    throw new HttpError(401, 'invalid email or password');
  }
  const user = { id: row.id, email: row.email, role: row.role };
  res.json({ user, token: issueToken(user.id) });
});