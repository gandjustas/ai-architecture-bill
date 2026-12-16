import { Router } from 'express';
import { asyncHandler } from '../../lib/asyncHandler';
import { HttpError } from '../../lib/errors';
import { parseId, parseQueryInt } from '../../lib/validate';
import {
  listPayments,
  PAYMENT_METHODS,
  PAYMENT_STATUSES,
  PaymentMethod,
  PaymentStatus,
} from './payment.service';

/**
 * Просмотр платежей. Доступно сотрудникам (manager, support, admin) —
 * подключается вместе с requireStaff в app.ts. Возвраты через этот роут
 * не выполняются: refund доступен только при отмене заказа (владельцем или
 * администратором), поддержка видит деньги, но не управляет ими.
 */
export const paymentsRouter = Router();

paymentsRouter.get(
  '/',
  asyncHandler(async (req, res) => {
    const method = validateEnum(req.query.method, PAYMENT_METHODS, 'method');
    const status = validateEnum(req.query.status, PAYMENT_STATUSES, 'status');
    const orderId =
      req.query.orderId === undefined ? undefined : parseId(req.query.orderId, 'orderId');
    const limit = parseQueryInt(req.query.limit, 'limit', { min: 1, max: 100, default: 20 });
    const offset = parseQueryInt(req.query.offset, 'offset', { min: 0, default: 0 });

    // Сотрудник видит платежи только по заказам своего региона.
    res.json(
      await listPayments({
        region: req.user!.region,
        orderId,
        method,
        status,
        limit,
        offset,
      }),
    );
  }),
);

function validateEnum<T extends string>(raw: unknown, allowed: readonly T[], name: string): T | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string' || !allowed.includes(raw as T)) {
    throw new HttpError(400, `Параметр "${name}" должен быть одним из: ${allowed.join(', ')}`);
  }
  return raw as T;
}
