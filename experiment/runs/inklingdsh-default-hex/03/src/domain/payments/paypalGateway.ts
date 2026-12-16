/**
 * PayPal payment gateway port (outbound). Deliberately different from the card
 * gateway port: PayPal uses its own create-order → capture-order flow, not a
 * single `charge` call. Implemented in infrastructure (mock stub).
 */
export interface PayPalGateway {
  /**
   * Creates a PayPal order for the given amount and returns its id plus the
   * customer-facing approval URL (redirect target).
   */
  createOrder(input: {
    readonly orderId: string;
    readonly amountKopecks: number;
    readonly currency?: string;
    readonly customerEmail?: string;
  }): Promise<{ readonly paypalOrderId: string; readonly approvalUrl: string }>;

  /**
   * Captures a previously created PayPal order. Returns the outcome and the
   * transaction id on success.
   */
  captureOrder(input: { paypalOrderId: string }): Promise<{
    readonly status: 'succeeded' | 'failed';
    readonly transactionId: string | null;
  }>;

  /**
   * Refunds a captured PayPal payment. PayPal refunds are issued by capture id,
   * not by payment id — the API shape differs from the card provider.
   */
  refund(input: {
    readonly transactionId: string;
    readonly amountKopecks: number;
    readonly currency?: string;
  }): Promise<{ readonly status: 'succeeded' | 'failed'; readonly transactionId: string | null }>;
}
