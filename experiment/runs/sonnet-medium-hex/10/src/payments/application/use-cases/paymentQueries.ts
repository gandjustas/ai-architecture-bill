import { ForbiddenError, ValidationError } from '../../../shared/domain/errors';
import { Currency } from '../../../shared/domain/currency';
import { Actor } from '../../../shared/domain/ports';
import { canRefund, canViewAllPayments, isRegionalSupport } from '../../domain/policy';
import { PaymentMethod } from '../../domain/Payment';
import { PaymentRepository } from '../ports/ports';
import { RefundOrderPayment } from './RefundOrderPayment';

export interface PaymentView {
  id: string; orderId: string; userId: string; amountKopecks: number; currency: Currency;
  method: PaymentMethod; status: string; payerRef: string; failureReason: string | null; createdAt: string;
}

/** Покупатель видит свои платежи, поддержка - платежи заказов своего региона, администратор - все. */
export class ListPayments {
  constructor(private payments: PaymentRepository) {}

  async execute(actor: Actor): Promise<PaymentView[]> {
    const list = canViewAllPayments(actor)
      ? await this.payments.findAll()
      : isRegionalSupport(actor)
        ? await this.payments.findForSupport(actor.userId, actor.region as string)
        : await this.payments.findByUser(actor.userId);
    return list.map(p => ({
      id: p.id, orderId: p.orderId, userId: p.userId, amountKopecks: p.amountKopecks, currency: p.currency,
      method: p.method, status: p.status, payerRef: p.payerRef, failureReason: p.failureReason,
      createdAt: p.createdAt.toISOString(),
    }));
  }
}

/** Ручной возврат платежа по заказу - только администратор. */
export class RefundPaymentManually {
  constructor(private refund: RefundOrderPayment) {}

  async execute(actor: Actor, orderId: string, reason: string): Promise<void> {
    if (!reason?.trim()) throw new ValidationError('Укажите причину возврата');
    if (!canRefund(actor)) throw new ForbiddenError('Возврат доступен только администратору');
    await this.refund.execute(orderId, reason.trim());
  }
}
