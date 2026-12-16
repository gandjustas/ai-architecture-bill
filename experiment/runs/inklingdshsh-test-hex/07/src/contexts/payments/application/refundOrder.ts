import { ConflictError, PaymentError } from '../../../shared/errors.js';
import type { TransactionHandle } from '../../../shared/transaction.js';
import type { PaymentsRepository } from '../ports/paymentRepository.js';
import type { RefundsRepository } from '../ports/refundRepository.js';
import type { PaymentGateway } from '../ports/paymentGateway.js';
import type { PayPalGateway } from '../ports/paypalGateway.js';
import type { Refund } from '../domain/refund.js';

export interface RefundOrderDeps {
  payments: PaymentsRepository;
  refunds: RefundsRepository;
  cardGateway: PaymentGateway;
  payPalGateway: PayPalGateway;
}

/**
 * Refunds the succeeded payment used to pay an order — through the same
 * provider that was used to pay. The refund is recorded as a refunds row.
 */
export class RefundOrder {
  constructor(private readonly deps: RefundOrderDeps) {}

  async execute(orderId: string, reason: string | null, exec?: TransactionHandle): Promise<Refund> {
    const paymentsList = await this.deps.payments.findByOrderId(orderId, exec);
    const succeeded = [...paymentsList].reverse().find((p) => p.status === 'succeeded');
    if (!succeeded) {
      throw new ConflictError('order has no succeeded payment to refund');
    }

    let providerRef: string | null;
    if (succeeded.method === 'card') {
      const refund = await this.deps.cardGateway.refund({
        amountKopecks: succeeded.amountKopecks,
        currency: succeeded.currency,
        chargeRef: succeeded.providerRef ?? undefined,
      });
      if (!refund.success) {
        throw new PaymentError(refund.failureReason ?? 'card refund was declined');
      }
      providerRef = refund.providerRef ?? null;
    } else {
      const refund = await this.deps.payPalGateway.refundCapture({
        captureId: succeeded.providerRef ?? '',
        amountKopecks: succeeded.amountKopecks,
        currency: succeeded.currency,
      });
      if (!refund.success) {
        throw new PaymentError(refund.failureReason ?? 'paypal capture refund failed');
      }
      providerRef = refund.refundId ?? null;
    }

    return this.deps.refunds.create(
      {
        orderId,
        paymentId: succeeded.id,
        method: succeeded.method,
        amountKopecks: succeeded.amountKopecks,
        currency: succeeded.currency,
        status: 'succeeded',
        providerRef,
        reason,
      },
      exec,
    );
  }
}
