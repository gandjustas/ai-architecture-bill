import test from 'node:test';
import assert from 'node:assert/strict';
import { Shopping } from './orders/application';
import type { Order } from './orders/domain';
import type { Scope } from './orders/ports';
import { ViewPayments } from './payments/application';
import type { Actor } from './users/api';

const owner: Actor = { id: 'owner', role: 'buyer' };
const other: Actor = { id: 'other', role: 'buyer' };
const manager: Actor = { id: 'manager', role: 'manager' };
const support: Actor = { id: 'support', role: 'support' };
const admin: Actor = { id: 'admin', role: 'admin' };

function fixture(status: Order['status'] = 'paid') {
  const order: Order = {
    id: 'order', buyerId: owner.id, status, createdAt: new Date(), total: 200, currency: 'USD',
    items: [{ productId: 'p', name: 'Товар', quantity: 2, price: 100, currency: 'USD' }]
  };
  const effects: unknown[] = [];
  const unused = async (): Promise<never> => { throw new Error('Неожиданный вызов'); };
  const scope: Scope = {
    orders: {
      insert: unused,
      async list(id) { return id === undefined || id === owner.id ? [order] : []; },
      async lock(id, buyerId) {
        return id === order.id && (buyerId === undefined || buyerId === owner.id) ? order : undefined;
      },
      async update(id, next) { effects.push([id, next]); }
    },
    payments: {
      pay: unused,
      async refund(id) { effects.push(['refund', id]); }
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

test('Покупатели видят собственные заказы, менеджер и администратор видят все', async () => {
  const { orders } = fixture();
  for (const actor of [owner, manager, admin])
    assert.equal((await orders.list(actor))[0].buyerId, owner.id);
  assert.deepEqual(await orders.list(other), []);
  await assert.rejects(async () => orders.list(support), { kind: 'forbidden' });
});

test('Поддержка и менеджер не могут отменять заказы или инициировать возвраты', async () => {
  const { orders, effects } = fixture();
  for (const actor of [support, manager])
    await assert.rejects(orders.cancel(actor, 'order'), { kind: 'forbidden' });
  await assert.rejects(orders.cancel(other, 'order'), { kind: 'missing' });
  assert.deepEqual(effects, []);
});

test('При отмене администратором возврат и уведомление предназначены покупателю', async () => {
  const { orders, effects } = fixture();
  await orders.cancel(admin, 'order');
  assert.deepEqual(effects, [
    ['refund', 'order'], ['restore', 'p', 2], ['order', 'cancelled'],
    ['notify', owner.id, 'order', 200, 'USD']
  ]);
});

test('Администратор может отменить неоплаченный заказ, но не доставленный', async () => {
  const pending = fixture('pending');
  assert.equal((await pending.orders.cancel(admin, 'order')).status, 'cancelled');
  assert.deepEqual(pending.effects, [
    ['restore', 'p', 2], ['order', 'cancelled'], ['notify', owner.id, 'order', 0, 'USD']
  ]);
  const delivered = fixture('delivered');
  await assert.rejects(delivered.orders.cancel(admin, 'order'), { kind: 'conflict' });
  assert.deepEqual(delivered.effects, []);
});

test('Только поддержка может читать журнал платежей', async () => {
  let reads = 0;
  const history = new ViewPayments({ async list() { reads++; return []; } });
  for (const actor of [owner, manager, admin])
    await assert.rejects(history.list(actor), { kind: 'forbidden' });
  assert.equal(reads, 0);
  assert.deepEqual(await history.list(support), []);
  assert.equal(reads, 1);
});
