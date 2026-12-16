/** PayPal gateway port — a deliberately different API shape from the card
 *  gateway. The stub mimics PayPal's order flow: create an order, then capture it. */
export interface PayPalGateway {
  createOrder(input: { amountKopecks: number; currency: 'RUB' }): Promise<{
    success: boolean;
    orderId?: string;
    failureReason?: string;
  }>;
  captureOrder(orderId: string): Promise<{
    success: boolean;
    captureId?: string;
    failureReason?: string;
  }>;
  /** Refunds a captured order. PayPal's real API refunds a capture — not a
   *  whole order — so the refund targets the capture id returned by captureOrder. */
  refundCapture(input: { captureId: string; amountKopecks?: number }): Promise<{
    success: boolean;
    refundId?: string;
    failureReason?: string;
  }>;
}
