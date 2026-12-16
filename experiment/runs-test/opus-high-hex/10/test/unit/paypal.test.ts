import { describe, expect, it } from 'vitest';
import { Payment } from '../../src/payments/domain/Payment';
import { ConflictError } from '../../src/shared/domain/errors';
import {
  decimalToKopecks,
  kopecksToDecimal,
  PaypalGatewayAdapter,
} from '../../src/payments/infrastructure/paypal/PaypalGatewayAdapter';
import { StubPaypalApi } from '../../src/payments/infrastructure/paypal/StubPaypalApi';

const now = new Date('2026-06-01T12:00:00Z');
const order = { orderId: 'o1', amountKopecks: 123_45, paidKopecks: 0, region: null, currency: 'RUB' as const, status: 'pending_payment' as const };

describe('Payment via PayPal (domain)', () => {
  const start = () =>
    Payment.startPaypal({ id: 'p1', order, amountKopecks: order.amountKopecks, payerId: 'u1', providerReference: 'PP-1', approvalUrl: 'https://pp/approve', now });

  it('starts as pending with method paypal', () => {
    const p = start();
    expect(p).toMatchObject({ method: 'paypal', status: 'pending', amountKopecks: 12_345, cardLast4: null });
  });

  it('can be completed or declined only once', () => {
    const p = start();
    p.complete('CAP-1', now);
    expect(p.status).toBe('succeeded');
    expect(() => p.complete('CAP-2', now)).toThrow(ConflictError);
    expect(() => p.decline('late', now)).toThrow(ConflictError);

    const d = start();
    d.decline('paypal_instrument_declined', now);
    expect(d.status).toBe('declined');
    expect(() => d.complete('CAP', now)).toThrow(ConflictError);
  });

  it('cannot be started for an order that is not awaiting payment', () => {
    expect(() =>
      Payment.startPaypal({ id: 'p', order: { ...order, status: 'paid' }, amountKopecks: order.amountKopecks, payerId: 'u1', providerReference: 'x', approvalUrl: 'y', now }),
    ).toThrow(ConflictError);
  });
});

describe('PaypalGatewayAdapter', () => {
  it('converts kopecks to PayPal decimal strings and back', () => {
    expect(kopecksToDecimal(0)).toBe('0.00');
    expect(kopecksToDecimal(5)).toBe('0.05');
    expect(kopecksToDecimal(4_500_050)).toBe('45000.50');
    expect(decimalToKopecks('45000.50')).toBe(4_500_050);
    expect(decimalToKopecks('12.3')).toBe(1_230);
    expect(decimalToKopecks('7')).toBe(700);
  });

  it('translates the PayPal checkout flow into port results', async () => {
    const api = new StubPaypalApi('https://sandbox.paypal.test');
    const gateway = new PaypalGatewayAdapter(api);
    const checkout = await gateway.createCheckout({
      amountKopecks: 99_999,
      currency: 'RUB',
      reference: 'order-1',
      description: 'Order order-1',
      idempotencyKey: 'k1',
    });
    expect(checkout.approvalUrl).toBe(`https://sandbox.paypal.test/checkoutnow?token=${checkout.providerReference}`);
    expect((await api.getOrder(checkout.providerReference)).purchase_units[0]!.amount).toEqual({ currency_code: 'RUB', value: '999.99' });

    expect(await gateway.capture(checkout.providerReference, 'c1')).toEqual({ status: 'not_approved' });

    api.approve(checkout.providerReference, 'buyer@paypal.test');
    const captured = await gateway.capture(checkout.providerReference, 'c2');
    expect(captured).toMatchObject({ status: 'completed', amountKopecks: 99_999 });
    // повтор с тем же ключом идемпотентности не списывает второй раз
    expect(await gateway.capture(checkout.providerReference, 'c2')).toEqual(captured);
  });

  it('reports a declined PayPal instrument', async () => {
    const api = new StubPaypalApi('https://sandbox.paypal.test');
    const gateway = new PaypalGatewayAdapter(api);
    const checkout = await gateway.createCheckout({ amountKopecks: 100, currency: 'RUB', reference: 'o', description: 'd', idempotencyKey: 'k' });
    api.approve(checkout.providerReference, 'declined@paypal.test');
    expect(await gateway.capture(checkout.providerReference, 'c')).toEqual({ status: 'declined', reason: 'paypal_instrument_declined' });
  });
});
