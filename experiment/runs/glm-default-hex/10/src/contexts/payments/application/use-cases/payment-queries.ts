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
 * Payment visibility: support and admin see all payments for orders of THEIR
 * region (with optional order/buyer filters); everyone else — only their own.
 * Visibility does NOT grant refund rights: refunds are triggered only by
 * order cancellation.
 */
export class ListPayments {
  constructor(private readonly payments: PaymentRepository) {}

  async execute(actor: Actor, query: ListPaymentsQuery): Promise<PaymentDto[]> {
    const canSeeAll = actor.role === 'support' || actor.role === 'admin';
    if (!canSeeAll) {
      const payments = await this.payments.listByUser(actor.userId, query.limit, query.offset);
      return payments.map(toPaymentDto);
    }
    const payments = await this.payments.listForStaff(
      { region: actor.region, orderId: query.orderId, userId: query.userId },
      query.limit,
      query.offset,
    );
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
    const inRegion = payment.region === actor.region;
    if (payment.userId !== actor.userId && (!canSeeAll || !inRegion)) {
      throw new ForbiddenError('Access to this payment is denied');
    }
    return toPaymentDto(payment);
  }
}
