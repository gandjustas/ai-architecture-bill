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
  /** The delivery region of the order being paid; support staff of that region may see the payment. */
  readonly region?: string | null;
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
  /**
   * How much of the order must have been returned in total (minor units, not more than was paid);
   * omitted means everything that was paid. Money returned earlier counts towards it, so asking
   * again for the same total never returns anything twice.
   */
  readonly totalKopecks?: number;
  /** Why the money is returned (the order's cancellation reason); required, recorded with the refund. */
  readonly reason: string;
}

/** One payment of the order that has been returned. */
export interface RefundedPayment {
  readonly refundId: string;
  readonly paymentId: string;
  /** The provider the money goes back through: always the one that took this payment. */
  readonly method: 'card' | 'paypal';
  readonly amountKopecks: number;
  /** Always the currency the payment was made in. */
  readonly currency: CurrencyCode;
}

export interface RefundResult {
  /** True when at least the requested total has been returned (now, or by earlier refunds). */
  readonly succeeded: boolean;
  /** All successful refunds of the order so far, oldest first, including earlier ones. */
  readonly refunds: RefundedPayment[];
  /** Sum of those refunds. */
  readonly refundedKopecks: number;
  /** Why the first provider refusal happened, when `succeeded` is false. */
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
   * Returns money for the order until the requested total (default: everything paid) has been
   * returned. The amount still to return is spread over the order's approved payments, oldest
   * first, each refunded through the provider that took it, never beyond what that payment took.
   * A provider refusing is a normal outcome (`succeeded: false`, attempt recorded, nothing after
   * it is tried); calling again with the same total retries only what is missing. An order without
   * an approved payment throws `not_found`; a total above what was paid throws `conflict`.
   */
  refund(request: RefundRequest): Promise<RefundResult>;
}
