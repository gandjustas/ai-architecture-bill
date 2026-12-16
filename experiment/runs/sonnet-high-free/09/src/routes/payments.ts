import { Router } from 'express';
import { z } from 'zod';
import { authenticate, currentUser, requirePermission } from '../auth';
import { asyncHandler } from '../errors';
import { getPayment, listPayments } from '../services/payments';
import { idParam, pagination } from './common';

export const paymentsRouter = Router();

// Платежи видят: покупатель — по своим заказам, поддержка и администратор — по заказам СВОЕГО региона
// доставки (чужой регион — 404, у сотрудника без региона платежей нет).
// Менеджеру платежи недоступны. Эндпоинты только для чтения: возврат делается отменой заказа
// (POST /api/orders/:id/cancel), которая поддержке и менеджеру недоступна.
paymentsRouter.use(authenticate, requirePermission('payments:read_own', 'payments:read_all'));

const listQuery = pagination.extend({
  orderId: idParam.optional(),
  userId: idParam.optional(), // фильтр по владельцу заказа; для покупателя игнорируется
  status: z.enum(['succeeded', 'failed']).optional(),
  method: z.enum(['card', 'paypal']).optional(),
});

paymentsRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    res.json(await listPayments(currentUser(req), listQuery.parse(req.query)));
  }),
);

paymentsRouter.get(
  '/:id',
  asyncHandler(async (req, res) => {
    res.json(await getPayment(currentUser(req), idParam.parse(req.params.id)));
  }),
);
