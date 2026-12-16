import { describe, expect, it } from 'vitest';
import {
  addToCart,
  cancel,
  checkout,
  createAdmin,
  createProduct,
  getCart,
  getOrder,
  getProduct,
  goodCard,
  pay,
  registerUser,
  startPaypal,
} from './helpers';

interface ItemSpec {
  price: number;
  currency?: 'RUB' | 'USD' | 'EUR';
  quantity?: number;
}

/** Creates products, fills the cart and checks out; returns the created order. */
async function setupOrder(items: ItemSpec[]) {
  const admin = await createAdmin();
  const customer = await registerUser();
  const products = [];
  for (const item of items) {
    const product = await createProduct(admin.token, {
      name: `Item for ${item.price} ${item.currency ?? 'RUB'}`,
      price: item.price,
      currency: item.currency ?? 'RUB',
      stock: 10,
    });
    products.push(product);
    await addToCart(customer.token, product.id, item.quantity ?? 1);
  }
  const order = await checkout(customer.token);
  return { admin, customer, products, order };
}

describe('minimum payable amount (100 RUB / 2 USD / 2 EUR)', () => {
  it('rejects paying an order below 100 RUB', async () => {
    const { customer, products, order } = await setupOrder([{ price: 5000 }]); // 50 RUB

    const res = await pay(customer.token, order.id, goodCard);

    expect(res.status).toBe(422);
    expect(res.body.error).toMatch(/minimum payable/i);
    expect(res.body).toMatchObject({ total: 5000, currency: 'RUB', minimum: 10000 });

    // No payment attempt was recorded, the order is still payable-in-principle.
    const stored = await getOrder(customer.token, order.id);
    expect(stored.body.status).toBe('pending_payment');
    expect(stored.body.payments).toHaveLength(0);
    // Stock stays deducted while the order is alive.
    expect((await getProduct(products[0].id)).stock).toBe(9);
  });

  it('allows paying exactly the minimum of 100 RUB', async () => {
    const { customer, order } = await setupOrder([{ price: 10000 }]); // exactly 100 RUB

    const res = await pay(customer.token, order.id, goodCard);

    expect(res.status).toBe(200);
    expect(res.body.order.status).toBe('paid');
  });

  it('also blocks PayPal sessions for too-small orders', async () => {
    const { customer, order } = await setupOrder([{ price: 5000 }]); // 50 RUB

    const res = await startPaypal(customer.token, order.id);

    expect(res.status).toBe(422);
    expect(res.body.approvalToken).toBeUndefined();
    expect((await getOrder(customer.token, order.id)).body.payments).toHaveLength(0);
  });

  it('enforces the equivalents for USD and EUR, both directions of the boundary', async () => {
    const cases = [
      { currency: 'USD' as const, below: 199, atMinimum: 200 }, // $1.99 vs $2.00
      { currency: 'EUR' as const, below: 199, atMinimum: 200 }, // €1.99 vs €2.00
    ];

    for (const { currency, below, atMinimum } of cases) {
      const rejected = await setupOrder([{ price: below, currency }]);
      const rejectedRes = await pay(rejected.customer.token, rejected.order.id, goodCard);
      expect(rejectedRes.status, `${currency} ${below}`).toBe(422);
      expect(rejectedRes.body).toMatchObject({ total: below, currency, minimum: 200 });

      const accepted = await setupOrder([{ price: atMinimum, currency }]);
      const acceptedRes = await pay(accepted.customer.token, accepted.order.id, goodCard);
      expect(acceptedRes.status, `${currency} ${atMinimum}`).toBe(200);
      expect(acceptedRes.body.order.status).toBe('paid');
    }
  });

  it('applies to the whole order total, not to individual items', async () => {
    // Two cheap items that together cross the threshold.
    const enough = await setupOrder([
      { price: 6000 },
      { price: 7000 },
    ]);
    const enoughRes = await pay(enough.customer.token, enough.order.id, goodCard);
    expect(enoughRes.status).toBe(200); // 130 RUB >= 100 RUB

    // Two cheap items that together stay below it.
    const tooSmall = await setupOrder([
      { price: 5000 },
      { price: 4000 },
    ]);
    const tooSmallRes = await pay(tooSmall.customer.token, tooSmall.order.id, goodCard);
    expect(tooSmallRes.status).toBe(422); // 90 RUB < 100 RUB
    expect(tooSmallRes.body.total).toBe(9000);
  });

  it('does not prevent cancelling a too-small unpaid order', async () => {
    const { customer, products, order } = await setupOrder([{ price: 5000 }]); // 50 RUB

    const res = await cancel(customer.token, order.id);

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('cancelled');
    expect((await getProduct(products[0].id)).stock).toBe(10);
    expect(await getCart(customer.token)).toEqual({ items: [], total: 0, totalsByCurrency: {} });
  });
});
