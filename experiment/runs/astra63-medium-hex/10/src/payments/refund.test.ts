import test from 'node:test';
import assert from 'node:assert/strict';
import { PaymentService, type PaymentRepository, type SuccessfulPayment } from './application';
import { cardAdapter } from './infrastructure';
import { paypalAdapter } from './paypal';
import { Failure } from '../shared';
import type { Currency } from '../shared';
const reason = 'Заказ оформлен дважды';

for (const method of ['card', 'paypal'] as const) {
  test('Полный возврат через исходный шлюз ' + method, async () => {
    const calls: unknown[] = [];
    const repo: PaymentRepository = {
      async findAll(id) {
        assert.equal(id, 'order');
        return [{ id: 'payment', method, reference: 'original', amount: 12345, refundedAmount: 0, currency: 'EUR' as const }];
      },
      async record() { assert.fail('Повторная оплата'); },
      async recordRefund(id, reference, currency, detail) { calls.push([id, reference, currency, detail]); }
    };
    const refund = (provider: string) => async (reference: string, amount: number, currency: Currency, detail: string) => {
      calls.push([provider, reference, amount, currency, detail]);
      return 'refund-id';
    };
    const service = new PaymentService(repo, {
      card: { ...cardAdapter, refund: refund('card') },
      paypal: { ...paypalAdapter, refund: refund('paypal') }
    });
    await service.refund('order', reason, 12345);
    assert.deepEqual(calls, [[method, 'original', 12345, 'EUR', reason], ['payment', 'refund-id', 'EUR', reason]]);
  });
}

test('Отказ провайдера не создаёт запись возврата', async () => {
  const repo: PaymentRepository = {
    async findAll() { return [{ id: 'p', method: 'paypal', reference: 'invalid', amount: 100, refundedAmount: 0, currency: 'USD' } as const]; },
    async record() { assert.fail(); },
    async recordRefund() { assert.fail(); }
  };
  const service = new PaymentService(repo, { card: cardAdapter, paypal: paypalAdapter });
  await assert.rejects(service.refund('order', reason, 100), Failure);
});

test('Все взносы возвращаются по исходным операциям, включая равные платежи', async () => {
  const saved: string[] = [];
  const first = await cardAdapter.charge('order', 100, 'USD', { method: 'card', cardToken: 'tok_success' });
  const second = await cardAdapter.charge('order', 100, 'USD', { method: 'card', cardToken: 'tok_success' });
  const third = await paypalAdapter.charge('order', 50, 'USD', { method: 'paypal', approvalId: 'paypal_success' });
  assert.ok(first && second && third);
  assert.notEqual(first, second);
  const repo: PaymentRepository = {
    async findAll(): Promise<SuccessfulPayment[]> {
      return [
        { id: 'a', method: 'card', reference: first, amount: 100, refundedAmount: 0, currency: 'USD' },
        { id: 'b', method: 'card', reference: second, amount: 100, refundedAmount: 0, currency: 'USD' },
        { id: 'c', method: 'paypal', reference: third, amount: 50, refundedAmount: 0, currency: 'USD' }
      ];
    },
    async record() { assert.fail(); },
    async recordRefund(id, reference, currency, detail) {
      assert.equal(currency, 'USD');
      assert.equal(detail, reason);
      saved.push(id + ':' + reference);
    }
  };
  await new PaymentService(repo, { card: cardAdapter, paypal: paypalAdapter }).refund('order', reason, 250);
  assert.equal(saved.length, 3);
  assert.ok(saved[0].startsWith('a:card-refund-' + first + '-'));
  assert.ok(saved[1].startsWith('b:card-refund-' + second + '-'));
  assert.ok(saved[2].startsWith('c:refund-' + third + '-'));
});

test('Частичный возврат распределяется с учётом уже возвращённых сумм', async () => {
  const calls: unknown[] = [];
  const repo: PaymentRepository = {
    async findAll(): Promise<SuccessfulPayment[]> {
      return [
        { id: 'a', method: 'card', reference: 'a', amount: 100, refundedAmount: 100, currency: 'EUR' },
        { id: 'b', method: 'card', reference: 'b', amount: 100, refundedAmount: 60, currency: 'EUR' },
        { id: 'c', method: 'paypal', reference: 'c', amount: 200, refundedAmount: 0, currency: 'EUR' }
      ];
    },
    async record() { assert.fail(); },
    async recordRefund(id, ref, currency, detail, amount) { calls.push([id, ref, amount]); }
  };
  const service = new PaymentService(repo, {
    card: { ...cardAdapter, async refund(id, amount) { return 'card-' + id + '-' + amount; } },
    paypal: { ...paypalAdapter, async refund(id, amount) { return 'paypal-' + id + '-' + amount; } }
  });
  await assert.rejects(service.refund('order', reason, 241), { kind: 'conflict' });
  assert.deepEqual(calls, []);
  await service.refund('order', reason, 110);
  assert.deepEqual(calls, [['b', 'card-b-40', 40], ['c', 'paypal-c-70', 70]]);
});

for (const currency of ['RUB', 'USD', 'EUR'] as const) {
  test('Оба шлюза возвращают платёж только в исходной валюте ' + currency, async () => {
    const card = await cardAdapter.charge('order', 7, currency, { method: 'card', cardToken: 'tok_success' });
    const paypal = await paypalAdapter.charge('order', 7, currency, { method: 'paypal', approvalId: 'paypal_success' });
    assert.ok(card && paypal);
    const other = currency === 'RUB' ? 'EUR' : 'RUB';
    assert.equal(await cardAdapter.refund(card, 7, other, reason), null);
    assert.equal(await paypalAdapter.refund(paypal, 7, other, reason), null);
    assert.ok(await cardAdapter.refund(card, 7, currency, reason));
    assert.ok(await paypalAdapter.refund(paypal, 7, currency, reason));
  });
}

test('Возврат старых рублёвых платежей после миграции', async () => {
  const id = 'aabbccdd-1234-5678-1234-001122334455';
  assert.ok(await cardAdapter.refund('stub-' + id + '-123', 123, 'RUB', reason));
  assert.ok(await paypalAdapter.refund('paypal-' + id, 123, 'RUB', reason));
});
