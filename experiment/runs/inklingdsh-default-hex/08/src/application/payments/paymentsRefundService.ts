import { randomUUID } from 'crypto';
import { createRefund, markRefundFailed, markRefundSucceeded } from '../../domain/payments/refund';
import { RefundRepository } from '../../domain/payments/refundRepository';
import { PaymentRepository } from '../../domain/payments/paymentRepository';
import { PaymentGateway } from '../../domain/payments/paymentGateway';
import { PayPalGateway } from '../../domain/payments/paypalGateway';
import { PaymentDeclinedError, ValidationError } from '../../domain/shared/errors';
import { RefundOrderRequest, RefundResult, RefundService } from '../orders/ports/refundService';

/**
 * Payments-context implementation of the orders context's RefundService port.
 * Refunds every successful payment of the order — through the same provider
 * that payment was made with (card or PayPal). An order with no successful
 * payments is a no-op (empty array).
 */
export class PaymentsRefundService implements RefundService {
  constructor(
    private readonly payments: PaymentRepository,
    private readonly refunds: RefundRepository,
    private readonly cardGateway: PaymentGateway,
    private readonly paypalGateway: PayPalGateway,
  ) {}

  async refundOrder(command: RefundOrderRequest): Promise<RefundResult[]> {
    if (!command.orderId) throw new ValidationError('orderId is required');
    if (!command.reason || command.reason.trim().length === 0) {
      throw new ValidationError('Refund reason is required');
    }

    const payments = await this.payments.findByOrderId(command.orderId);
    const succeeded = payments.filter((p) => p.status === 'succeeded');
    if (succeeded.length === 0) return []; // nothing to refund

    const results: RefundResult[] = [];
    for (const payment of succeeded) {
      const refund = createRefund({
        id: randomUUID(),
        orderId: command.orderId,
        paymentId: payment.id,
        method: payment.method,
        amountKopecks: payment.amountKopecks,
        currency: payment.currency,
        reason: command.reason,
      });
      await this.refunds.save(refund);

      const result = payment.method === 'card'
        ? await this.cardGateway.refund({
            paymentId: payment.id,
            amountKopecks: payment.amountKopecks,
            currency: payment.currency,
            transactionId: payment.transactionId,
          })
        : await this.paypalGateway.refund({
            transactionId: payment.transactionId ?? '',
            amountKopecks: payment.amountKopecks,
            currency: payment.currency,
          });

      if (result.status !== 'succeeded') {
        const failed = markRefundFailed(refund);
        await this.refunds.save(failed);
        throw new PaymentDeclinedError('Refund was declined by the gateway');
      }

      const succeededRefund = markRefundSucceeded(refund, result.transactionId ?? `refund-${refund.id}`);
      const saved = await this.refunds.save(succeededRefund);
      results.push({
        refundId: saved.id,
        method: saved.method,
        status: 'succeeded',
        currency: saved.currency,
        amountKopecks: saved.amountKopecks,
        reason: saved.reason,
      });
    }
    return results;
  }
}
