import { Router } from 'express';
import { hash, compare } from 'bcryptjs';
import { pool } from '../db';
import { ApiError, asyncHandler } from '../errors';
import { signToken } from '../middleware/auth';
import { UserRow } from '../types';
import { asEmail, asPassword, asString } from '../validate';

export const authRouter = Router();

function publicUser(user: UserRow) {
  return { id: user.id, email: user.email, role: user.role, region: user.region };
}

authRouter.post(
  '/register',
  asyncHandler(async (req, res) => {
    const email = asEmail(req.body?.email);
    const password = asPassword(req.body?.password);
    const region =
      req.body?.region === undefined ? null : asString(req.body.region, 'region');
    const passwordHash = await hash(password, 10);
    const { rows } = await pool.query<UserRow>(
      `INSERT INTO users (email, password_hash, role, region)
       VALUES ($1, $2, 'customer', $3)
       RETURNING *`,
      [email, passwordHash, region]
    );
    const user = rows[0];
    res.status(201).json({
      user: publicUser(user),
      token: signToken({ id: user.id, role: user.role, region: user.region }),
    });
  })
);

authRouter.post(
  '/login',
  asyncHandler(async (req, res) => {
    const email = asEmail(req.body?.email);
    const password = asPassword(req.body?.password);
    const { rows } = await pool.query<UserRow>(
      'SELECT * FROM users WHERE email = $1',
      [email]
    );
    const user = rows[0];
    if (!user || !(await compare(password, user.password_hash))) {
      throw new ApiError(401, 'Неверный email или пароль');
    }
    res.json({
      user: publicUser(user),
      token: signToken({ id: user.id, role: user.role, region: user.region }),
    });
  })
);
