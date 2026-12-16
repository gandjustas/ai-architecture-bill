import { randomUUID } from 'node:crypto';

/**
 * Minimal PayPal Orders API surface (modelled on PayPal Checkout v2): an order is created
 * for an amount, the buyer approves it on PayPal's site via the approve link, and the
 * merchant then captures it. Amounts are decimal strings ("1999.00"), not minor units.
 */
export interface PayPalAmount {
  currency_code: string;
  value: string;
}

export interface PayPalCreateOrderRequest {
  intent: 'CAPTURE';
  purchase_units: Array<{ reference_id: string; amount: PayPalAmount }>;
  application_context?: { return_url?: string; cancel_url?: string };
}

export type PayPalOrderStatus = 'CREATED' | 'APPROVED' | 'COMPLETED' | 'VOIDED';

export interface PayPalOrder {
  id: string;
  status: PayPalOrderStatus;
  links: Array<{ href: string; rel: 'self' | 'approve' | 'capture'; method: 'GET' | 'POST' }>;
}

export interface PayPalCapture {
  id: string;
  status: 'COMPLETED' | 'DECLINED';
  payer: { email_address: string } | null;
  amount: PayPalAmount;
}

/** Error returned by the PayPal API (e.g. ORDER_NOT_APPROVED, INSTRUMENT_DECLINED). */
export class PayPalApiError extends Error {
  constructor(
    public readonly httpStatus: number,
    public readonly name: string,
    public readonly issue: string,
  ) {
    super(`${name}: ${issue}`);
  }
}

/** Response of POST /v2/payments/captures/{capture_id}/refund. */
export interface PayPalRefund {
  id: string;
  status: 'COMPLETED' | 'PENDING' | 'CANCELLED' | 'FAILED';
  amount: PayPalAmount;
}

export interface PayPalClient {
  createOrder(req: PayPalCreateOrderRequest, requestId: string): Promise<PayPalOrder>;
  captureOrder(orderId: string, requestId: string): Promise<PayPalCapture>;
  voidOrder(orderId: string): Promise<void>;
  refundCapture(
    captureId: string,
    body: { amount: PayPalAmount; note_to_payer?: string },
    requestId: string,
  ): Promise<PayPalRefund>;
}

interface StubOrder {
  id: string;
  status: PayPalOrderStatus;
  amount: PayPalAmount;
  referenceId: string;
  payerEmail?: string;
  capture?: PayPalCapture;
}

/** "39.98" → 3998. */
const toCents = (value: string): number => Math.round(Number(value) * 100);

/** Payer email that makes the stub decline the capture (funding source refused). */
export const PAYPAL_DECLINING_PAYER = 'declined@paypal.test';
/** Payer email whose captures cannot be refunded (PayPal answers REFUND_NOT_ALLOWED). */
export const PAYPAL_NO_REFUND_PAYER = 'norefund@paypal.test';

/**
 * In-memory PayPal stub. `approve` stands in for the buyer approving the payment on
 * PayPal's site. Requests are idempotent per request id, like PayPal-Request-Id.
 */
export class StubPayPalClient implements PayPalClient {
  private readonly orders = new Map<string, StubOrder>();
  private readonly requests = new Map<string, unknown>();
  /** refundedCents: amounts in the stub are decimals with two digits (all supported currencies). */
  private readonly captures = new Map<string, { order: StubOrder; refundedCents: number; note?: string }>();

  constructor(private readonly approveBaseUrl = 'https://www.sandbox.paypal.stub/checkoutnow') {}

  async createOrder(req: PayPalCreateOrderRequest, requestId: string): Promise<PayPalOrder> {
    const cached = this.requests.get(requestId);
    if (cached) return cached as PayPalOrder;
    const unit = req.purchase_units[0];
    if (!unit || !/^\d+(\.\d{2})?$/.test(unit.amount.value)) {
      throw new PayPalApiError(422, 'UNPROCESSABLE_ENTITY', 'INVALID_PARAMETER_VALUE');
    }
    const id = randomUUID().replace(/-/g, '').slice(0, 17).toUpperCase();
    this.orders.set(id, { id, status: 'CREATED', amount: unit.amount, referenceId: unit.reference_id });
    const result = this.view(id);
    this.requests.set(requestId, result);
    return result;
  }

  async captureOrder(orderId: string, requestId: string): Promise<PayPalCapture> {
    const cached = this.requests.get(requestId);
    if (cached) return cached as PayPalCapture;
    const order = this.orders.get(orderId);
    if (!order) throw new PayPalApiError(404, 'RESOURCE_NOT_FOUND', 'INVALID_RESOURCE_ID');
    if (order.status === 'COMPLETED') throw new PayPalApiError(422, 'UNPROCESSABLE_ENTITY', 'ORDER_ALREADY_CAPTURED');
    if (order.status !== 'APPROVED') throw new PayPalApiError(422, 'UNPROCESSABLE_ENTITY', 'ORDER_NOT_APPROVED');
    if (order.payerEmail === PAYPAL_DECLINING_PAYER) {
      throw new PayPalApiError(422, 'UNPROCESSABLE_ENTITY', 'INSTRUMENT_DECLINED');
    }
    order.status = 'COMPLETED';
    order.capture = {
      id: `CAP-${randomUUID()}`,
      status: 'COMPLETED',
      payer: order.payerEmail ? { email_address: order.payerEmail } : null,
      amount: order.amount,
    };
    this.requests.set(requestId, order.capture);
    this.captures.set(order.capture.id, { order, refundedCents: 0 });
    return order.capture;
  }

  async refundCapture(
    captureId: string,
    body: { amount: PayPalAmount; note_to_payer?: string },
    requestId: string,
  ): Promise<PayPalRefund> {
    const cached = this.requests.get(requestId);
    if (cached) return cached as PayPalRefund;
    const cap = this.captures.get(captureId);
    if (!cap) throw new PayPalApiError(404, 'RESOURCE_NOT_FOUND', 'INVALID_RESOURCE_ID');
    if (cap.order.payerEmail === PAYPAL_NO_REFUND_PAYER) {
      throw new PayPalApiError(422, 'UNPROCESSABLE_ENTITY', 'REFUND_NOT_ALLOWED');
    }
    const capturedCents = toCents(cap.order.amount.value);
    if (cap.refundedCents >= capturedCents) throw new PayPalApiError(422, 'UNPROCESSABLE_ENTITY', 'CAPTURE_FULLY_REFUNDED');
    if (body.amount.currency_code !== cap.order.amount.currency_code) {
      throw new PayPalApiError(422, 'UNPROCESSABLE_ENTITY', 'REFUND_CURRENCY_MISMATCH');
    }
    // Partial refunds are allowed, several per capture, up to the captured amount.
    const cents = toCents(body.amount.value);
    if (cents > capturedCents - cap.refundedCents) {
      throw new PayPalApiError(422, 'UNPROCESSABLE_ENTITY', 'REFUND_AMOUNT_EXCEEDED');
    }
    cap.refundedCents += cents;
    cap.note = body.note_to_payer;
    const refund: PayPalRefund = { id: `REF-${randomUUID()}`, status: 'COMPLETED', amount: body.amount };
    this.requests.set(requestId, refund);
    return refund;
  }

  /** Stub-only: the note_to_payer sent with the latest refund of a capture. */
  getRefundNote(captureId: string): string | undefined {
    return this.captures.get(captureId)?.note;
  }

  /** Stub-only: whether a capture has been refunded in full. */
  isRefunded(captureId: string): boolean {
    const cap = this.captures.get(captureId);
    return cap !== undefined && cap.refundedCents >= toCents(cap.order.amount.value);
  }

  /** Stub-only: how much of a capture has been refunded so far, in minor units. */
  refundedAmount(captureId: string): number {
    return this.captures.get(captureId)?.refundedCents ?? 0;
  }

  async voidOrder(orderId: string): Promise<void> {
    const order = this.orders.get(orderId);
    if (order && order.status !== 'COMPLETED') order.status = 'VOIDED';
  }

  // --- Stub-only helpers (simulate what happens on PayPal's side) ---

  /** Simulates the buyer logging in to PayPal and approving the order. */
  approve(orderId: string, payerEmail = 'buyer@paypal.test'): void {
    const order = this.orders.get(orderId);
    if (!order) throw new Error(`Unknown PayPal order ${orderId}`);
    if (order.status !== 'CREATED') throw new Error(`PayPal order ${orderId} is ${order.status}`);
    order.status = 'APPROVED';
    order.payerEmail = payerEmail;
  }

  getStubOrder(orderId: string): Readonly<StubOrder> | undefined {
    return this.orders.get(orderId);
  }

  private view(id: string): PayPalOrder {
    const o = this.orders.get(id)!;
    return {
      id,
      status: o.status,
      links: [
        { href: `${this.approveBaseUrl}?token=${id}`, rel: 'approve', method: 'GET' },
        { href: `/v2/checkout/orders/${id}/capture`, rel: 'capture', method: 'POST' },
      ],
    };
  }
}
