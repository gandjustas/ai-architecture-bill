/** Orders-context port: notify the buyer that their order was cancelled.
 *  Implemented in infrastructure (stub); the sending itself is a
 *  framework-agnostic concern. */
export interface OrderRefundSummary {
  method: 'card' | 'paypal';
  amountKopecks: number;
  providerRef: string | null;
}

export interface OrderCancelledNotification {
  /** Buyer the notification is sent to. */
  recipientUserId: string;
  orderId: string;
  /** Cancellation reason passed by the caller. */
  reason: string;
  /** Whether any refund was created. */
  refunded: boolean;
  /** Total refunded amount (null when not refunded). */
  refundAmountKopecks: number | null;
  /** One entry per refund — the provider and amount used to pay. */
  refunds: OrderRefundSummary[];
}

export interface NotificationService {
  sendOrderCancelled(notification: OrderCancelledNotification): Promise<void>;
}
