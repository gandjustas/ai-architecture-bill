import { Router } from 'express';
import { pool } from '../db';
import { asyncHandler } from '../errors';
import { authenticate, currentUser, requireRole } from '../middleware/auth';
import { asId } from '../validate';

export const paymentsRouter = Router();

paymentsRouter.use(authenticate, requireRole('support', 'admin'));

paymentsRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const user = currentUser(req);
    const orderId =
      req.query.order_id !== undefined
        ? asId(req.query.order_id, 'order_id')
        : null;
    const { rows } = await pool.query(
      `SELECT p.* FROM payments p
       JOIN orders o ON o.id = p.order_id
       WHERE o.region = $1 AND ($2::int IS NULL OR p.order_id = $2)
       ORDER BY p.id DESC`,
      [user.region, orderId]
    );
    res.json({ payments: rows });
  })
);
