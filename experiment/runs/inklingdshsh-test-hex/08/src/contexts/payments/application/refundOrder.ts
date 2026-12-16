import { PaymentError } from '../../../shared/errors.js';
import type { TransactionHandle } from '../../../shared/transaction.js';
import type { PaymentsRepository } from '../ports/paymentRepository.js';
import type { RefundsRepository } from '../ports/refundRepository.js';
import type { PaymentGateway } from '../ports/paymentGateway.js';
import type { PayPalGateway } from '../ports/paypalGateway.js';
import type { Payment } from '../domain/payment.js';
import type { Refund } from '../domain/refund.js';

export interface RefundOrderDeps {
  payments: PaymentsRepository;
  refunds: RefundsRepository;
  cardGateway: PaymentGateway;
  payPalGateway: PayPalGateway;
}

/**
 * Refunds every succeeded payment used to pay an order — through the same
 * provider that was used to pay. The refunds are recorded as refunds rows.
 *
 * All gateway calls happen first (no persistence): if a refund is declined,
 * the whole operation aborts and nothing is recorded — the cancel is then
 * refused as well.
 */
export class RefundOrder {
  constructor(private readonly deps: RefundOrderDeps) {}

  async execute(orderId: string, reason: string | null, exec?: TransactionHandle): Promise<Refund[]> {
    const paymentsList = await this.deps.payments.findByOrderId(orderId, exec);
    const succeeded = paymentsList.filter((p) => p.status === 'succeeded');
    if (succeeded.length === 0) return [];

    // Refund gateways first — a declined refund aborts everything, nothing is recorded.
    const refunded: Array<{ payment: Payment; providerRef: string | null }> = [];
    for (const payment of succeeded) {
      let providerRef: string | null;
      if (payment.method === 'card') {
        const refund = await this.deps.cardGateway.refund({
          amountKopecks: payment.amountKopecks,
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
          amountKopecks: payment.amountKopecks,
          currency: payment.currency,
        });
        if (!refund.success) {
          throw new PaymentError(refund.failureReason ?? 'paypal capture refund failed');
        }
        providerRef = refund.refundId ?? null;
      }
      refunded.push({ payment, providerRef });
    }

    const refunds: Refund[] = [];
    for (const { payment, providerRef } of refunded) {
      const refund = await this.deps.refunds.create(
        {
          orderId,
          paymentId: payment.id,
          method: payment.method,
          amountKopecks: payment.amountKopecks,
          currency: payment.currency,
          status: 'succeeded',
          providerRef,
          reason,
        },
        exec,
      );
      refunds.push(refund);
    }
    return refunds;
  }
}
