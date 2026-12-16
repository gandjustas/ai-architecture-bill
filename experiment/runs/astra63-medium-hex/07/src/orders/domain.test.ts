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
test('Скидка 10% только при сумме строго больше 5000 рублей по всем позициям', () => {
  const first = { ...item, price: 125000, quantity: 4 };
  const second = { ...item, productId: 'q', price: 5, quantity: 1 };
  assert.equal(checkout('buyer', [first]).discount, 0);
  const draft = checkout('buyer', [first, second]);
  assert.equal(draft.subtotal, 500005);
  assert.equal(draft.discount, 50001);
  assert.equal(draft.total, 450004);
  assert.equal(draft.promoCode, null);
});

test('SALE20 заменяет скидку за сумму и не меняет цены позиций', () => {
  const line = { ...item, price: 200000, quantity: 3 };
  const draft = checkout('buyer', [line], 'SALE20');
  assert.equal(draft.subtotal, 600000);
  assert.equal(draft.discount, 120000);
  assert.equal(draft.total, 480000);
  assert.equal(draft.items[0].price, 200000);
  assert.equal(draft.promoCode, 'SALE20');
  assert.throws(() => checkout('buyer', [line], 'SALE50'), { kind: 'invalid' });
});

test('Рублёвый порог не применяется к валютным заказам', () => {
  for (const currency of ['USD', 'EUR'] as const) {
    const line = { ...item, currency, price: 600001, quantity: 1 };
    assert.equal(checkout('buyer', [line]).discount, 0);
    assert.equal(checkout('buyer', [line], 'SALE20').total, 480001);
  }
});

test('Скидка в минимальных единицах не превышает половину суммы', () => {
  for (const price of [1, 2, 3, 4, 5, 9999, 500001, 2147483647]) {
    const draft = checkout('buyer', [{ ...item, price, quantity: 1 }], 'SALE20');
    assert.ok(draft.discount <= Math.floor(price / 2));
    assert.equal(draft.total + draft.discount, price);
  }
});

for (const [currency, minimum] of [['RUB', 10000], ['USD', 200], ['EUR', 200]] as const) {
  test('Минимум проверяется после SALE20 в ' + currency, () => {
    const discounted = (price: number) => ({
      ...order, ...checkout('buyer', [{ ...item, price, currency, quantity: 1 }], 'SALE20')
    });
    const threshold = minimum * 5 / 4;
    assert.throws(() => transition(discounted(threshold - 1), 'paid'), { kind: 'conflict' });
    assert.equal(transition(discounted(threshold), 'paid').total, minimum);
  });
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
