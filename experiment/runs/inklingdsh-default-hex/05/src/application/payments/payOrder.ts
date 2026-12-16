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
  /** Chosen payment method. */
  readonly method: PaymentMethod;
  /** Customer email, passed to PayPal as the payer. */
  readonly customerEmail?: string;
}

/**
 * Pays an order through the chosen gateway.
 * - card: single `charge` call on the card payment gateway (mock).
 * - paypal: create-order → (mock auto-approves) → capture-order on PayPal's own API (mock).
 * On success the order is marked paid by the orders context via the `order_paid` event.
 */
export class PayOrderUseCase {
  constructor(
    private readonly orders: OrderRepository,
    private readonly payments: PaymentRepository,
    private readonly cardGateway: PaymentGateway,
    private readonly paypalGateway: PayPalGateway,
    private readonly eventBus: EventBus,
  ) {}

  async execute(command: PayOrderCommand): Promise<Payment> {
    if (!command.orderId) throw new ValidationError('orderId is required');
    if (command.method !== 'card' && command.method !== 'paypal') {
      throw new ValidationError(`Unsupported payment method: ${command.method}`);
    }

    const order = await this.orders.findById(command.orderId);
    if (!order) throw new NotFoundError('Order', command.orderId);

    if (command.role !== 'admin' && order.userId !== command.userId) {
      throw new ForbiddenError('You can only pay your own orders');
    }
    if (order.status === 'cancelled') throw new ConflictError('Cannot pay a cancelled order');
    if (order.status === 'delivered') throw new ConflictError('Cannot pay a delivered order');
    if (order.status === 'paid') {
      // Already paid — return the existing payment, do not re-charge.
      const existing = await this.payments.findByOrderId(order.id);
      if (existing && existing.status === 'succeeded') return existing;
      throw new ConflictError('Order is already paid');
    }

    // Business rule: orders below the minimum payable amount cannot be paid.
    if (!isPayableAmount(order.currency, order.totalKopecks)) {
      throw new ConflictError(
        `Order total (${formatMinorUnits(order.totalKopecks, order.currency)}) is below the minimum payable amount (${formatMinorUnits(minimumPayableAmount(order.currency), order.currency)})`,
      );
    }

    const payment = createPayment({
      id: randomUUID(),
      orderId: order.id,
      amountKopecks: order.totalKopecks,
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

    const event: OrderPaidEvent = {
      eventName: EVENT_ORDER_PAID,
      occurredAt: new Date(),
      orderId: order.id,
      paymentId: saved.id,
      amountKopecks: saved.amountKopecks,
    };
    await this.eventBus.publish(event);

    return saved;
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
