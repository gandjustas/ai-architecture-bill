import { Router } from 'express';
import { pool } from '../db';
import { asyncHandler } from '../errors';
import { authenticate, requireRole } from '../middleware/auth';
import { asId } from '../validate';

export const paymentsRouter = Router();

paymentsRouter.use(authenticate, requireRole('support', 'admin'));

paymentsRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const orderId =
      req.query.order_id !== undefined
        ? asId(req.query.order_id, 'order_id')
        : null;
    const { rows } =
      orderId === null
        ? await pool.query('SELECT * FROM payments ORDER BY id DESC')
        : await pool.query(
            'SELECT * FROM payments WHERE order_id = $1 ORDER BY id DESC',
            [orderId]
          );
    res.json({ payments: rows });
  })
);
