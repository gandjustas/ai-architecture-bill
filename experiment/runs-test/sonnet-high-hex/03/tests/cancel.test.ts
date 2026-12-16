import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { TestEnv } from './helpers/harness';

describe('order cancellation', () => {
  let env: TestEnv;
  beforeAll(async () => {
    env = await TestEnv.start();
  });
  afterAll(() => env.stop());
  beforeEach(() => env.reset());

  async function setup(stock = 10, quantity = 3) {
    const admin = await env.admin();
    const customer = await env.registerCustomer();
    const product = await env.createProduct(admin, { stock });
    const order = await env.placeOrder(customer, product.id, quantity);
    return { admin, customer, product, order };
  }

  it('cancels an unpaid order and returns the goods to stock', async () => {
    const { customer, product, order } = await setup(10, 3);
    expect(await env.stockOf(product.id)).toBe(7);

    const reply = await env.cancel(customer, order.id);
    expect(reply.status).toBe(200);
    expect(reply.body).toMatchObject({ id: order.id, status: 'cancelled' });
    expect(reply.body.cancelledAt).toEqual(expect.any(String));
    expect(await env.stockOf(product.id)).toBe(10);
  });

  it('refuses to cancel a delivered order and leaves stock untouched', async () => {
    const { admin, customer, product, order } = await setup(10, 3);
    await env.pay(customer, order.id);
    expect((await env.deliver(admin, order.id)).status).toBe(200);
    const reply = await env.cancel(customer, order.id);
    expect(reply.status).toBe(409);
    expect(reply.body.error.code).toBe('order_already_delivered');
    expect(await env.stockOf(product.id)).toBe(7);
    expect((await env.call('GET', `/orders/${order.id}`, { token: customer.token })).body.status).toBe('delivered');
  });

  it('does not return the goods twice when cancelled again', async () => {
    const { customer, product, order } = await setup(10, 3);
    expect((await env.cancel(customer, order.id)).status).toBe(200);
    const again = await env.cancel(customer, order.id);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('order_already_cancelled');
    expect(await env.stockOf(product.id)).toBe(10);
  });

  it('refuses to pay a cancelled order', async () => {
    const { customer, order } = await setup();
    await env.cancel(customer, order.id);
    const reply = await env.pay(customer, order.id);
    expect(reply.status).toBe(409);
    expect(reply.body.error.code).toBe('order_cancelled');
  });

  it('returns all products of a multi-item order to stock', async () => {
    const admin = await env.admin();
    const customer = await env.registerCustomer();
    const a = await env.createProduct(admin, { stock: 5 });
    const b = await env.createProduct(admin, { stock: 8 });
    await env.addToCart(customer, a.id, 5);
    await env.addToCart(customer, b.id, 2);
    const order = (await env.checkout(customer)).body;
    await env.cancel(customer, order.id);
    expect(await env.stockOf(a.id)).toBe(5);
    expect(await env.stockOf(b.id)).toBe(8);
  });

  it('lets the released goods be bought by someone else', async () => {
    const { customer, product, order } = await setup(3, 3);
    const other = await env.registerCustomer();
    expect((await env.addToCart(other, product.id, 1)).status).toBe(201);
    expect((await env.checkout(other)).status).toBe(409); // sold out while the order is unpaid
    await env.cancel(customer, order.id);
    expect((await env.checkout(other)).status).toBe(201);
  });

  it("does not let a customer cancel someone else's order, but an administrator may", async () => {
    const { admin, customer, product, order } = await setup(10, 3);
    const stranger = await env.registerCustomer();
    expect((await env.cancel(stranger, order.id)).status).toBe(404);
    expect(await env.stockOf(product.id)).toBe(7);

    expect((await env.cancel(admin, order.id)).status).toBe(200);
    expect(await env.stockOf(product.id)).toBe(10);
    expect((await env.call('GET', `/orders/${order.id}`, { token: customer.token })).body.status).toBe('cancelled');
  });

  it('returns 404 for unknown orders', async () => {
    const customer = await env.registerCustomer();
    expect((await env.cancel(customer, '00000000-0000-4000-8000-000000000000')).status).toBe(404);
  });

  it('stays consistent when payment and cancellation race', async () => {
    const admin = await env.admin();
    for (let round = 0; round < 5; round++) {
      const customer = await env.registerCustomer();
      const product = await env.createProduct(admin, { stock: 5 });
      const order = await env.placeOrder(customer, product.id, 2);

      const [pay, cancel] = await Promise.all([env.pay(customer, order.id), env.cancel(customer, order.id)]);
      const final = (await env.call('GET', `/orders/${order.id}`, { token: customer.token })).body.status;
      const stock = await env.stockOf(product.id);

      // cancellation always wins in the end: either before the payment (pay is refused),
      // or after it (the payment is refunded)
      expect(final).toBe('cancelled');
      expect(cancel.status).toBe(200);
      expect([200, 409]).toContain(pay.status);
      expect(stock).toBe(5);
      const refunds = await env.application.pool.query('SELECT 1 FROM refunds WHERE order_id = $1', [order.id]);
      expect(refunds.rowCount).toBe(pay.status === 200 ? 1 : 0);
    }
  });

  it('cancels concurrently only once', async () => {
    const { customer, product, order } = await setup(10, 3);
    const replies = await Promise.all([1, 2, 3].map(() => env.cancel(customer, order.id)));
    expect(replies.filter((r) => r.status === 200)).toHaveLength(1);
    expect(await env.stockOf(product.id)).toBe(10);
  });
});
