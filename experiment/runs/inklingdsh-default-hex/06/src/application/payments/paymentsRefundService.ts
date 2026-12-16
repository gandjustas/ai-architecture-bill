import { randomUUID } from 'crypto';
import { createRefund, markRefundFailed, markRefundSucceeded } from '../../domain/payments/refund';
import { RefundRepository } from '../../domain/payments/refundRepository';
import { PaymentRepository } from '../../domain/payments/paymentRepository';
import { PaymentGateway } from '../../domain/payments/paymentGateway';
import { PayPalGateway } from '../../domain/payments/paypalGateway';
import { ConflictError, PaymentDeclinedError, ValidationError } from '../../domain/shared/errors';
import { RefundOrderRequest, RefundResult, RefundService } from '../orders/ports/refundService';

/**
 * Payments-context implementation of the orders context's RefundService port.
 * Refunds via the same provider the order was paid with (card or PayPal).
 */
export class PaymentsRefundService implements RefundService {
  constructor(
    private readonly payments: PaymentRepository,
    private readonly refunds: RefundRepository,
    private readonly cardGateway: PaymentGateway,
    private readonly paypalGateway: PayPalGateway,
  ) {}

  async refundOrder(command: RefundOrderRequest): Promise<RefundResult> {
    if (!command.orderId) throw new ValidationError('orderId is required');
    if (!Number.isInteger(command.amountKopecks) || command.amountKopecks <= 0) {
      throw new ValidationError('amountKopecks must be a positive integer');
    }
    if (!command.reason || command.reason.trim().length === 0) {
      throw new ValidationError('Refund reason is required');
    }

    const payment = await this.payments.findByOrderId(command.orderId);
    if (!payment) throw new ConflictError('Order has no payment to refund');
    if (payment.status !== 'succeeded') throw new ConflictError('Cannot refund an order that was not paid');

    const refund = createRefund({
      id: randomUUID(),
      orderId: command.orderId,
      paymentId: payment.id,
      method: payment.method,
      amountKopecks: command.amountKopecks,
      currency: payment.currency,
      reason: command.reason,
    });
    await this.refunds.save(refund);

    const result = payment.method === 'card'
      ? await this.cardGateway.refund({
          paymentId: payment.id,
          amountKopecks: command.amountKopecks,
          currency: payment.currency,
          transactionId: payment.transactionId,
        })
      : await this.paypalGateway.refund({
          transactionId: payment.transactionId ?? '',
          amountKopecks: command.amountKopecks,
          currency: payment.currency,
        });

    if (result.status !== 'succeeded') {
      const failed = markRefundFailed(refund);
      await this.refunds.save(failed);
      throw new PaymentDeclinedError('Refund was declined by the gateway');
    }

    const succeeded = markRefundSucceeded(refund, result.transactionId ?? `refund-${refund.id}`);
    const saved = await this.refunds.save(succeeded);
    return { refundId: saved.id, method: saved.method, status: 'succeeded', currency: saved.currency, reason: saved.reason };
  }
}
