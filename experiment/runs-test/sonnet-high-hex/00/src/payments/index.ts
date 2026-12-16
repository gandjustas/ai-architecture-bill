/**
 * Public API of the payments bounded context. Other contexts may import only from
 * this file (and only through their own adapters).
 */

export interface CardDetails {
  readonly number: unknown;
  readonly expMonth: unknown;
  readonly expYear: unknown;
  readonly cvc: unknown;
}

export interface ChargeRequest {
  readonly orderId: string;
  readonly amountKopecks: number;
  readonly card: CardDetails;
}

export interface ChargeResult {
  readonly paymentId: string;
  readonly approved: boolean;
  readonly declineReason?: string;
}

export interface PaymentsApi {
  /**
   * Charges the card. A declined card is a normal outcome (`approved: false`) and the
   * attempt is recorded; invalid card data throws a `validation` DomainError.
   */
  charge(request: ChargeRequest): Promise<ChargeResult>;
}
