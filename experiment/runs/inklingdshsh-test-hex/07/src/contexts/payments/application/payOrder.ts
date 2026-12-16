import { ConflictError, ForbiddenError, NotFoundError, PaymentError, ValidationError } from '../../../shared/errors.js';
import type { TransactionManager } from '../../../shared/transaction.js';
import type { PaymentsRepository } from '../ports/paymentRepository.js';
import type { PaymentGateway } from '../ports/paymentGateway.js';
import type { PayPalGateway } from '../ports/paypalGateway.js';
import type { OrderService } from '../ports/orderService.js';
import { assertValidPaymentMethod, type Payment } from '../domain/payment.js';
import { formatMinorAmount, minPayableAmount } from '../domain/minimumPayment.js';

export interface PayOrderDeps {
  payments: PaymentsRepository;
  /** Card gateway (charges an amount directly). */
  cardGateway: PaymentGateway;
  /** PayPal gateway (create/capture order flow — a different API shape). */
  payPalGateway: PayPalGateway;
  /** Explicit orders-context interface (not the orders repository). */
  orders: OrderService;
  transactionManager: TransactionManager;
}

export class PayOrder {
  constructor(private readonly deps: PayOrderDeps) {}

  async execute(input: {
    orderId: string;
    userId: string;
    method: unknown;
  }): Promise<{ payment: Payment; orderId: string }> {
    assertValidPaymentMethod(input.method);
    const method = input.method;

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

    const minAmount = minPayableAmount(order.currency);
    if (order.totalKopecks < minAmount) {
      throw new ValidationError(
        `order total ${formatMinorAmount(order.totalKopecks, order.currency)} is below the minimum payable amount ` +
          `(${formatMinorAmount(minAmount, order.currency)})`,
      );
    }

    // Reserve a payment record before charging the gateway — in the order's currency.
    const payment = await this.deps.payments.create({
      orderId: order.id,
      amountKopecks: order.totalKopecks,
      currency: order.currency,
      method,
      status: 'pending',
    });

    // Charge the selected gateway. Each gateway has its own API shape.
    let providerRef: string | null;
    if (method === 'card') {
      const charge = await this.deps.cardGateway.charge({
        amountKopecks: order.totalKopecks,
        currency: order.currency,
      });
      if (!charge.success) {
        await this.deps.payments.updateStatus(payment.id, 'failed', {
          providerRef: charge.providerRef ?? null,
        });
        throw new PaymentError(charge.failureReason ?? 'card payment was declined');
      }
      providerRef = charge.providerRef ?? null;
    } else {
      const created = await this.deps.payPalGateway.createOrder({
        amountKopecks: order.totalKopecks,
        currency: order.currency,
      });
      if (!created.success || !created.orderId) {
        await this.deps.payments.updateStatus(payment.id, 'failed', {
          providerRef: created.orderId ?? null,
        });
        throw new PaymentError(created.failureReason ?? 'paypal order creation failed');
      }
      const captured = await this.deps.payPalGateway.captureOrder(created.orderId);
      if (!captured.success) {
        await this.deps.payments.updateStatus(payment.id, 'failed', {
          providerRef: created.orderId,
        });
        throw new PaymentError(captured.failureReason ?? 'paypal capture failed');
      }
      providerRef = captured.captureId ?? created.orderId;
    }

    const updated = await this.deps.transactionManager.withTransaction(async (tx) => {
      const paid = await this.deps.payments.updateStatus(
        payment.id,
        'succeeded',
        { providerRef },
        tx,
      );
      await this.deps.orders.markPaid(order.id, tx);
      return paid;
    });

    return { payment: updated, orderId: order.id };
  }
}
