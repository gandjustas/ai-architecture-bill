/** Port of the orders context towards the payments context for refunds. */
export interface RefundPort {
  /** Refunds all successful payments of the order via the provider they were made with. */
  refundOrder(orderId: string, reason: string): Promise<void>;
}
