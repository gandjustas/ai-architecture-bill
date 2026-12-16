import { Router } from 'express';
import { pool } from '../db';
import { asyncHandler } from '../errors';

/** Справочник регионов (публичный): коды используются в адресе доставки. */
const router = Router();

router.get(
  '/',
  asyncHandler(async (_req, res) => {
    const result = await pool.query('SELECT code, name FROM regions ORDER BY code');
    res.json({ items: result.rows });
  }),
);

export default router;
