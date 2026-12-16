/** Port of the orders context towards the payments context for refunds. */
export interface RefundPort {
  /** Refunds all successful payments of the order via the provider they were made with.
   * Returns the total refunded amount in kopecks; 0 when there is nothing to refund. */
  refundOrder(orderId: string, reason: string): Promise<number>;
  /** Refunds the given amount, distributed across the order's successful payments.
   * Throws if the amount exceeds the paid minus already refunded total. */
  refundOrderAmount(orderId: string, amountKopecks: number, reason: string): Promise<number>;
}
