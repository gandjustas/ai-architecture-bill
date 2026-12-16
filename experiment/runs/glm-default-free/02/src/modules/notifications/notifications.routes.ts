import { Router } from 'express';
import { asyncHandler } from '../../lib/asyncHandler';
import { parseQueryInt } from '../../lib/validate';
import { listNotifications } from './notification.service';

/** История уведомлений текущего пользователя. */
export const notificationsRouter = Router();

notificationsRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const limit = parseQueryInt(req.query.limit, 'limit', { min: 1, max: 100, default: 20 });
    const offset = parseQueryInt(req.query.offset, 'offset', { min: 0, default: 0 });
    res.json(await listNotifications(req.user!.id, limit, offset));
  }),
);
