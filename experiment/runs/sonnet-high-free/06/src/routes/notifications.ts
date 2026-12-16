import { Router } from 'express';
import { authenticate, currentUser } from '../auth';
import { asyncHandler } from '../errors';
import { listNotifications } from '../services/notifications';
import { pagination } from './common';

export const notificationsRouter = Router();

/** Уведомления текущего пользователя (в том числе о возвратах). */
notificationsRouter.get(
  '/',
  authenticate,
  asyncHandler(async (req, res) => {
    const { limit, offset } = pagination.parse(req.query);
    res.json({ items: await listNotifications(currentUser(req).id, limit, offset), limit, offset });
  }),
);
