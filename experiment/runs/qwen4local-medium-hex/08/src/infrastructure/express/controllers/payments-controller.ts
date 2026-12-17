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
    async list(_req: Request, res: Response): Promise<void> {
      const payments = await deps.listPayments.execute();
      res.json({ payments: payments.map(paymentDto) });
    },
  };
}
