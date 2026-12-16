import { CancelledOrderNotification, OrderNotifier } from '../application/ports';

/** Stub sender: writes the notification to the log instead of delivering it. */
export class StubOrderNotifier implements OrderNotifier {
  async orderCancelled(notification: CancelledOrderNotification): Promise<void> {
    console.log(
      `[notification] order ${notification.orderId} cancelled for user ${notification.userId}, refunded ${notification.refundedKopecks} kopecks, reason: ${notification.reason}`,
    );
  }
}
