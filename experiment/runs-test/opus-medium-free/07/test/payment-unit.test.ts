import { describe, expect, it } from 'vitest';
import { DECLINED_TEST_CARD, luhnValid, parseCard, StubPaymentGateway } from '../src/payment';

describe('payment stub', () => {
  it('luhn check', () => {
    expect(luhnValid('4242424242424242')).toBe(true);
    expect(luhnValid('4242424242424241')).toBe(false);
  });

  it('parseCard normalizes and validates', () => {
    const now = new Date('2026-06-15T00:00:00Z');
    expect(parseCard({ cardNumber: '4242 4242 4242 4242', expMonth: 6, expYear: 2026, cvc: '123' }, now)).toEqual({
      number: '4242424242424242',
      expMonth: 6,
      expYear: 2026,
      cvc: '123',
    });
    expect(parseCard({ cardNumber: '4242424242424242', expMonth: 5, expYear: 2026, cvc: '123' }, now)).toBe('Card expired');
    expect(parseCard(null)).toBe('Card details are required');
  });

  it('stub gateway approves valid cards and declines the test decline card', async () => {
    const gw = new StubPaymentGateway();
    const card = { number: '4242424242424242', expMonth: 1, expYear: 2099, cvc: '123' };
    const ok = await gw.charge({ amountKopecks: 100, currency: 'RUB', card, description: 'x' });
    expect(ok.success).toBe(true);
    const bad = await gw.charge({ amountKopecks: 100, currency: 'RUB', card: { ...card, number: DECLINED_TEST_CARD }, description: 'x' });
    expect(bad.success).toBe(false);
  });
});
