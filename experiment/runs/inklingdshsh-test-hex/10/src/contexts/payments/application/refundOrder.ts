import { ValidationError, PaymentError } from '../../../shared/errors.js';
import type { TransactionHandle } from '../../../shared/transaction.js';
import type { PaymentsRepository } from '../ports/paymentRepository.js';
import type { RefundsRepository } from '../ports/refundRepository.js';
import type { PaymentGateway } from '../ports/paymentGateway.js';
import type { PayPalGateway } from '../ports/paypalGateway.js';
import type { Payment } from '../domain/payment.js';
import type { Refund, RefundItem } from '../domain/refund.js';

export interface RefundOrderDeps {
  payments: PaymentsRepository;
  refunds: RefundsRepository;
  cardGateway: PaymentGateway;
  payPalGateway: PayPalGateway;
}

interface RemainingPayment {
  payment: Payment;
  /** Amount not refunded yet for this payment (its full amount minus prior refunds). */
  remainingAmount: number;
}

/**
 * Refunds done by the payments context — through the same providers that were
 * used to pay. Rows are recorded in the refunds table; the refunds never touch
 * stock themselves (return-to-stock is the orders context's job).
 *
 * All gateway calls happen first (no persistence): if a refund is declined,
 * the whole operation aborts and nothing is recorded.
 */
export class RefundOrder {
  constructor(private readonly deps: RefundOrderDeps) {}

  /** Refund every remaining payment of the order — the cancellation path. */
  async execute(orderId: string, items: RefundItem[], reason: string | null, exec?: TransactionHandle): Promise<Refund[]> {
    return this.refund(orderId, items, null, reason, exec);
  }

  /** Refund a single partial amount for the given items, spread across the
   *  remaining payments (earliest first). */
  async executePartial(orderId: string, items: RefundItem[], amountKopecks: number, reason: string | null, exec?: TransactionHandle): Promise<Refund[]> {
    if (!Number.isInteger(amountKopecks) || amountKopecks <= 0) {
      throw new ValidationError('refund amount must be a positive integer');
    }
    return this.refund(orderId, items, amountKopecks, reason, exec);
  }

  /** All refunds recorded for the order. */
  async findByOrderId(orderId: string, exec?: TransactionHandle): Promise<Refund[]> {
    return this.deps.refunds.findByOrderId(orderId, exec);
  }

  private async refund(orderId: string, items: RefundItem[], amountKopecks: number | null, reason: string | null, exec?: TransactionHandle): Promise<Refund[]> {
    const paymentsList = await this.deps.payments.findByOrderId(orderId, exec);
    const succeeded = paymentsList.filter((p) => p.status === 'succeeded');
    const refunds = await this.deps.refunds.findByOrderId(orderId, exec);

    const refundedByPayment = new Map<string, number>();
    for (const r of refunds) {
      refundedByPayment.set(r.paymentId, (refundedByPayment.get(r.paymentId) ?? 0) + r.amountKopecks);
    }

    const remaining: RemainingPayment[] = [];
    for (const payment of succeeded) {
      const left = payment.amountKopecks - (refundedByPayment.get(payment.id) ?? 0);
      if (left > 0) {
        remaining.push({ payment, remainingAmount: left });
      }
    }
    if (remaining.length === 0) return [];

    const totalRemaining = remaining.reduce((sum, r) => sum + r.remainingAmount, 0);
    const amount = amountKopecks === null ? totalRemaining : amountKopecks;
    if (amount > totalRemaining) {
      throw new ValidationError(`refund exceeds the remaining refundable balance of ${totalRemaining} minor units`);
    }

    // Spread the amount across the remaining payments — earliest first.
    const allocations: Array<{ payment: Payment; amount: number }> = [];
    let left = amount;
    for (const { payment, remainingAmount } of remaining) {
      if (left <= 0) break;
      const allocated = Math.min(remainingAmount, left);
      allocations.push({ payment, amount: allocated });
      left -= allocated;
    }

    // Refund gateways first — a declined refund aborts everything, nothing is recorded.
    const prepared: Array<{ payment: Payment; amount: number; providerRef: string | null }> = [];
    for (const { payment, amount: allocated } of allocations) {
      let providerRef: string | null;
      if (payment.method === 'card') {
        const refund = await this.deps.cardGateway.refund({
          amountKopecks: allocated,
          currency: payment.currency,
          chargeRef: payment.providerRef ?? undefined,
        });
        if (!refund.success) {
          throw new PaymentError(refund.failureReason ?? 'card refund was declined');
        }
        providerRef = refund.providerRef ?? null;
      } else {
        const refund = await this.deps.payPalGateway.refundCapture({
          captureId: payment.providerRef ?? '',
          amountKopecks: allocated,
          currency: payment.currency,
        });
        if (!refund.success) {
          throw new PaymentError(refund.failureReason ?? 'paypal capture refund failed');
        }
        providerRef = refund.refundId ?? null;
      }
      prepared.push({ payment, amount: allocated, providerRef });
    }

    const created: Refund[] = [];
    for (const { payment, amount: allocated, providerRef } of prepared) {
      const refund = await this.deps.refunds.create(
        {
          orderId,
          paymentId: payment.id,
          method: payment.method,
          amountKopecks: allocated,
          currency: payment.currency,
          status: 'succeeded',
          providerRef,
          reason,
          items,
        },
        exec,
      );
      created.push(refund);
    }
    return created;
  }
}
