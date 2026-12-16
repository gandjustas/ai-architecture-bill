import test from 'node:test';
import assert from 'node:assert/strict';
import { PaymentService, type PaymentRepository } from './application';
import { cardAdapter } from './infrastructure';
import { paypalAdapter } from './paypal';
import { Failure } from '../shared';

for (const method of ['card', 'paypal'] as const) {
  test('Полный возврат через исходный шлюз ' + method, async () => {
    const calls: unknown[] = [];
    const repo: PaymentRepository = {
      async find(id) {
        assert.equal(id, 'order');
        return { method, reference: 'original', amount: 12345 };
      },
      async record() { assert.fail('Повторная оплата'); },
      async recordRefund(id, reference) { calls.push([id, reference]); }
    };
    const refund = (provider: string) => async (reference: string, amount: number) => {
      calls.push([provider, reference, amount]);
      return 'refund-id';
    };
    const service = new PaymentService(repo, {
      card: { ...cardAdapter, refund: refund('card') },
      paypal: { ...paypalAdapter, refund: refund('paypal') }
    });
    await service.refund('order');
    assert.deepEqual(calls, [[method, 'original', 12345], ['order', 'refund-id']]);
  });
}

test('Отказ провайдера не создаёт запись возврата', async () => {
  const repo: PaymentRepository = {
    async find() { return { method: 'paypal', reference: 'invalid', amount: 100 }; },
    async record() { assert.fail(); },
    async recordRefund() { assert.fail(); }
  };
  const service = new PaymentService(repo, { card: cardAdapter, paypal: paypalAdapter });
  await assert.rejects(service.refund('order'), Failure);
});
