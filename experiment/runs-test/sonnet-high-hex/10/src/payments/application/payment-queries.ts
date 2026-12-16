import { forbiddenError, notFoundError } from '../../shared/kernel/errors';
import { Currency } from '../../shared/kernel/money';
import { Principal } from '../../shared/kernel/principal';
import { canViewPayment, canViewPayments } from '../domain/access-policy';
import { Payment } from '../domain/payment';
import { Refund } from '../domain/refund';
import { PaymentRepository, RefundRepository } from './ports';

export interface RefundView {
  readonly id: string;
  readonly amountKopecks: number;
  readonly currency: Currency;
  readonly status: 'succeeded' | 'failed';
  readonly failureReason: string | null;
  /** Why the money was returned (the cancellation reason). */
  readonly reason: string | null;
  readonly createdAt: string;
}

/** Read model for staff. Never contains the card number, only its last four digits. */
export interface PaymentView {
  readonly id: string;
  readonly orderId: string;
  readonly method: 'card' | 'paypal';
  readonly status: 'approved' | 'declined';
  readonly amountKopecks: number;
  readonly currency: Currency;
  readonly cardLast4: string | null;
  readonly payerEmail: string | null;
  readonly declineReason: string | null;
  /** The delivery region of the paid order. */
  readonly region: string | null;
  readonly createdAt: string;
  readonly refunds: RefundView[];
}

function assertCanViewPayments(principal: Principal): void {
  if (!canViewPayments(principal.role)) {
    throw forbiddenError('forbidden', 'Your role cannot access payments');
  }
}

const toRefundView = (refund: Refund): RefundView => ({
  id: refund.id,
  amountKopecks: refund.amountKopecks,
  currency: refund.currency,
  status: refund.status,
  failureReason: refund.failureReason,
  reason: refund.reason,
  createdAt: refund.createdAt.toISOString(),
});

function toPaymentView(payment: Payment, refunds: Refund[]): PaymentView {
  return {
    id: payment.id,
    orderId: payment.orderId,
    method: payment.method,
    status: payment.status,
    amountKopecks: payment.amountKopecks,
    currency: payment.currency,
    cardLast4: payment.cardLast4,
    payerEmail: payment.payerEmail,
    declineReason: payment.declineReason,
    region: payment.region,
    createdAt: payment.createdAt.toISOString(),
    refunds: refunds.filter((r) => r.paymentId === payment.id).map(toRefundView),
  };
}

export class ListPayments {
  constructor(private readonly deps: { payments: PaymentRepository; refunds: RefundRepository }) {}

  async execute(principal: Principal, filter: { orderId?: string } = {}): Promise<PaymentView[]> {
    assertCanViewPayments(principal);
    let payments: Payment[];
    if (principal.role === 'admin') {
      payments = await this.deps.payments.findAll(filter);
    } else if (principal.region) {
      // support: only the payments of orders delivered to their own region
      payments = await this.deps.payments.findAll({ ...filter, region: principal.region });
    } else {
      payments = [];
    }
    const refunds = await this.deps.refunds.findByPaymentIds(payments.map((p) => p.id));
    return payments.map((payment) => toPaymentView(payment, refunds));
  }
}

export class GetPayment {
  constructor(private readonly deps: { payments: PaymentRepository; refunds: RefundRepository }) {}

  async execute(principal: Principal, paymentId: string): Promise<PaymentView> {
    assertCanViewPayments(principal);
    const payment = await this.deps.payments.findById(paymentId);
    if (!payment || !canViewPayment(principal, payment)) {
      throw notFoundError('payment_not_found', 'Payment not found');
    }
    return toPaymentView(payment, await this.deps.refunds.findByPaymentIds([payment.id]));
  }
}
