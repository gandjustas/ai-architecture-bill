import { Router, type RequestHandler } from 'express';
import { currentActor } from '../../shared/http/auth';
import type { ListMyNotifications } from '../application';

export interface NotificationsHttpDeps {
  listMyNotifications: ListMyNotifications;
  requireAuth: RequestHandler;
}

export function notificationsRouter(deps: NotificationsHttpDeps): Router {
  const router = Router();

  /** История уведомлений текущего пользователя. */
  router.get('/notifications', deps.requireAuth, async (_req, res) => {
    res.json(await deps.listMyNotifications.execute(currentActor(res)));
  });

  return router;
}
