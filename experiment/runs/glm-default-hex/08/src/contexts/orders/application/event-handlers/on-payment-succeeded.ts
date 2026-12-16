import { ValidationError } from '../../../../shared/domain/errors';
import { DomainEvent } from '../../../../shared/domain/events';
import { OrderRepository } from '../../domain/order-repository';
import { PAYMENT_SUCCEEDED_EVENT } from '../../../payments/application/events/payment-succeeded';

/**
 * Event handler: marks an order as paid when the payments context reports
 * that the order is FULLY paid — the sum of its successful payments reached
 * the order total (post-discount). Integration contract: the event name
 * constant and the payload shape (orderId). Idempotent — non-pending orders
 * are ignored.
 */
export class OnPaymentSucceeded {
  static readonly eventName = PAYMENT_SUCCEEDED_EVENT;

  constructor(private readonly orders: OrderRepository) {}

  async handle(event: DomainEvent): Promise<void> {
    const orderId = event.payload['orderId'];
    if (typeof orderId !== 'string') {
      throw new ValidationError(`Malformed "${PAYMENT_SUCCEEDED_EVENT}" event: orderId is missing`);
    }
    const order = await this.orders.findById(orderId);
    if (!order || order.status !== 'pending_payment') {
      return; // unknown or already-terminal order: nothing to do
    }
    order.markPaid();
    await this.orders.save(order);
  }
}
