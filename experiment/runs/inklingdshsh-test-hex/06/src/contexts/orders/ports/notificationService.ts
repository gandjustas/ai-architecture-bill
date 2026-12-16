/** Orders-context port: notify the buyer that their order was cancelled.
 *  Implemented in infrastructure (stub); the sending itself is a
 *  framework-agnostic concern. */
export interface OrderCancelledNotification {
  /** Buyer the notification is sent to. */
  recipientUserId: string;
  orderId: string;
  /** Cancellation reason passed by the caller. */
  reason: string;
  /** Whether the order was paid and refunded. */
  refunded: boolean;
  refundAmountKopecks: number | null;
  refundMethod: 'card' | 'paypal' | null;
  refundProviderRef: string | null;
}

export interface NotificationService {
  sendOrderCancelled(notification: OrderCancelledNotification): Promise<void>;
}
