import { Router } from 'express';
import { asyncHandler } from '../../../platform/http/asyncHandler';
import { principalOf, requirePermission } from '../../../platform/http/auth';
import { bodyOf, pageOf, requireString, uuidParam } from '../../../platform/http/validation';
import type { ChangeUserRole, ListUsers } from '../../application/userAdministration';

/** Администрирование пользователей: просмотр и назначение ролей. */
export function createUserRouter(useCases: { listUsers: ListUsers; changeUserRole: ChangeUserRole }): Router {
  const router = Router();
  router.use(requirePermission('users.manage'));

  router.get(
    '/',
    asyncHandler(async (req, res) => {
      res.json({ items: await useCases.listUsers.execute(principalOf(res), pageOf(req)) });
    }),
  );

  /** PUT /users/:userId/role { role: "customer" | "manager" | "support" | "admin" } */
  router.put(
    '/:userId/role',
    asyncHandler(async (req, res) => {
      const body = bodyOf(req);
      const user = await useCases.changeUserRole.execute(principalOf(res), {
        userId: uuidParam(req, 'userId'),
        role: requireString(body, 'role'),
      });
      res.json(user);
    }),
  );

  return router;
}
