import { Kopecks } from '../../../../shared/domain/money';

/**
 * Ports to external payment providers. Each provider has its own API shape,
 * so there is one port per method — the domain never sees provider details.
 * Both are implemented by stubs in infrastructure and replaceable by real
 * provider adapters without touching the domain or use cases.
 */

// ---------- card acquiring: single synchronous charge ----------

export type CardDetails = {
  number: string;
  expMonth: number;
  expYear: number;
  cvv: string;
};

export type CardChargeInput = {
  orderId: string;
  amountKopecks: Kopecks;
  card: CardDetails;
};

export type CardChargeOutcome = {
  transactionId: string;
  cardLast4: string;
};

export interface CardGateway {
  /** Throws InvalidCardError (malformed data) or PaymentDeclinedError (declined). */
  charge(input: CardChargeInput): Promise<CardChargeOutcome>;
}

// ---------- PayPal: redirect-based approval flow ----------

export type PaypalApprovalInput = {
  orderId: string;
  amountKopecks: Kopecks;
};

export type PaypalApproval = {
  approvalId: string;
  /** URL where the buyer approves the payment at PayPal. */
  approvalUrl: string;
};

export type PaypalCaptureOutcome = {
  transactionId: string;
};

export interface PaypalGateway {
  /** Step 1: create an approval session at PayPal. */
  createApproval(input: PaypalApprovalInput): Promise<PaypalApproval>;
  /** Step 2: capture funds after the buyer approved. Throws PaymentDeclinedError. */
  capturePayment(approvalId: string): Promise<PaypalCaptureOutcome>;
}
