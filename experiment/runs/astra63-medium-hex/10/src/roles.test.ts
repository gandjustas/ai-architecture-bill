import test from 'node:test';
import assert from 'node:assert/strict';
import { Shopping } from './orders/application';
import type { Order } from './orders/domain';
import type { Scope, OrderScope } from './orders/ports';
import { ViewPayments } from './payments/application';
import type { Actor } from './users/api';

const owner: Actor = { id: 'owner', role: 'buyer', region: 'юг' };
const other: Actor = { id: 'other', role: 'buyer', region: 'север' };
const manager: Actor = { id: 'manager', role: 'manager', region: 'север' };
const support: Actor = { id: 'support', role: 'support', region: 'север' };
const admin: Actor = { id: 'admin', role: 'admin', region: 'север' };
const reason = 'Ошибка оформления';

function fixture(status: Order['status'] = 'paid', assemblyStarted = false, paidAmount = status === 'pending' ? 0 : 200) {
  const order: Order = {
    deliveryRegion: 'север', deliveryAddress: { region: 'север', address: 'ул. Лесная, 1' },
    assemblyStarted, cancellationReason: null,
    subtotal: 200, discount: 0, promoCode: null, paidAmount, refundedAmount: 0,
    id: 'order', buyerId: owner.id, status, createdAt: new Date(), total: 200, currency: 'USD',
    items: [{ productId: 'p', name: 'Товар', quantity: 2, returnedQuantity: 0, price: 100, currency: 'USD' }]
  };
  const effects: unknown[] = [];
  const unused = async (): Promise<never> => { throw new Error('Неожиданный вызов'); };
  const visible = (filter: OrderScope) => 'buyerId' in filter
    ? filter.buyerId === order.buyerId : filter.deliveryRegion === order.deliveryRegion;
  const scope: Scope = {
    orders: {
      insert: unused,
      async recordReturn(id, actorId, detail) { effects.push(['return', id, actorId, detail.amount]); },
      async list(filter) { return visible(filter) ? [order] : []; },
      async lock(id, filter) {
        return id === order.id && visible(filter) ? order : undefined;
      },
      async update(next) { effects.push([next.id, next.status, next.cancellationReason]); }
    },
    payments: {
      pay: unused,
      async refund(id, detail) { effects.push(['refund', id, detail]); }
    },
    inventory: {
      check: unused, reserve: unused,
      async restore(id, quantity) { effects.push(['restore', id, quantity]); }
    },
    carts: { lock: unused, set: unused, clear: unused, items: unused }
  };
  const orders = new Shopping({ run: work => work(scope) }, {
    async cancelled(...args) { effects.push(['notify', ...args]); }
  });
  return { orders, effects };
}

test('Покупатель видит свои заказы независимо от региона, сотрудники видят заказы региона доставки', async () => {
  const { orders } = fixture();
  for (const actor of [owner, manager, admin])
    assert.equal((await orders.list(actor))[0].buyerId, owner.id);
  assert.deepEqual(await orders.list(other), []);
  await assert.rejects(async () => orders.list(support), { kind: 'forbidden' });
});

test('Чужой регион закрыт для сотрудников, менеджер может отменять в своём регионе', async () => {
  const { orders, effects } = fixture();
  for (const actor of [admin, manager]) {
    const foreign = { ...actor, region: 'юг' };
    assert.deepEqual(await orders.list(foreign), []);
    await assert.rejects(orders.cancel(foreign, 'order', reason), { kind: 'missing' });
    await assert.rejects(orders.cancel({ ...actor, region: null }, 'order', reason), { kind: 'forbidden' });
  }
  const remoteAdmin = { ...admin, region: 'юг' };
  await assert.rejects(orders.startAssembly(remoteAdmin, 'order'), { kind: 'missing' });
  await assert.rejects(async () => orders.deliver(remoteAdmin, 'order'), { kind: 'missing' });
  assert.deepEqual(effects, []);
  assert.equal((await orders.cancel(manager, 'order', reason)).status, 'cancelled');
});

test('Поддержка и другой покупатель не могут отменять заказы', async () => {
  const { orders, effects } = fixture();
  await assert.rejects(orders.cancel(support, 'order', reason), { kind: 'forbidden' });
  await assert.rejects(orders.cancel(other, 'order', reason), { kind: 'missing' });
  assert.deepEqual(effects, []);
});

test('При отмене администратором возврат и уведомление предназначены покупателю', async () => {
  const { orders, effects } = fixture();
  await orders.cancel(admin, 'order', reason);
  assert.deepEqual(effects, [
    ['refund', 'order', reason], ['restore', 'p', 2], ['order', 'cancelled', reason],
    ['notify', owner.id, 'order', 200, 'USD', reason]
  ]);
});

test('Частичная оплата возвращается с уведомлением о фактически внесённой сумме', async () => {
  const { orders, effects } = fixture('pending', false, 57);
  await orders.cancel(owner, 'order', reason);
  assert.deepEqual(effects, [
    ['refund', 'order', reason], ['restore', 'p', 2], ['order', 'cancelled', reason],
    ['notify', owner.id, 'order', 57, 'USD', reason]
  ]);
});

test('Администратор может отменить неоплаченный заказ, но не доставленный', async () => {
  const pending = fixture('pending');
  assert.equal((await pending.orders.cancel(admin, 'order', reason)).status, 'cancelled');
  assert.deepEqual(pending.effects, [
    ['restore', 'p', 2], ['order', 'cancelled', reason], ['notify', owner.id, 'order', 0, 'USD', reason]
  ]);
  const delivered = fixture('delivered');
  await assert.rejects(delivered.orders.cancel(admin, 'order', reason), { kind: 'conflict' });
  assert.deepEqual(delivered.effects, []);
});

test('Сборку запускает только администратор, отмена после начала не вызывает побочных эффектов', async () => {
  const { orders } = fixture();
  for (const actor of [owner, manager, support])
    await assert.rejects(orders.startAssembly(actor, 'order'), { kind: 'forbidden' });
  assert.equal((await orders.startAssembly(admin, 'order')).assemblyStarted, true);
  for (const status of ['pending', 'paid'] as const) {
    const assembling = fixture(status, true);
    for (const actor of [owner, admin])
      await assert.rejects(assembling.orders.cancel(actor, 'order', reason), { kind: 'conflict' });
    assert.deepEqual(assembling.effects, []);
  }
});

test('Позиции возвращают только менеджер и администратор своего региона', async () => {
  const request = [{ productId: 'p', quantity: 1 }];
  for (const actor of [manager, admin]) {
    const { orders, effects } = fixture('delivered', true);
    await assert.rejects(orders.returnItems({ ...actor, region: 'юг' }, 'order', request, reason), { kind: 'missing' });
    for (const forbidden of [support, owner])
      await assert.rejects(orders.returnItems(forbidden, 'order', request, reason), { kind: 'forbidden' });
    assert.deepEqual(effects, []);
    const result = await orders.returnItems(actor, 'order', request, reason);
    assert.equal(result.order.status, 'delivered');
    assert.equal(result.order.refundedAmount, 100);
    assert.equal(result.order.items[0].returnedQuantity, 1);
    assert.deepEqual(effects, [
      ['refund', 'order', reason], ['restore', 'p', 1], ['return', 'order', actor.id, 100],
      ['order', 'delivered', null]
    ]);
  }
});

test('Только поддержка может читать журнал платежей', async () => {
  let reads = 0;
  const history = new ViewPayments({ async list(region) {
    assert.equal(region, 'север');
    reads++;
    return [];
  } });
  await assert.rejects(history.list({ ...support, region: null }), { kind: 'forbidden' });
  for (const actor of [owner, manager, admin])
    await assert.rejects(history.list(actor), { kind: 'forbidden' });
  assert.equal(reads, 0);
  assert.deepEqual(await history.list(support), []);
  assert.equal(reads, 1);
});
