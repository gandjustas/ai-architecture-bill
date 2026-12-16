import { ConflictError, ForbiddenError, NotFoundError, PaymentError } from '../../../shared/errors.js';
import type { TransactionManager } from '../../../shared/transaction.js';
import type { PaymentsRepository } from '../ports/paymentRepository.js';
import type { PaymentGateway } from '../ports/paymentGateway.js';
import type { OrderService } from '../ports/orderService.js';
import type { Payment } from '../domain/payment.js';

export interface PayOrderDeps {
  payments: PaymentsRepository;
  gateway: PaymentGateway;
  /** Explicit orders-context interface (not the orders repository). */
  orders: OrderService;
  transactionManager: TransactionManager;
}

export class PayOrder {
  constructor(private readonly deps: PayOrderDeps) {}

  async execute(input: { orderId: string; userId: string }): Promise<{ payment: Payment; orderId: string }> {
    const order = await this.deps.orders.findById(input.orderId);
    if (!order) {
      throw new NotFoundError('order not found');
    }
    if (order.userId !== input.userId) {
      throw new ForbiddenError('you can only pay your own orders');
    }
    if (order.status === 'paid') {
      throw new ConflictError('order is already paid');
    }
    if (order.status === 'cancelled') {
      throw new ConflictError('order is cancelled and cannot be paid');
    }

    // Reserve a payment record before charging the gateway.
    const payment = await this.deps.payments.create({
      orderId: order.id,
      amountKopecks: order.totalKopecks,
      status: 'pending',
    });

    const charge = await this.deps.gateway.charge({ amountKopecks: order.totalKopecks });
    if (!charge.success) {
      await this.deps.payments.updateStatus(payment.id, 'failed', {
        providerRef: charge.providerRef ?? null,
      });
      throw new PaymentError(charge.failureReason ?? 'card payment was declined');
    }

    const updated = await this.deps.transactionManager.withTransaction(async (tx) => {
      const paid = await this.deps.payments.updateStatus(
        payment.id,
        'succeeded',
        { providerRef: charge.providerRef ?? null },
        tx,
      );
      await this.deps.orders.markPaid(order.id, tx);
      return paid;
    });

    return { payment: updated, orderId: order.id };
  }
}
