/**
 * Card payment gateway port (outbound). The implementation is a mock in infrastructure.
 * Kept in the payments context because only payments talks to gateways.
 *
 * Card-style API: charge/refund by payment id with a single amount.
 */
export interface PaymentGateway {
  charge(input: {
    readonly paymentId: string;
    readonly orderId: string;
    readonly amountKopecks: number;
    readonly currency?: string;
  }): Promise<{ readonly status: 'succeeded' | 'failed'; readonly transactionId: string | null }>;

  /** Refunds a previously charged amount via the card provider. */
  refund(input: {
    readonly paymentId: string;
    readonly amountKopecks: number;
    readonly currency?: string;
    readonly transactionId?: string | null;
  }): Promise<{ readonly status: 'succeeded' | 'failed'; readonly transactionId: string | null }>;
}
