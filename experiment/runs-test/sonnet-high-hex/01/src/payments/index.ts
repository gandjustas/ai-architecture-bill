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

/** How the customer pays. */
export type PaymentMethodDetails =
  | { readonly type: 'card'; readonly card: CardDetails }
  | { readonly type: 'paypal'; readonly paypal: { readonly email: unknown } };

export interface ChargeRequest {
  readonly orderId: string;
  readonly amountKopecks: number;
  readonly method: PaymentMethodDetails;
}

export interface ChargeResult {
  readonly paymentId: string;
  readonly method: 'card' | 'paypal';
  readonly approved: boolean;
  readonly declineReason?: string;
}

export interface PaymentsApi {
  /**
   * Charges the customer with the chosen method. A declined payment is a normal outcome
   * (`approved: false`) and the attempt is recorded; invalid payment data or an unsupported
   * method throws a `validation` DomainError.
   */
  charge(request: ChargeRequest): Promise<ChargeResult>;
}
