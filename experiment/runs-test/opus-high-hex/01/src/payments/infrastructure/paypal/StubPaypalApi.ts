import { randomBytes } from 'node:crypto';

/**
 * Заглушка внешнего API PayPal (в духе Orders API v2). Намеренно говорит
 * на «языке PayPal»: суммы — десятичные строки, статусы CREATED/APPROVED/COMPLETED,
 * ошибки с issue-кодами. Перевод в термины нашего домена — в PaypalGatewayAdapter.
 *
 * Состояние хранится в памяти процесса.
 */

export interface PaypalAmount {
  currency_code: string;
  value: string;
}

export interface PaypalLink {
  href: string;
  rel: 'self' | 'approve' | 'capture';
  method: 'GET' | 'POST';
}

export interface PaypalCapture {
  id: string;
  status: 'COMPLETED' | 'DECLINED';
  amount: PaypalAmount;
}

export interface PaypalOrder {
  id: string;
  intent: 'CAPTURE';
  status: 'CREATED' | 'APPROVED' | 'COMPLETED';
  purchase_units: {
    reference_id: string;
    description?: string;
    amount: PaypalAmount;
    payments?: { captures: PaypalCapture[] };
  }[];
  payer?: { email_address: string };
  links: PaypalLink[];
}

export interface CreatePaypalOrderBody {
  intent: 'CAPTURE';
  purchase_units: { reference_id: string; description?: string; amount: PaypalAmount }[];
  application_context?: { return_url?: string; cancel_url?: string };
}

export class PaypalApiError extends Error {
  constructor(
    readonly httpStatus: number,
    readonly issue: string,
    message: string,
  ) {
    super(message);
    this.name = 'PaypalApiError';
  }
}

/** Плательщики, чьи «кошельки» в песочнице отклоняют списание. */
export const DECLINING_PAYPAL_PAYERS: readonly string[] = ['declined@paypal.test'];

interface StoredOrder {
  order: PaypalOrder;
  returnUrl?: string;
  cancelUrl?: string;
}

export class StubPaypalApi {
  private readonly orders = new Map<string, StoredOrder>();
  private readonly requests = new Map<string, PaypalOrder>();

  /** @param checkoutBaseUrl адрес «страницы PayPal», где покупатель подтверждает оплату. */
  constructor(private readonly checkoutBaseUrl: string) {}

  /** POST /v2/checkout/orders (заголовок PayPal-Request-Id — ключ идемпотентности). */
  async createOrder(body: CreatePaypalOrderBody, requestId: string): Promise<PaypalOrder> {
    const cached = this.requests.get(`create:${requestId}`);
    if (cached) return clone(cached);
    const unit = body.purchase_units[0];
    if (!unit || !/^\d+\.\d{2}$/.test(unit.amount.value)) {
      throw new PaypalApiError(422, 'INVALID_PARAMETER_VALUE', 'Invalid purchase unit amount');
    }
    const id = randomBytes(9).toString('hex').toUpperCase();
    const order: PaypalOrder = {
      id,
      intent: 'CAPTURE',
      status: 'CREATED',
      purchase_units: body.purchase_units.map((u) => ({ ...u, amount: { ...u.amount } })),
      links: [
        { href: `${this.checkoutBaseUrl}/checkoutnow?token=${id}`, rel: 'approve', method: 'GET' },
        { href: `/v2/checkout/orders/${id}`, rel: 'self', method: 'GET' },
        { href: `/v2/checkout/orders/${id}/capture`, rel: 'capture', method: 'POST' },
      ],
    };
    this.orders.set(id, {
      order,
      returnUrl: body.application_context?.return_url,
      cancelUrl: body.application_context?.cancel_url,
    });
    this.requests.set(`create:${requestId}`, clone(order));
    return clone(order);
  }

  /** GET /v2/checkout/orders/{id} */
  async getOrder(id: string): Promise<PaypalOrder> {
    return clone(this.stored(id).order);
  }

  /** POST /v2/checkout/orders/{id}/capture */
  async captureOrder(id: string, requestId: string): Promise<PaypalOrder> {
    const cached = this.requests.get(`capture:${requestId}`);
    if (cached) return clone(cached);
    const { order } = this.stored(id);
    if (order.status === 'COMPLETED') {
      throw new PaypalApiError(422, 'ORDER_ALREADY_CAPTURED', 'Order already captured');
    }
    if (order.status !== 'APPROVED') {
      throw new PaypalApiError(422, 'ORDER_NOT_APPROVED', 'Payer has not yet approved the Order for payment');
    }
    if (order.payer && DECLINING_PAYPAL_PAYERS.includes(order.payer.email_address)) {
      throw new PaypalApiError(422, 'INSTRUMENT_DECLINED', 'The instrument presented was declined');
    }
    const unit = order.purchase_units[0]!;
    unit.payments = {
      captures: [{ id: randomBytes(8).toString('hex').toUpperCase(), status: 'COMPLETED', amount: { ...unit.amount } }],
    };
    order.status = 'COMPLETED';
    this.requests.set(`capture:${requestId}`, clone(order));
    return clone(order);
  }

  // ----- Песочница: то, что покупатель делает на сайте PayPal -----

  /** Покупатель вошёл в PayPal и подтвердил оплату. Возвращает адрес возврата в магазин. */
  approve(token: string, payerEmail: string): { redirectUrl: string | null } {
    const stored = this.stored(token);
    if (stored.order.status !== 'CREATED') {
      throw new PaypalApiError(422, 'ORDER_ALREADY_APPROVED', 'Order cannot be approved in its current state');
    }
    stored.order.status = 'APPROVED';
    stored.order.payer = { email_address: payerEmail };
    return { redirectUrl: stored.returnUrl ? withToken(stored.returnUrl, token) : null };
  }

  /** Покупатель отказался от оплаты на сайте PayPal. */
  cancel(token: string): { redirectUrl: string | null } {
    const stored = this.stored(token);
    return { redirectUrl: stored.cancelUrl ? withToken(stored.cancelUrl, token) : null };
  }

  private stored(id: string): StoredOrder {
    const stored = this.orders.get(id);
    if (!stored) throw new PaypalApiError(404, 'RESOURCE_NOT_FOUND', `Order ${id} not found`);
    return stored;
  }
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

function withToken(url: string, token: string): string {
  return `${url}${url.includes('?') ? '&' : '?'}token=${encodeURIComponent(token)}`;
}
