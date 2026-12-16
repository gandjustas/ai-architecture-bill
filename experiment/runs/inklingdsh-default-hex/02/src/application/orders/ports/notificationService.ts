/** Port declared by the orders context; implemented in infrastructure (stub). */
export interface NotificationService {
  /** Sends the customer a cancellation notification. */
  sendOrderCancelled(input: {
    readonly email: string;
    readonly orderId: string;
    readonly refundedAmountKopecks: number | null;
    readonly refundId: string | null;
  }): Promise<void>;
}
