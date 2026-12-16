import { Order } from '../domain/order';
import { OrderEventNotifier } from '../domain/ports';

/**
 * Notification sender stub. A real adapter would email/push/SMS the customer;
 * here the message is written to the standard output. The cancellation reason
 * comes from the order itself.
 */
export class ConsoleOrderNotifier implements OrderEventNotifier {
  async notifyOrderCancelled(order: Order, refunded: boolean): Promise<void> {
    const refundNote = refunded ? ', money refunded' : '';
    console.log(
      `[notification] to user ${order.userId}: your order ${order.id} was cancelled ` +
        `(reason: ${order.cancellationReason})${refundNote}`,
    );
  }
}
