/** Payment gateway port. The gateway is a stub; the real PSP integration is
 *  an infrastructure concern. */
export interface PaymentGateway {
  charge(input: { amountKopecks: number }): Promise<{
    success: boolean;
    providerRef?: string;
    failureReason?: string;
  }>;
  /** Refunds a charge through the same provider. Mirrors the real PSP API. */
  refund(input: { amountKopecks: number; chargeRef?: string }): Promise<{
    success: boolean;
    providerRef?: string;
    failureReason?: string;
  }>;
}
