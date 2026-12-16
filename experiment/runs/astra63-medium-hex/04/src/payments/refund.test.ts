import test from 'node:test';
import assert from 'node:assert/strict';
import { PaymentService, type PaymentRepository } from './application';
import { cardAdapter } from './infrastructure';
import { paypalAdapter } from './paypal';
import { Failure } from '../shared';
import type { Currency } from '../shared';

for (const method of ['card', 'paypal'] as const) {
  test('Полный возврат через исходный шлюз ' + method, async () => {
    const calls: unknown[] = [];
    const repo: PaymentRepository = {
      async find(id) {
        assert.equal(id, 'order');
        return { method, reference: 'original', amount: 12345, currency: 'EUR' as const };
      },
      async record() { assert.fail('Повторная оплата'); },
      async recordRefund(id, reference, currency) { calls.push([id, reference, currency]); }
    };
    const refund = (provider: string) => async (reference: string, amount: number, currency: Currency) => {
      calls.push([provider, reference, amount, currency]);
      return 'refund-id';
    };
    const service = new PaymentService(repo, {
      card: { ...cardAdapter, refund: refund('card') },
      paypal: { ...paypalAdapter, refund: refund('paypal') }
    });
    await service.refund('order');
    assert.deepEqual(calls, [[method, 'original', 12345, 'EUR'], ['order', 'refund-id', 'EUR']]);
  });
}

test('Отказ провайдера не создаёт запись возврата', async () => {
  const repo: PaymentRepository = {
    async find() { return { method: 'paypal', reference: 'invalid', amount: 100, currency: 'USD' } as const; },
    async record() { assert.fail(); },
    async recordRefund() { assert.fail(); }
  };
  const service = new PaymentService(repo, { card: cardAdapter, paypal: paypalAdapter });
  await assert.rejects(service.refund('order'), Failure);
});

for (const currency of ['RUB', 'USD', 'EUR'] as const) {
  test('Оба шлюза возвращают платёж только в исходной валюте ' + currency, async () => {
    const card = await cardAdapter.charge('order', 7, currency, { method: 'card', cardToken: 'tok_success' });
    const paypal = await paypalAdapter.charge('order', 7, currency, { method: 'paypal', approvalId: 'paypal_success' });
    assert.ok(card && paypal);
    const other = currency === 'RUB' ? 'EUR' : 'RUB';
    assert.equal(await cardAdapter.refund(card, 7, other), null);
    assert.equal(await paypalAdapter.refund(paypal, 7, other), null);
    assert.ok(await cardAdapter.refund(card, 7, currency));
    assert.ok(await paypalAdapter.refund(paypal, 7, currency));
  });
}

test('Возврат старых рублёвых платежей после миграции', async () => {
  const id = 'aabbccdd-1234-5678-1234-001122334455';
  assert.ok(await cardAdapter.refund('stub-' + id + '-123', 123, 'RUB'));
  assert.ok(await paypalAdapter.refund('paypal-' + id, 123, 'RUB'));
});
