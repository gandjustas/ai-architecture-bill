import { Router } from 'express';
import { requireAuth } from '../../middleware/auth';
import { listNotifications } from './service';

export const notificationRouter = Router();

notificationRouter.use(requireAuth);

notificationRouter.get('/', async (req, res) => {
  const notifications = await listNotifications(req.user!);
  res.status(200).json(notifications);
});
