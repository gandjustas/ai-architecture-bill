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
const reason = 'Ошибка оформления';

function fixture(status: Order['status'] = 'paid', assemblyStarted = false, paidAmount = status === 'pending' ? 0 : 200) {
  const order: Order = {
    assemblyStarted, cancellationReason: null,
    subtotal: 200, discount: 0, promoCode: null, paidAmount,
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
    await assert.rejects(orders.cancel(actor, 'order', reason), { kind: 'forbidden' });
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

test('Только поддержка может читать журнал платежей', async () => {
  let reads = 0;
  const history = new ViewPayments({ async list() { reads++; return []; } });
  for (const actor of [owner, manager, admin])
    await assert.rejects(history.list(actor), { kind: 'forbidden' });
  assert.equal(reads, 0);
  assert.deepEqual(await history.list(support), []);
  assert.equal(reads, 1);
});
