import test from 'node:test';
import assert from 'node:assert/strict';
import { checkout, transition } from './domain';
import { Failure } from '../shared';

const item = { productId: 'p', name: 'Кружка', price: 45999, quantity: 3 };
const order = { ...checkout('buyer', [item]), createdAt: new Date(), id: 'order' };

test('Итог в копейках учитывает количество', () => {
  assert.equal(order.total, 137997);
  assert.equal(order.status, 'pending');
});
test('Пустая корзина, дробная цена и переполнение отклоняются', () => {
  assert.throws(() => checkout('buyer', []), Failure);
  assert.throws(() => checkout('buyer', [{ ...item, price: 1.5 }]), Failure);
  const large = { ...item, price: 2147483647, quantity: 10000 };
  assert.throws(() => checkout('buyer', Array(500).fill(large)), Failure);
});
for (const status of ['cancelled','paid'] as const) {
  test('Статус ' + status + ' окончательный', () => {
    const done = transition(order, status);
    assert.equal(done.status, status);
    assert.throws(() => transition(done, 'paid'), Failure);
    assert.throws(() => transition(done, 'cancelled'), Failure);
  });
}
