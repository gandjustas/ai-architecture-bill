import {
  OrderCancelledNotification,
  OrderNotifier,
} from '../application/ports/order-notifier';

/** Test stub: "sends" the notification by logging it. */
export class StubOrderNotifier implements OrderNotifier {
  async notifyOrderCancelled(notification: OrderCancelledNotification): Promise<void> {
    const refund =
      notification.refundAmountKopecks !== null
        ? `, refund of ${notification.refundAmountKopecks} kopecks issued`
        : '';
    console.log(
      `[notification] to user ${notification.userId}: your order ${notification.orderId} was cancelled${refund}. Reason: ${notification.reason}`
    );
  }
}
