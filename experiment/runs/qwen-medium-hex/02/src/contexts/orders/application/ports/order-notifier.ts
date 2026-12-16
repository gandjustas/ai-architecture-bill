export interface OrderCancelledNotification {
  userId: string;
  orderId: string;
  refundAmountKopecks: number | null;
}

export interface OrderNotifier {
  notifyOrderCancelled(notification: OrderCancelledNotification): Promise<void>;
}
