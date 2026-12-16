import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { config } from '../config';

/*
 * PayPal client modelled on the Orders v2 REST API. Unlike the card gateway
 * (one synchronous charge), PayPal is a redirect flow:
 *   1. createOrder  -> PayPal order id + "approve" link;
 *   2. the buyer opens the link and approves the payment on PayPal's side;
 *   3. captureOrder -> money is actually taken.
 * Approval alone moves no money, so an approved but never captured PayPal
 * order is harmless.
 */

export interface PaypalAmount {
  currency_code: string;
  value: string; // decimal string, e.g. "1234.50"
}

export interface PaypalLink {
  href: string;
  rel: string;
  method: string;
}

export interface PaypalCreateOrderRequest {
  intent: 'CAPTURE';
  purchase_units: Array<{
    reference_id: string;
    description?: string;
    amount: PaypalAmount;
  }>;
  application_context?: {
    return_url?: string;
    cancel_url?: string;
    user_action?: 'PAY_NOW' | 'CONTINUE';
  };
}

export interface PaypalOrderResponse {
  id: string;
  status: 'CREATED' | 'APPROVED' | 'COMPLETED';
  links: PaypalLink[];
}

export interface PaypalCapture {
  id: string;
  status: 'COMPLETED' | 'DECLINED';
  amount: PaypalAmount;
}

export interface PaypalCaptureResponse {
  id: string;
  status: 'COMPLETED';
  purchase_units: Array<{ reference_id: string; payments: { captures: PaypalCapture[] } }>;
}

/** Error shaped like a PayPal REST error: HTTP status + `details[].issue`. */
export class PaypalApiError extends Error {
  constructor(
    public readonly httpStatus: number,
    public readonly issue: string,
    message: string,
  ) {
    super(message);
    this.name = 'PaypalApiError';
  }
}

export interface PaypalRefundResponse {
  id: string;
  status: 'COMPLETED' | 'PENDING' | 'FAILED' | 'CANCELLED';
  amount: PaypalAmount;
}

export interface PaypalClient {
  /** `requestId` is sent as PayPal-Request-Id and makes the call idempotent. */
  createOrder(request: PaypalCreateOrderRequest, requestId: string): Promise<PaypalOrderResponse>;
  captureOrder(paypalOrderId: string, requestId: string): Promise<PaypalCaptureResponse>;
  /** POST /v2/payments/captures/{capture_id}/refund — refunds are made against a capture, not an order. */
  refundCapture(captureId: string, body: { amount: PaypalAmount; note_to_payer?: string }, requestId: string): Promise<PaypalRefundResponse>;
}

/** Currencies the stub accepts (a subset of what PayPal supports). */
const SUPPORTED_CURRENCIES = new Set(['RUB', 'USD', 'EUR']);

export type StubBuyerDecision ='approve' | 'decline_funding' | 'cancel';

interface StubOrder {
  id: string;
  status: PaypalOrderResponse['status'];
  referenceId: string;
  amount: PaypalAmount;
  declineFunding: boolean;
  returnUrl?: string;
  cancelUrl?: string;
}

/**
 * In-memory PayPal stand-in. State is lost on restart and is per process,
 * which is acceptable for a stub only.
 */
export class StubPaypalClient implements PaypalClient {
  private readonly orders = new Map<string, StubOrder>();
  private readonly responses = new Map<string, unknown>();
  private readonly captures = new Map<string, { amount: PaypalAmount; refundedCents: number }>();
  private readonly refundRequests = new Map<string, string>();

  constructor(private readonly baseUrl: string) {}

  async createOrder(request: PaypalCreateOrderRequest, requestId: string): Promise<PaypalOrderResponse> {
    const cacheKey = `create:${requestId}`;
    const cached = this.responses.get(cacheKey);
    if (cached) return cached as PaypalOrderResponse;

    const unit = request.purchase_units[0];
    if (!unit || !/^\d+(\.\d{1,2})?$/.test(unit.amount.value)) {
      throw new PaypalApiError(400, 'INVALID_REQUEST', 'Invalid purchase unit');
    }
    if (!SUPPORTED_CURRENCIES.has(unit.amount.currency_code)) {
      throw new PaypalApiError(422, 'CURRENCY_NOT_SUPPORTED', `Currency ${unit.amount.currency_code} is not supported`);
    }
    const id = randomUUID().replace(/-/g, '').slice(0, 17).toUpperCase();
    this.orders.set(id, {
      id,
      status: 'CREATED',
      referenceId: unit.reference_id,
      amount: unit.amount,
      declineFunding: false,
      returnUrl: request.application_context?.return_url,
      cancelUrl: request.application_context?.cancel_url,
    });
    const response: PaypalOrderResponse = {
      id,
      status: 'CREATED',
      links: [
        { href: `${this.baseUrl}/stub/paypal/checkoutnow?token=${id}`, rel: 'approve', method: 'GET' },
        { href: `${this.baseUrl}/stub/paypal/v2/checkout/orders/${id}`, rel: 'self', method: 'GET' },
      ],
    };
    this.responses.set(cacheKey, response);
    return response;
  }

  async captureOrder(paypalOrderId: string, requestId: string): Promise<PaypalCaptureResponse> {
    await new Promise((resolve) => setTimeout(resolve, 50));
    const cacheKey = `capture:${requestId}`;
    const cached = this.responses.get(cacheKey);
    if (cached) return cached as PaypalCaptureResponse;

    const order = this.orders.get(paypalOrderId);
    if (!order) throw new PaypalApiError(404, 'RESOURCE_NOT_FOUND', 'Order not found');
    if (order.status === 'COMPLETED') {
      throw new PaypalApiError(422, 'ORDER_ALREADY_CAPTURED', 'Order already captured');
    }
    if (order.status !== 'APPROVED') {
      throw new PaypalApiError(422, 'ORDER_NOT_APPROVED', 'Payer has not yet approved the order');
    }
    if (order.declineFunding) {
      throw new PaypalApiError(422, 'INSTRUMENT_DECLINED', 'The funding instrument was declined');
    }

    order.status = 'COMPLETED';
    const captureId = randomUUID().replace(/-/g, '').slice(0, 17).toUpperCase();
    this.captures.set(captureId, { amount: order.amount, refundedCents: 0 });
    const response: PaypalCaptureResponse = {
      id: order.id,
      status: 'COMPLETED',
      purchase_units: [
        {
          reference_id: order.referenceId,
          payments: {
            captures: [{ id: captureId, status: 'COMPLETED', amount: order.amount }],
          },
        },
      ],
    };
    // Only successful responses are replayed for the same request id.
    this.responses.set(cacheKey, response);
    return response;
  }

  async refundCapture(
    captureId: string,
    body: { amount: PaypalAmount; note_to_payer?: string },
    requestId: string,
  ): Promise<PaypalRefundResponse> {
    await new Promise((resolve) => setTimeout(resolve, 50));
    const cacheKey = `refund:${requestId}`;
    const fingerprint = `${captureId}:${body.amount.currency_code}:${body.amount.value}`;
    const cached = this.responses.get(cacheKey);
    if (cached) {
      if (this.refundRequests.get(requestId) !== fingerprint) {
        throw new PaypalApiError(422, 'DUPLICATE_REQUEST_ID', 'PayPal-Request-Id reused with different parameters');
      }
      return cached as PaypalRefundResponse;
    }

    const capture = this.captures.get(captureId);
    if (!capture) throw new PaypalApiError(404, 'RESOURCE_NOT_FOUND', 'Capture not found');
    if (body.amount.currency_code !== capture.amount.currency_code) {
      throw new PaypalApiError(422, 'CURRENCY_MISMATCH', 'Refund currency must match the capture currency');
    }
    const requestedCents = toCents(body.amount.value);
    const capturedCents = toCents(capture.amount.value);
    if (requestedCents === null || requestedCents <= 0) {
      throw new PaypalApiError(400, 'INVALID_PARAMETER_VALUE', 'Invalid refund amount');
    }
    if (capture.refundedCents >= capturedCents!) {
      throw new PaypalApiError(422, 'CAPTURE_FULLY_REFUNDED', 'The capture has already been fully refunded');
    }
    // Partial refunds are allowed, up to the captured amount in total.
    if (capture.refundedCents + requestedCents > capturedCents!) {
      throw new PaypalApiError(422, 'REFUND_AMOUNT_EXCEEDED', 'The refund amount exceeds the refundable amount');
    }
    capture.refundedCents += requestedCents;
    this.refundRequests.set(requestId, fingerprint);
    const response: PaypalRefundResponse = {
      id: randomUUID().replace(/-/g, '').slice(0, 17).toUpperCase(),
      status: 'COMPLETED',
      amount: body.amount,
    };
    this.responses.set(cacheKey, response);
    return response;
  }

  /** Simulates what the buyer does on the PayPal approval page. */
  buyerDecision(token: string, decision: StubBuyerDecision): { redirectTo?: string; status: string } | undefined {
    const order = this.orders.get(token);
    if (!order) return undefined;
    if (order.status === 'COMPLETED') return { status: order.status };
    if (decision === 'cancel') {
      return { status: order.status, redirectTo: withToken(order.cancelUrl, token) };
    }
    order.status = 'APPROVED';
    order.declineFunding = decision === 'decline_funding';
    return { status: order.status, redirectTo: withToken(order.returnUrl, token) };
  }

  getOrder(token: string): PaypalOrderResponse | undefined {
    const order = this.orders.get(token);
    return order && { id: order.id, status: order.status, links: [] };
  }
}

/** "12.30" -> 1230; amounts of the supported currencies have two decimals. */
function toCents(value: string): number | null {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(value);
  if (!match) return null;
  return Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
}

function withToken(url: string | undefined, token: string): string | undefined {
  if (!url) return undefined;
  const u = new URL(url);
  u.searchParams.set('token', token);
  return u.toString();
}

export const paypalStub = new StubPaypalClient(config.publicBaseUrl);
export const paypalClient: PaypalClient = paypalStub;

/**
 * Stand-in for PayPal's hosted approval page. Exists only because the client is
 * a stub; it must not be mounted when a real PayPal client is used.
 *   GET /stub/paypal/checkoutnow?token=<id>&decision=approve|decline_funding|cancel
 */
export const paypalStubRouter = Router();

paypalStubRouter.get('/checkoutnow', (req, res) => {
  const token = typeof req.query.token === 'string' ? req.query.token : '';
  const rawDecision = typeof req.query.decision === 'string' ? req.query.decision : 'approve';
  const decision: StubBuyerDecision | undefined = (['approve', 'decline_funding', 'cancel'] as const).find(
    (d) => d === rawDecision,
  );
  if (!decision) {
    res.status(400).json({ error: { code: 'invalid_decision', message: 'Unknown decision' } });
    return;
  }
  const result = paypalStub.buyerDecision(token, decision);
  if (!result) {
    res.status(404).json({ error: { code: 'not_found', message: 'Unknown PayPal token' } });
    return;
  }
  // Redirect targets come only from server config, never from the request.
  if (result.redirectTo) {
    res.redirect(302, result.redirectTo);
    return;
  }
  res.json({ token, status: result.status, decision });
});

paypalStubRouter.get('/v2/checkout/orders/:id', (req, res) => {
  const order = paypalStub.getOrder(req.params.id);
  if (!order) {
    res.status(404).json({ error: { code: 'not_found', message: 'Unknown PayPal order' } });
    return;
  }
  res.json(order);
});
