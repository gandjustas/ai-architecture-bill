import { randomUUID } from 'crypto';

/*
 * PayPal client modelled on the PayPal Orders v2 API: unlike the card gateway it is
 * a redirect flow. We create a PayPal order, the buyer approves it on PayPal's site
 * (approve link), and then we capture it. Amounts are decimal strings, not kopecks.
 */

export interface PayPalMoney {
  currency_code: string;
  value: string; // e.g. "123.45"
}

export interface PayPalCreateOrderRequest {
  intent: 'CAPTURE';
  purchase_units: Array<{ reference_id: string; description?: string; amount: PayPalMoney }>;
  application_context?: { return_url?: string; cancel_url?: string };
}

export interface PayPalLink {
  href: string;
  rel: string;
  method: string;
}

export interface PayPalOrder {
  id: string;
  status: 'CREATED' | 'APPROVED' | 'COMPLETED' | 'VOIDED';
  links: PayPalLink[];
}

export interface PayPalCapture {
  id: string;
  status: 'COMPLETED' | 'DECLINED';
  amount: PayPalMoney;
}

export interface PayPalCaptureResponse {
  id: string;
  status: 'COMPLETED';
  purchase_units: Array<{ reference_id: string; payments: { captures: PayPalCapture[] } }>;
}

/** Error shape returned by PayPal REST APIs (name + details[].issue). */
export class PayPalApiError extends Error {
  constructor(
    public readonly httpStatus: number,
    public readonly name: string,
    public readonly details: Array<{ issue: string; description?: string }>,
  ) {
    super(`${name}: ${details.map((d) => d.issue).join(', ')}`);
  }

  get issue(): string | undefined {
    return this.details[0]?.issue;
  }
}

export interface PayPalRefundRequest {
  amount: PayPalMoney;
  note_to_payer?: string;
}

export interface PayPalRefund {
  id: string;
  status: 'COMPLETED' | 'PENDING' | 'FAILED' | 'CANCELLED';
  amount: PayPalMoney;
}

export interface PayPalClient {
  createOrder(req: PayPalCreateOrderRequest, requestId: string): Promise<PayPalOrder>;
  captureOrder(paypalOrderId: string, requestId: string): Promise<PayPalCaptureResponse>;
  /** Mirrors POST /v2/payments/captures/{capture_id}/refund. */
  refundCapture(captureId: string, req: PayPalRefundRequest, requestId: string): Promise<PayPalRefund>;
}

export function kopecksToPayPalValue(kopecks: number): string {
  const rub = Math.floor(kopecks / 100);
  const kop = kopecks % 100;
  return `${rub}.${String(kop).padStart(2, '0')}`;
}

export function payPalValueToKopecks(value: string): number {
  const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(value);
  if (!m) throw new Error(`Invalid PayPal amount: ${value}`);
  return Number(m[1]) * 100 + Number((m[2] ?? '0').padEnd(2, '0'));
}

interface StubOrder {
  id: string;
  status: PayPalOrder['status'];
  request: PayPalCreateOrderRequest;
  fundingDeclined: boolean;
  capture?: PayPalCaptureResponse;
}

/**
 * In-memory PayPal stub. The approve link points at `${baseUrl}/paypal-stub/checkout/:id`,
 * which the app serves when this stub is used and which simulates the buyer's decision.
 */
export class StubPayPalClient implements PayPalClient {
  private readonly orders = new Map<string, StubOrder>();
  private readonly idempotency = new Map<string, unknown>();
  /** Amount already refunded per capture, in minor units (PayPal allows several partial refunds). */
  private readonly refundedCaptures = new Map<string, number>();

  constructor(private readonly baseUrl = 'http://localhost:3000') {}

  async createOrder(req: PayPalCreateOrderRequest, requestId: string): Promise<PayPalOrder> {
    const cached = this.idempotency.get(`create:${requestId}`);
    if (cached) return cached as PayPalOrder;
    const unit = req.purchase_units[0];
    if (!unit || !/^\d+\.\d{2}$/.test(unit.amount.value)) {
      throw new PayPalApiError(422, 'UNPROCESSABLE_ENTITY', [{ issue: 'INVALID_PARAMETER_VALUE' }]);
    }
    const id = randomUUID().replace(/-/g, '').slice(0, 17).toUpperCase();
    this.orders.set(id, { id, status: 'CREATED', request: req, fundingDeclined: false });
    const res = this.view(id);
    this.idempotency.set(`create:${requestId}`, res);
    return res;
  }

  async captureOrder(paypalOrderId: string, requestId: string): Promise<PayPalCaptureResponse> {
    const cached = this.idempotency.get(`capture:${requestId}`);
    if (cached) return cached as PayPalCaptureResponse;
    const o = this.orders.get(paypalOrderId);
    if (!o) throw new PayPalApiError(404, 'RESOURCE_NOT_FOUND', [{ issue: 'INVALID_RESOURCE_ID' }]);
    if (o.status === 'COMPLETED') {
      throw new PayPalApiError(422, 'UNPROCESSABLE_ENTITY', [{ issue: 'ORDER_ALREADY_CAPTURED' }]);
    }
    if (o.status !== 'APPROVED') {
      throw new PayPalApiError(422, 'UNPROCESSABLE_ENTITY', [{ issue: 'ORDER_NOT_APPROVED' }]);
    }
    if (o.fundingDeclined) {
      throw new PayPalApiError(422, 'UNPROCESSABLE_ENTITY', [{ issue: 'INSTRUMENT_DECLINED' }]);
    }
    const unit = o.request.purchase_units[0];
    o.status = 'COMPLETED';
    o.capture = {
      id: o.id,
      status: 'COMPLETED',
      purchase_units: [
        {
          reference_id: unit.reference_id,
          payments: {
            captures: [{ id: `CAP-${randomUUID().slice(0, 13).toUpperCase()}`, status: 'COMPLETED', amount: unit.amount }],
          },
        },
      ],
    };
    this.idempotency.set(`capture:${requestId}`, o.capture);
    return o.capture;
  }

  async refundCapture(captureId: string, req: PayPalRefundRequest, requestId: string): Promise<PayPalRefund> {
    const cached = this.idempotency.get(`refund:${requestId}`);
    if (cached) return cached as PayPalRefund;
    if (!captureId.startsWith('CAP-')) {
      throw new PayPalApiError(404, 'RESOURCE_NOT_FOUND', [{ issue: 'INVALID_RESOURCE_ID' }]);
    }
    const captured = this.findCapture(captureId);
    const already = this.refundedCaptures.get(captureId) ?? 0;
    if (captured && already >= payPalValueToKopecks(captured.amount.value)) {
      throw new PayPalApiError(422, 'UNPROCESSABLE_ENTITY', [{ issue: 'CAPTURE_FULLY_REFUNDED' }]);
    }
    if (captured && captured.amount.currency_code !== req.amount.currency_code) {
      throw new PayPalApiError(422, 'UNPROCESSABLE_ENTITY', [{ issue: 'CURRENCY_MISMATCH' }]);
    }
    if (!/^\d+\.\d{2}$/.test(req.amount.value) || payPalValueToKopecks(req.amount.value) <= 0) {
      throw new PayPalApiError(422, 'UNPROCESSABLE_ENTITY', [{ issue: 'INVALID_PARAMETER_VALUE' }]);
    }
    const amount = payPalValueToKopecks(req.amount.value);
    // Partial refunds are allowed; together they may not exceed the captured amount.
    if (captured && already + amount > payPalValueToKopecks(captured.amount.value)) {
      throw new PayPalApiError(422, 'UNPROCESSABLE_ENTITY', [{ issue: 'REFUND_AMOUNT_EXCEEDED' }]);
    }
    this.refundedCaptures.set(captureId, already + amount);
    const refund: PayPalRefund = {
      id: `REF-${randomUUID().slice(0, 13).toUpperCase()}`,
      status: 'COMPLETED',
      amount: req.amount,
    };
    this.idempotency.set(`refund:${requestId}`, refund);
    return refund;
  }

  private findCapture(captureId: string): PayPalCapture | undefined {
    for (const o of this.orders.values()) {
      const cap = o.capture?.purchase_units[0]?.payments.captures.find((c) => c.id === captureId);
      if (cap) return cap;
    }
    return undefined;
  }

  /* --- stub-only controls, simulating what the buyer does on PayPal's site --- */

  /** Buyer approves the payment. With `fundingDeclined`, the capture will fail with INSTRUMENT_DECLINED. */
  approve(paypalOrderId: string, opts: { fundingDeclined?: boolean } = {}): boolean {
    const o = this.orders.get(paypalOrderId);
    if (!o || o.status !== 'CREATED') return false;
    o.status = 'APPROVED';
    o.fundingDeclined = Boolean(opts.fundingDeclined);
    return true;
  }

  getOrder(paypalOrderId: string): StubOrder | undefined {
    return this.orders.get(paypalOrderId);
  }

  private view(id: string): PayPalOrder {
    const o = this.orders.get(id)!;
    return {
      id,
      status: o.status,
      links: [
        { href: `${this.baseUrl}/paypal-stub/checkout/${id}`, rel: 'approve', method: 'GET' },
        { href: `${this.baseUrl}/paypal-stub/v2/checkout/orders/${id}/capture`, rel: 'capture', method: 'POST' },
      ],
    };
  }
}
