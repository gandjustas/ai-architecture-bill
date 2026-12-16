import { Actor } from '../../../../shared/domain/actor';
import { ForbiddenError, NotFoundError } from '../../../../shared/domain/errors';
import { PaymentRepository } from '../../domain/payment-repository';
import { PaymentDto, toPaymentDto } from '../dto';

export interface ListPaymentsQuery {
  limit: number;
  offset: number;
  /** Staff-only filters (support/admin); ignored for other roles. */
  orderId?: string;
  userId?: string;
}

/**
 * Payment visibility: support and admin see all payments (with optional
 * filters); everyone else — only their own. Note that visibility does NOT
 * grant refund rights: refunds are triggered only by order cancellation
 * (owner or admin).
 */
export class ListPayments {
  constructor(private readonly payments: PaymentRepository) {}

  async execute(actor: Actor, query: ListPaymentsQuery): Promise<PaymentDto[]> {
    const canSeeAll = actor.role === 'support' || actor.role === 'admin';
    if (!canSeeAll) {
      const payments = await this.payments.listByUser(actor.userId, query.limit, query.offset);
      return payments.map(toPaymentDto);
    }
    const payments = query.orderId
      ? await this.payments.listByOrder(query.orderId, query.limit, query.offset)
      : query.userId
        ? await this.payments.listByUser(query.userId, query.limit, query.offset)
        : await this.payments.listAll(query.limit, query.offset);
    return payments.map(toPaymentDto);
  }
}

export class GetPayment {
  constructor(private readonly payments: PaymentRepository) {}

  async execute(actor: Actor, paymentId: string): Promise<PaymentDto> {
    const payment = await this.payments.findById(paymentId);
    if (!payment) {
      throw new NotFoundError('Payment not found');
    }
    const canSeeAll = actor.role === 'support' || actor.role === 'admin';
    if (payment.userId !== actor.userId && !canSeeAll) {
      throw new ForbiddenError('Access to this payment is denied');
    }
    return toPaymentDto(payment);
  }
}
