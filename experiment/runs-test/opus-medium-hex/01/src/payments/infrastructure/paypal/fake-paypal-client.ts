import { randomUUID } from 'node:crypto';

/*
 * In-process stand-in for the PayPal Orders v2 REST API. Shapes mirror the real
 * API (decimal string amounts, purchase_units, HATEOAS links, error names), which
 * is deliberately unlike our card gateway; PayPalAdapter translates.
 */

export interface PayPalMoney {
  currency_code: string;
  value: string;
}

export interface PayPalCreateOrderRequest {
  intent: 'CAPTURE';
  purchase_units: { reference_id: string; amount: PayPalMoney }[];
  payer?: { email_address?: string };
  application_context?: { return_url?: string; cancel_url?: string };
}

export interface PayPalLink {
  href: string;
  rel: 'self' | 'approve' | 'capture';
  method: 'GET' | 'POST';
}

export interface PayPalOrder {
  id: string;
  status: 'CREATED' | 'APPROVED' | 'COMPLETED';
  links: PayPalLink[];
}

export interface PayPalCapturedOrder {
  id: string;
  status: 'COMPLETED';
  purchase_units: { reference_id: string; payments: { captures: { id: string; status: 'COMPLETED'; amount: PayPalMoney }[] } }[];
}

export class PayPalApiError extends Error {
  constructor(
    readonly httpStatus: number,
    readonly errorName: string,
    readonly issue: string,
  ) {
    super(`${errorName}: ${issue}`);
  }
}

/** Payer e-mail for which the sandbox declines the funding instrument on capture. */
export const PAYPAL_DECLINED_PAYER = 'declined@paypal.test';

export class FakePayPalClient {
  private readonly orders = new Map<string, { request: PayPalCreateOrderRequest; status: PayPalOrder['status'] }>();

  constructor(private readonly baseUrl = 'https://www.sandbox.paypal.com') {}

  async createOrder(request: PayPalCreateOrderRequest): Promise<PayPalOrder> {
    const unit = request.purchase_units[0];
    if (!unit || !/^\d+\.\d{2}$/.test(unit.amount.value)) {
      throw new PayPalApiError(422, 'UNPROCESSABLE_ENTITY', 'DECIMAL_PRECISION');
    }
    const id = randomUUID().replace(/-/g, '').slice(0, 17).toUpperCase();
    // Sandbox simulation: the buyer approves immediately.
    this.orders.set(id, { request, status: 'APPROVED' });
    return {
      id,
      status: 'CREATED',
      links: [
        { href: `${this.baseUrl}/v2/checkout/orders/${id}`, rel: 'self', method: 'GET' },
        { href: `${this.baseUrl}/checkoutnow?token=${id}`, rel: 'approve', method: 'GET' },
        { href: `${this.baseUrl}/v2/checkout/orders/${id}/capture`, rel: 'capture', method: 'POST' },
      ],
    };
  }

  async captureOrder(orderId: string): Promise<PayPalCapturedOrder> {
    const order = this.orders.get(orderId);
    if (!order) throw new PayPalApiError(404, 'RESOURCE_NOT_FOUND', 'INVALID_RESOURCE_ID');
    if (order.status === 'COMPLETED') throw new PayPalApiError(422, 'UNPROCESSABLE_ENTITY', 'ORDER_ALREADY_CAPTURED');
    if (order.request.payer?.email_address === PAYPAL_DECLINED_PAYER) {
      throw new PayPalApiError(422, 'UNPROCESSABLE_ENTITY', 'INSTRUMENT_DECLINED');
    }
    order.status = 'COMPLETED';
    const unit = order.request.purchase_units[0];
    return {
      id: orderId,
      status: 'COMPLETED',
      purchase_units: [
        {
          reference_id: unit.reference_id,
          payments: { captures: [{ id: `CAP-${randomUUID().slice(0, 8).toUpperCase()}`, status: 'COMPLETED', amount: unit.amount }] },
        },
      ],
    };
  }
}
