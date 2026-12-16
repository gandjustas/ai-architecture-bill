/**
 * Public API of the payments bounded context. Other contexts may import only from
 * this file (and only through their own adapters).
 */

export type CurrencyCode = 'RUB' | 'USD' | 'EUR';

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
  /** Amount in minor units of `currency` (kopecks, cents). */
  readonly amountKopecks: number;
  /** One of RUB, USD, EUR; the whole payment, and any later refund, happen in it. */
  readonly currency: string;
  readonly method: PaymentMethodDetails;
}

export interface ChargeResult {
  readonly paymentId: string;
  readonly method: 'card' | 'paypal';
  readonly currency: CurrencyCode;
  readonly approved: boolean;
  readonly declineReason?: string;
}

export interface RefundRequest {
  readonly orderId: string;
  /** Why the money is returned (the order's cancellation reason); required, recorded with the refund. */
  readonly reason: string;
}

export interface RefundResult {
  readonly refundId: string;
  readonly paymentId: string;
  /** The provider the money goes back through: always the one the order was paid with. */
  readonly method: 'card' | 'paypal';
  readonly amountKopecks: number;
  /** Always the currency the payment was made in. */
  readonly currency: CurrencyCode;
  readonly succeeded: boolean;
  readonly failureReason?: string;
}

export interface PaymentsApi {
  /**
   * Charges the customer with the chosen method. A declined payment is a normal outcome
   * (`approved: false`) and the attempt is recorded; invalid payment data or an unsupported
   * method throws a `validation` DomainError.
   */
  charge(request: ChargeRequest): Promise<ChargeResult>;
  /**
   * Refunds the full amount of the order's approved payment through the provider that took it.
   * A provider refusing is a normal outcome (`succeeded: false`, attempt recorded); an order
   * without an approved payment throws `not_found`.
   */
  refund(request: RefundRequest): Promise<RefundResult>;
}
