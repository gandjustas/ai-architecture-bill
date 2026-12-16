/**
 * Payment gateway port (outbound). The implementation is a mock in infrastructure.
 * Kept in the payments context because only payments talks to gateways.
 */
export interface PaymentGateway {
  charge(input: {
    readonly paymentId: string;
    readonly orderId: string;
    readonly amountKopecks: number;
    readonly currency?: string;
  }): Promise<{ readonly status: 'succeeded' | 'failed'; readonly transactionId: string | null }>;
}
