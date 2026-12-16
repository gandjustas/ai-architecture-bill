/** Public interface of the payments context for other bounded contexts. */
export interface PaymentsApi {
  /** Returns the total refunded amount in kopecks; 0 when there is nothing to refund. */
  refundOrder(orderId: string, reason: string): Promise<number>;
  /** Refunds the given amount distributed across successful payments; throws on over-refund. */
  refundOrderAmount(orderId: string, amountKopecks: number, reason: string): Promise<number>;
}
