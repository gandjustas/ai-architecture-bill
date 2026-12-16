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

export interface PayOrderResult {
  payment: Payment;
  orderId: string;
  /** Whether the order is fully paid after this payment. */
  paidInFull: boolean;
}

export class PayOrder {
  constructor(private readonly deps: PayOrderDeps) {}

  async execute(input: {
    orderId: string;
    userId: string;
    method: unknown;
    /** Amount to charge in minor units. Defaults to the remaining balance —
     *  overpayment is rejected. */
    amountKopecks?: unknown;
  }): Promise<PayOrderResult> {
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

    // How much of the order is still due?
    const paymentsList = await this.deps.payments.findByOrderId(order.id);
    const paidSoFar = paymentsList
      .filter((p) => p.status === 'succeeded')
      .reduce((sum, p) => sum + p.amountKopecks, 0);
    const remaining = order.totalKopecks - paidSoFar;
    if (remaining <= 0) {
      throw new ConflictError('order is already paid');
    }

    const amount = input.amountKopecks === undefined ? remaining : input.amountKopecks;
    if (typeof amount !== 'number' || !Number.isInteger(amount) || amount < 1) {
      throw new ValidationError('payment amount must be a positive integer');
    }
    if (amount > remaining) {
      throw new ValidationError(
        `payment exceeds the remaining balance of ${formatMinorAmount(remaining, order.currency)}`,
      );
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
      amountKopecks: amount,
      currency: order.currency,
      method,
      status: 'pending',
    });

    // Charge the selected gateway. Each gateway has its own API shape.
    let providerRef: string | null;
    if (method === 'card') {
      const charge = await this.deps.cardGateway.charge({
        amountKopecks: amount,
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
        amountKopecks: amount,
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

    const result = await this.deps.transactionManager.withTransaction(async (tx) => {
      const paid = await this.deps.payments.updateStatus(
        payment.id,
        'succeeded',
        { providerRef },
        tx,
      );
      // The order is paid once the successful payments cover the total.
      const rows = await this.deps.payments.findByOrderId(order.id, tx);
      const sum = rows
        .filter((p) => p.status === 'succeeded')
        .reduce((s, p) => s + p.amountKopecks, 0);
      const paidInFull = sum >= order.totalKopecks;
      if (paidInFull) {
        await this.deps.orders.markPaid(order.id, tx);
      }
      return { payment: paid, paidInFull };
    });

    return { payment: result.payment, orderId: order.id, paidInFull: result.paidInFull };
  }
}
