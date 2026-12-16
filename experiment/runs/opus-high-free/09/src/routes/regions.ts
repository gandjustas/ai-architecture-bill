import { Router } from 'express';
import { pool } from '../db';
import { asyncHandler } from '../http';
import { listRegions } from '../regions';

/** Public list of delivery regions, for address forms. */
export const regionsRouter = Router();

regionsRouter.get(
  '/',
  asyncHandler(async (_req, res) => {
    res.json({ items: await listRegions(pool) });
  }),
);
