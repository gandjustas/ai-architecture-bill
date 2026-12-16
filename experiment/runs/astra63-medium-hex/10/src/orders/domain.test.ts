import test from 'node:test';
import assert from 'node:assert/strict';
import { checkout as createOrder, applyPayment, deliverOrder, cancelOrder, startAssembly, type Line } from './domain';
import { Failure } from '../shared';
import { planReturn } from './returns';

const item = { productId: 'p', name: 'Кружка', price: 45999, currency: 'RUB' as const, quantity: 3 };
const destination = { region: ' Москва ', address: 'ул. Лесная, 1' };
const checkout = (id: string, items: Line[], promo?: string) => createOrder(id, items, destination, promo);
test('Регион заказа берётся из адреса доставки', () => {
  assert.equal(checkout('buyer', [item]).deliveryRegion, 'москва');
  for (const invalid of [{ ...destination, region: ' ' }, { ...destination, address: '' }])
    assert.throws(() => createOrder('buyer', [item], invalid), { kind: 'invalid' });
});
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
const paid = applyPayment(order);
test('Возвраты по одной единице сохраняют точную сумму после скидки независимо от порядка', () => {
  const first = { ...item, price: 10003, quantity: 3 };
  const second = { ...item, productId: 'q', price: 19999, quantity: 2 };
  const original = applyPayment({ ...order, ...checkout('buyer', [second, first], 'SALE20') });
  const all = planReturn(original, [first, second], 'Возврат');
  assert.equal(all.detail.amount, original.total);
  let current = original;
  for (const productId of ['q', 'p', 'q', 'p', 'p'])
    current = planReturn(current, [{ productId, quantity: 1 }], 'Возврат').next;
  assert.equal(current.refundedAmount, original.total);
  assert.equal(current.status, 'paid');
  assert.throws(() => planReturn(current, [first], 'Повтор'), { kind: 'conflict' });
});

test('Нельзя вернуть неизвестную позицию, дубликат или больше оплаченного', () => {
  const unit = { productId: item.productId, quantity: 1 };
  const partial = applyPayment(order, item.price);
  assert.throws(() => planReturn(partial, [unit, unit], 'Ошибка'), { kind: 'invalid' });
  assert.throws(() => planReturn(partial, [{ ...unit, productId: 'missing' }], 'Ошибка'), { kind: 'invalid' });
  assert.throws(() => planReturn(partial, [item], 'Ошибка'), { kind: 'conflict' });
  const result = planReturn(partial, [unit], 'Возврат');
  assert.equal(result.detail.amount, item.price);
  assert.throws(() => planReturn(result.next, [unit], 'Ошибка'), { kind: 'conflict' });
  assert.throws(() => planReturn(cancelOrder(paid, 'Ошибка'), [unit], 'Ошибка'), { kind: 'conflict' });
});
test('Частичные платежи, запрет переплаты и доплата остатка', () => {
  const partial = applyPayment(order, 1);
  assert.equal(partial.status, 'pending');
  assert.equal(partial.paidAmount, 1);
  assert.throws(() => deliverOrder(partial), { kind: 'conflict' });
  assert.throws(() => applyPayment(partial, order.total), { kind: 'conflict' });
  for (const value of [0, -1, 0.5, Number.NaN])
    assert.throws(() => applyPayment(partial, value), { kind: 'invalid' });
  assert.deepEqual(applyPayment(partial), paid);
  assert.deepEqual(applyPayment(partial, order.total - 1), paid);
  assert.equal(cancelOrder(partial, 'Ошибка').paidAmount, 1);
});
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
    assert.throws(() => applyPayment(discounted(threshold - 1), 1), { kind: 'conflict' });
    assert.equal(applyPayment(discounted(threshold)).total, minimum);
  });
  test('Минимальная сумма оплаты в ' + currency, () => {
    const makeOrder = (price: number, quantity = 1) => ({
      ...order, ...checkout('buyer', [{ ...item, currency, price, quantity }])
    });
    const below = makeOrder(minimum - 1);
    assert.throws(() => applyPayment(below), { kind: 'conflict' });
    assert.equal(cancelOrder(below, 'Ошибка').status, 'cancelled');
    assert.equal(applyPayment(makeOrder(minimum / 2, 2)).status, 'paid');
    assert.equal(applyPayment(makeOrder(minimum + 1)).status, 'paid');
  });
}
test('Доставка возможна только после оплаты', () => {
  assert.throws(() => deliverOrder(order), Failure);
  assert.throws(() => applyPayment(paid), Failure);
  assert.equal(deliverOrder(paid).status, 'delivered');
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
  assert.equal(applyPayment(startAssembly(order)).assemblyStarted, true);
});
for (const status of ['cancelled','delivered'] as const) {
  test('Статус ' + status + ' окончательный', () => {
    const done = status === 'cancelled' ? cancelOrder(paid, 'Ошибка') : deliverOrder(paid);
    assert.throws(() => startAssembly(done), Failure);
    assert.throws(() => cancelOrder(done, 'Ошибка'), Failure);
    assert.throws(() => applyPayment(done), Failure);
    assert.throws(() => deliverOrder(done), Failure);
  });
}
