import { describe, expect, it } from 'vitest';
import { STUB_CARDS, StubPaymentGateway, cardExpired, luhnValid } from '../src/payment/gateway';

describe('payment gateway stub', () => {
  const gw = new StubPaymentGateway();
  const base = { expMonth: 12, expYear: 2099, cvc: '123' };

  it('approves regular cards', async () => {
    const r = await gw.charge({ orderId: 1, amountMinor: 100, currency: 'RUB', card: { ...base, number: STUB_CARDS.success } });
    expect(r.status).toBe('succeeded');
  });

  it('declines special test cards', async () => {
    expect(await gw.charge({ orderId: 1, amountMinor: 100, currency: 'RUB', card: { ...base, number: STUB_CARDS.declined } })).toEqual({
      status: 'declined',
      reason: 'card_declined',
    });
    expect(
      await gw.charge({ orderId: 1, amountMinor: 100, currency: 'RUB', card: { ...base, number: STUB_CARDS.insufficientFunds } }),
    ).toEqual({ status: 'declined', reason: 'insufficient_funds' });
  });

  it('validates card numbers with Luhn', () => {
    expect(luhnValid('4242424242424242')).toBe(true);
    expect(luhnValid('4242424242424241')).toBe(false);
  });

  it('detects expired cards', () => {
    const now = new Date(Date.UTC(2026, 5, 15));
    expect(cardExpired(5, 2026, now)).toBe(true);
    expect(cardExpired(6, 2026, now)).toBe(false);
    expect(cardExpired(1, 2027, now)).toBe(false);
  });
});
