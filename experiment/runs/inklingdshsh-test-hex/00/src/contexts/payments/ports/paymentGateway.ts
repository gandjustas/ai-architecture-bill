/** Payment gateway port. The gateway is a stub; the real PSP integration is
 *  an infrastructure concern. */
export interface PaymentGateway {
  charge(input: { amountKopecks: number }): Promise<{
    success: boolean;
    providerRef?: string;
    failureReason?: string;
  }>;
}
