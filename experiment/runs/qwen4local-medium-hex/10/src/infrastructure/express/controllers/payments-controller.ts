import { Request, Response } from 'express';
import { ListPayments } from '../../../contexts/payments/application/use-cases/list-payments';
import { Payment } from '../../../contexts/payments/domain/payment';

/**
 * HTTP-контроллер payments.
 * Доступ только на чтение (роль проверяется маршрутом): поддержка и администратор
 * видят платежи, но возврат через этот контроллер невозможен.
 */

function paymentDto(payment: Payment) {
  return {
    id: payment.id,
    orderId: payment.orderId,
    amountKopecks: payment.amountKopecks,
    currency: payment.currency,
    region: payment.region,
    method: payment.method,
    status: payment.status,
    cardLast4: payment.cardLast4,
    paypalEmail: payment.paypalEmail,
    createdAt: payment.createdAt,
  };
}

export interface PaymentsControllerDeps {
  listPayments: ListPayments;
}

export function createPaymentsController(deps: PaymentsControllerDeps) {
  return {
    async list(req: Request, res: Response): Promise<void> {
      // Поддержка и администратор видят платежи только по заказам своего региона.
      const payments = await deps.listPayments.execute(req.user!.region);
      res.json({ payments: payments.map(paymentDto) });
    },
  };
}
