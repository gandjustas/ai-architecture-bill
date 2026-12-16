/** Public interface of the payments context for other bounded contexts. */
export interface PaymentsApi {
  refundOrder(orderId: string, reason: string): Promise<void>;
}
