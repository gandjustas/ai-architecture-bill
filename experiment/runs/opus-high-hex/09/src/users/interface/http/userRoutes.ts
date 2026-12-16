import { Router } from 'express';
import { asyncHandler } from '../../../platform/http/asyncHandler';
import { principalOf, requirePermission } from '../../../platform/http/auth';
import { bodyOf, pageOf, requireString, uuidParam } from '../../../platform/http/validation';
import { ValidationError } from '../../../shared/domain/errors';
import type { ChangeUserRegion, ChangeUserRole, ListUsers } from '../../application/userAdministration';

/** Администрирование пользователей: просмотр, назначение ролей и регионов. */
export function createUserRouter(useCases: {
  listUsers: ListUsers;
  changeUserRole: ChangeUserRole;
  changeUserRegion: ChangeUserRegion;
}): Router {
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

  /** PUT /users/:userId/region { region: "RU-MOW" | null } — регион, в пределах которого сотрудник работает с заказами. */
  router.put(
    '/:userId/region',
    asyncHandler(async (req, res) => {
      const body = bodyOf(req);
      const raw = body.region;
      let region: string | null;
      if (raw === null) region = null;
      else if (typeof raw === 'string') region = raw;
      else throw new ValidationError('Field "region" must be a region code like RU-MOW or null', 'INVALID_REGION');
      const user = await useCases.changeUserRegion.execute(principalOf(res), {
        userId: uuidParam(req, 'userId'),
        region,
      });
      res.json(user);
    }),
  );

  return router;
}
