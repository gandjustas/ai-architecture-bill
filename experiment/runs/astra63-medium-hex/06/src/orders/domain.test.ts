import test from 'node:test';
import assert from 'node:assert/strict';
import { checkout, transition, cancelOrder, startAssembly } from './domain';
import { Failure } from '../shared';

const item = { productId: 'p', name: 'Кружка', price: 45999, currency: 'RUB' as const, quantity: 3 };
const order = { ...checkout('buyer', [item]), createdAt: new Date(), id: 'order' };

test('Итог в копейках учитывает количество', () => {
  assert.equal(order.total, 137997);
  assert.equal(order.currency, 'RUB');
  assert.equal(order.status, 'pending');
});
test('Разные валюты нельзя суммировать', () => {
  assert.throws(() => checkout('buyer', [item, { ...item, productId: 'q', currency: 'USD' }]), Failure);
});
test('Пустая корзина, дробная цена и переполнение отклоняются', () => {
  assert.throws(() => checkout('buyer', []), Failure);
  assert.throws(() => checkout('buyer', [{ ...item, price: 1.5 }]), Failure);
  const large = { ...item, price: 2147483647, quantity: 10000 };
  assert.throws(() => checkout('buyer', Array(500).fill(large)), Failure);
});
const paid = transition(order, 'paid');
for (const [currency, minimum] of [['RUB', 10000], ['USD', 200], ['EUR', 200]] as const) {
  test('Минимальная сумма оплаты в ' + currency, () => {
    const makeOrder = (price: number, quantity = 1) => ({
      ...order, ...checkout('buyer', [{ ...item, currency, price, quantity }])
    });
    const below = makeOrder(minimum - 1);
    assert.throws(() => transition(below, 'paid'), { kind: 'conflict' });
    assert.equal(cancelOrder(below, 'Ошибка').status, 'cancelled');
    assert.equal(transition(makeOrder(minimum / 2, 2), 'paid').status, 'paid');
    assert.equal(transition(makeOrder(minimum + 1), 'paid').status, 'paid');
  });
}
test('Доставка возможна только после оплаты', () => {
  assert.throws(() => transition(order, 'delivered'), Failure);
  assert.throws(() => transition(paid, 'paid'), Failure);
  assert.equal(transition(paid, 'delivered').status, 'delivered');
});
test('Сборка запрещает отмену независимо от оплаты', () => {
  for (const current of [order, paid]) {
    assert.equal(cancelOrder(current, ' Ошибка ').cancellationReason, 'Ошибка');
    const assembling = startAssembly(current);
    assert.throws(() => cancelOrder(assembling, 'Ошибка'), { kind: 'conflict' });
    assert.throws(() => startAssembly(assembling), { kind: 'conflict' });
    for (const invalid of ['', '   ', 'а'.repeat(501)])
      assert.throws(() => cancelOrder(current, invalid), { kind: 'invalid' });
  }
  assert.equal(transition(startAssembly(order), 'paid').assemblyStarted, true);
});
for (const status of ['cancelled','delivered'] as const) {
  test('Статус ' + status + ' окончательный', () => {
    const done = status === 'cancelled' ? cancelOrder(paid, 'Ошибка') : transition(paid, status);
    assert.throws(() => startAssembly(done), Failure);
    assert.throws(() => cancelOrder(done, 'Ошибка'), Failure);
    for (const target of ['paid', 'delivered'] as const)
      assert.throws(() => transition(done, target), Failure);
  });
}
