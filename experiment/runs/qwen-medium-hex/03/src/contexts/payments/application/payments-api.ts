/** Public interface of the payments context for other bounded contexts. */
export interface PaymentsApi {
  refundOrder(orderId: string): Promise<void>;
}
