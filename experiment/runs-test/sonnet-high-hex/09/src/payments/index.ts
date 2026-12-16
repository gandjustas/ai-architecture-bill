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
  /** True when every approved payment of the order is returned (now, or by an earlier attempt). */
  readonly succeeded: boolean;
  /** The returned payments, including those returned by an earlier, partly failed attempt. */
  readonly refunds: RefundedPayment[];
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
   * Refunds every approved payment of the order, each through the provider that took it (an order
   * can be paid in parts, by different methods). A provider refusing is a normal outcome
   * (`succeeded: false`, attempt recorded); payments already returned are not returned twice, so
   * calling again retries only the rest. An order without an approved payment throws `not_found`.
   */
  refund(request: RefundRequest): Promise<RefundResult>;
}
