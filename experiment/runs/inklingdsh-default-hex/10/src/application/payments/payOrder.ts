import { randomUUID } from 'crypto';
import {
  attachApprovalUrl,
  createPayment,
  markPaymentFailed,
  markPaymentSucceeded,
  Payment,
  PaymentMethod,
} from '../../domain/payments/payment';
import { PaymentRepository } from '../../domain/payments/paymentRepository';
import { PaymentGateway } from '../../domain/payments/paymentGateway';
import { PayPalGateway } from '../../domain/payments/paypalGateway';
import { OrderRepository } from '../../domain/orders/orderRepository';
import { EventBus, EVENT_ORDER_PAID, OrderPaidEvent } from '../../domain/shared/events';
import { ConflictError, ForbiddenError, NotFoundError, PaymentDeclinedError, ValidationError } from '../../domain/shared/errors';
import { formatMinorUnits, isPayableAmount, minimumPayableAmount } from '../../domain/payments/paymentRules';

export interface PayOrderCommand {
  readonly orderId: string;
  readonly userId: string;
  readonly role: string;
  /** Region of the payer (for manager/admin — their orders are region-scoped). */
  readonly region?: string | null;
  /** Chosen payment method. */
  readonly method: PaymentMethod;
  /**
   * Amount to charge (minor units). Defaults to the remaining balance.
   * Must not exceed the remaining balance — overpayment is forbidden.
   */
  readonly amountKopecks?: number;
  /** Customer email, passed to PayPal as the payer. */
  readonly customerEmail?: string;
}

export interface PayOrderResult {
  /** The newly created payment — null when the order was already fully paid. */
  readonly payment: Payment | null;
  readonly totalPaidKopecks: number;
  readonly remainingKopecks: number;
  /** True when the sum of successful payments covers the order amount. */
  readonly orderPaid: boolean;
}

/**
 * Pays an order through the chosen gateway.
 * - card: single `charge` call on the card payment gateway (mock).
 * - paypal: create-order → (mock auto-approves) → capture-order on PayPal's own API (mock).
 * Orders may be paid in parts — several payments, potentially of different methods.
 * The order is considered paid when the sum of successful payments is not less
 * than the order total. The `order_paid` event is published only on that transition.
 */
export class PayOrderUseCase {
  constructor(
    private readonly orders: OrderRepository,
    private readonly payments: PaymentRepository,
    private readonly cardGateway: PaymentGateway,
    private readonly paypalGateway: PayPalGateway,
    private readonly eventBus: EventBus,
  ) {}

  async execute(command: PayOrderCommand): Promise<PayOrderResult> {
    if (!command.orderId) throw new ValidationError('orderId is required');
    if (command.method !== 'card' && command.method !== 'paypal') {
      throw new ValidationError(`Unsupported payment method: ${command.method}`);
    }

    const order = await this.orders.findById(command.orderId);
    if (!order) throw new NotFoundError('Order', command.orderId);

    if (command.role === 'customer') {
      if (order.userId !== command.userId) {
        throw new ForbiddenError('You can only pay your own orders');
      }
    } else if (command.role === 'manager' || command.role === 'admin') {
      // Region-scoped: only orders in the payer's region may be paid.
      if (!command.region || order.deliveryRegion !== command.region) {
        throw new ForbiddenError('You can only pay orders in your region');
      }
    } else {
      throw new ForbiddenError('You are not allowed to pay orders');
    }
    if (order.status === 'cancelled') throw new ConflictError('Cannot pay a cancelled order');
    if (order.status === 'delivered') throw new ConflictError('Cannot pay a delivered order');

    // Business rule: orders below the minimum payable amount cannot be paid.
    if (!isPayableAmount(order.currency, order.totalKopecks)) {
      throw new ConflictError(
        `Order total (${formatMinorUnits(order.totalKopecks, order.currency)}) is below the minimum payable amount (${formatMinorUnits(minimumPayableAmount(order.currency), order.currency)})`,
      );
    }

    // Sum successful payments for this order.
    const existing = await this.payments.findByOrderId(order.id);
    const paidSum = existing
      .filter((p) => p.status === 'succeeded')
      .reduce((sum, p) => sum + p.amountKopecks, 0);

    const remaining = order.totalKopecks - paidSum;
    const orderPaid = remaining <= 0;
    if (orderPaid) {
      // Already fully paid — do not re-charge.
      return { payment: null, totalPaidKopecks: paidSum, remainingKopecks: 0, orderPaid: true };
    }

    const amount = command.amountKopecks ?? remaining;
    if (!Number.isInteger(amount) || amount <= 0) {
      throw new ValidationError('Amount must be a positive integer (kopecks)');
    }
    if (amount > remaining) {
      throw new ConflictError(
        `Cannot pay more than the remaining balance (${formatMinorUnits(remaining, order.currency)})`,
      );
    }

    const payment = createPayment({
      id: randomUUID(),
      orderId: order.id,
      amountKopecks: amount,
      currency: order.currency,
      method: command.method,
    });
    await this.payments.save(payment);

    const result = await this.charge(payment, command);

    if (result.status !== 'succeeded') {
      const failed = markPaymentFailed(payment);
      await this.payments.save(failed);
      throw new PaymentDeclinedError('Payment was declined by the gateway');
    }

    const succeeded = markPaymentSucceeded(payment, result.transactionId);
    const withUrl = result.approvalUrl ? attachApprovalUrl(succeeded, result.approvalUrl) : succeeded;
    const saved = await this.payments.save(withUrl);

    const newPaidSum = paidSum + saved.amountKopecks;
    if (newPaidSum >= order.totalKopecks) {
      // The order is fully paid — let the orders context flip it via the event.
      const event: OrderPaidEvent = {
        eventName: EVENT_ORDER_PAID,
        occurredAt: new Date(),
        orderId: order.id,
        paymentId: saved.id,
        amountKopecks: saved.amountKopecks,
      };
      await this.eventBus.publish(event);
    }

    const newRemaining = Math.max(0, order.totalKopecks - newPaidSum);
    return {
      payment: saved,
      totalPaidKopecks: newPaidSum,
      remainingKopecks: newRemaining,
      orderPaid: newPaidSum >= order.totalKopecks,
    };
  }

  private async charge(
    payment: Payment,
    command: PayOrderCommand,
  ): Promise<{ status: 'succeeded' | 'failed'; transactionId: string | null; approvalUrl?: string }> {
    if (payment.method === 'card') {
      const result = await this.cardGateway.charge({
        paymentId: payment.id,
        orderId: payment.orderId,
        amountKopecks: payment.amountKopecks,
        currency: payment.currency,
      });
      const transactionId = result.transactionId ?? `mock-${payment.id}`;
      return { status: result.status, transactionId };
    }

    // PayPal: its own API — create order, then capture (mock auto-approves).
    const created = await this.paypalGateway.createOrder({
      orderId: payment.orderId,
      amountKopecks: payment.amountKopecks,
      currency: payment.currency,
      customerEmail: command.customerEmail,
    });
    const captured = await this.paypalGateway.captureOrder({ paypalOrderId: created.paypalOrderId });
    return {
      status: captured.status,
      transactionId: captured.transactionId ?? `paypal-${created.paypalOrderId}`,
      approvalUrl: created.approvalUrl,
    };
  }
}
