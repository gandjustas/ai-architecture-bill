import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { TestEnv } from './helpers/harness';

describe('checkout', () => {
  let env: TestEnv;
  beforeAll(async () => {
    env = await TestEnv.start();
  });
  afterAll(() => env.stop());
  beforeEach(() => env.reset());

  it('turns the cart into a pending order, writes off stock and empties the cart', async () => {
    const admin = await env.admin();
    const customer = await env.registerCustomer();
    const pen = await env.createProduct(admin, { name: 'Pen', priceKopecks: 1999, stock: 10 });
    const book = await env.createProduct(admin, { name: 'Book', priceKopecks: 45050, stock: 4 });
    await env.addToCart(customer, pen.id, 3);
    await env.addToCart(customer, book.id, 4);

    const reply = await env.checkout(customer);
    expect(reply.status).toBe(201);
    expect(reply.body).toMatchObject({
      userId: customer.id,
      status: 'pending',
      totalKopecks: 3 * 1999 + 4 * 45050,
      paidAt: null,
      cancelledAt: null,
    });
    expect(reply.body.items).toEqual([
      { productId: pen.id, productName: 'Pen', unitPriceKopecks: 1999, quantity: 3, returnedQuantity: 0, lineTotalKopecks: 5997 },
      { productId: book.id, productName: 'Book', unitPriceKopecks: 45050, quantity: 4, returnedQuantity: 0, lineTotalKopecks: 180200 },
    ]);

    expect(await env.stockOf(pen.id)).toBe(7);
    expect(await env.stockOf(book.id)).toBe(0);
    expect((await env.call('GET', '/cart', { token: customer.token })).body.items).toEqual([]);
  });

  it('rejects an empty cart', async () => {
    const customer = await env.registerCustomer();
    const reply = await env.checkout(customer);
    expect(reply.status).toBe(400);
    expect(reply.body.error.code).toBe('cart_empty');
  });

  it('fails as a whole when one product lacks stock: nothing is written off, cart is kept', async () => {
    const admin = await env.admin();
    const customer = await env.registerCustomer();
    const plenty = await env.createProduct(admin, { stock: 10 });
    const scarce = await env.createProduct(admin, { stock: 2 });
    await env.addToCart(customer, plenty.id, 5);
    await env.addToCart(customer, scarce.id, 3);

    const reply = await env.checkout(customer);
    expect(reply.status).toBe(409);
    expect(reply.body.error.code).toBe('insufficient_stock');

    expect(await env.stockOf(plenty.id)).toBe(10);
    expect(await env.stockOf(scarce.id)).toBe(2);
    expect((await env.call('GET', '/cart', { token: customer.token })).body.items).toHaveLength(2);
    expect((await env.call('GET', '/orders', { token: customer.token })).body).toEqual([]);
  });

  it('can buy exactly the remaining stock', async () => {
    const admin = await env.admin();
    const customer = await env.registerCustomer();
    const pen = await env.createProduct(admin, { stock: 3 });
    await env.placeOrder(customer, pen.id, 3);
    expect(await env.stockOf(pen.id)).toBe(0);
  });

  it('keeps the purchase price and name in the order when the catalog changes later', async () => {
    const admin = await env.admin();
    const customer = await env.registerCustomer();
    const pen = await env.createProduct(admin, { name: 'Pen', priceKopecks: 100, stock: 10 });
    const order = await env.placeOrder(customer, pen.id, 2);
    await env.call('PATCH', `/products/${pen.id}`, {
      token: admin.token,
      body: { name: 'Gold pen', priceKopecks: 99900 },
    });

    const fetched = await env.call('GET', `/orders/${order.id}`, { token: customer.token });
    expect(fetched.body.totalKopecks).toBe(200);
    expect(fetched.body.items[0]).toMatchObject({ productName: 'Pen', unitPriceKopecks: 100 });
  });

  it('never oversells under concurrent checkouts of the last unit', async () => {
    const admin = await env.admin();
    const pen = await env.createProduct(admin, { stock: 1 });
    const customers = await Promise.all(Array.from({ length: 6 }, () => env.registerCustomer()));
    for (const customer of customers) {
      expect((await env.addToCart(customer, pen.id, 1)).status).toBe(201);
    }

    const replies = await Promise.all(customers.map((customer) => env.checkout(customer)));
    expect(replies.filter((r) => r.status === 201)).toHaveLength(1);
    expect(replies.filter((r) => r.status === 409)).toHaveLength(5);
    expect(await env.stockOf(pen.id)).toBe(0);
  });

  it('keeps stock consistent when checkouts of overlapping products run concurrently', async () => {
    const admin = await env.admin();
    const a = await env.createProduct(admin, { stock: 100 });
    const b = await env.createProduct(admin, { stock: 100 });
    const customers = await Promise.all(Array.from({ length: 6 }, () => env.registerCustomer()));
    // opposite insertion order would deadlock without a stable lock order
    for (const [index, customer] of customers.entries()) {
      const [first, second] = index % 2 === 0 ? [a, b] : [b, a];
      await env.addToCart(customer, first.id, 2);
      await env.addToCart(customer, second.id, 3);
    }
    const replies = await Promise.all(customers.map((customer) => env.checkout(customer)));
    expect(replies.every((r) => r.status === 201)).toBe(true);
    // each product is bought 3 times x2 and 3 times x3 = 15 units
    expect(await env.stockOf(a.id)).toBe(85);
    expect(await env.stockOf(b.id)).toBe(85);
  });
});
