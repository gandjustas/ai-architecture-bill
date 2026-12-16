import { describe, expect, it } from 'vitest';
import {
  addToCart,
  cancel,
  checkout,
  createAdmin,
  createProduct,
  getOrder,
  getProduct,
  goodCard,
  pay,
  refundItems,
  registerUser,
  startPaypal,
  capturePaypal,
  paypalAccount,
} from './helpers';

async function setupTwoItemOrder() {
  const admin = await createAdmin(); // moscow
  const manager = await registerUser({ role: 'manager', region: 'moscow' });
  const customer = await registerUser({ region: 'moscow' });
  const itemA = await createProduct(admin.token, { name: 'Chair', price: 300000, stock: 5 });
  const itemB = await createProduct(admin.token, { name: 'Table', price: 300000, stock: 5 });
  await addToCart(customer.token, itemA.id, 1);
  await addToCart(customer.token, itemB.id, 1);
  const order = await checkout(customer.token, { promoCode: 'SALE20' }); // subtotal 600000, total 480000
  await pay(customer.token, order.id, goodCard);
  return { admin, manager, customer, itemA, itemB, order };
}

describe('POST /api/orders/:id/refund (partial refunds)', () => {
  it('refunds one item with the order discount applied and returns it to stock', async () => {
    const { manager, customer, itemA, order } = await setupTwoItemOrder();

    const res = await refundItems(manager.token, order.id, {
      items: [{ productId: itemA.id, quantity: 1 }],
      reason: 'Damaged in transit',
    });

    expect(res.status).toBe(200);
    expect(res.body.refunds).toHaveLength(1);
    expect(res.body.refunds[0]).toMatchObject({
      provider: 'card',
      amount: 240000, // 300000 minus the 20% order discount
      status: 'succeeded',
      reason: 'Damaged in transit',
    });
    expect(res.body.refunds[0].items).toEqual([{ productId: itemA.id, quantity: 1 }]);
    expect(res.body.order.status).toBe('paid'); // not cancelled
    expect(res.body.order.paidAmount).toBe(480000);
    expect(res.body.order.refundedAmount).toBe(240000);

    // The returned item is back on stock immediately (5 = 5 - 1 sold + 1 refunded).
    expect((await getProduct(itemA.id)).stock).toBe(5);

    const stored = await getOrder(customer.token, order.id);
    expect(stored.body.refunds).toHaveLength(1);
    expect(stored.body.refunds[0].items).toEqual([{ productId: itemA.id, quantity: 1 }]);
  });

  it('lets several refund operations accumulate without exceeding the item money', async () => {
    const admin = await createAdmin();
    const manager = await registerUser({ role: 'manager' });
    const customer = await registerUser();
    const product = await createProduct(admin.token, { name: 'Mug', price: 240000, stock: 10 });
    await addToCart(customer.token, product.id, 2); // total 480000
    const order = await checkout(customer.token);
    await pay(customer.token, order.id, goodCard);

    const first = await refundItems(manager.token, order.id, {
      items: [{ productId: product.id, quantity: 1 }],
    });
    expect(first.status).toBe(200);
    expect(first.body.refunds[0].amount).toBe(240000);

    const second = await refundItems(manager.token, order.id, {
      items: [{ productId: product.id, quantity: 1 }],
    });
    expect(second.status).toBe(200);
    expect(second.body.refunds[0].amount).toBe(240000);
    expect(second.body.order.refundedAmount).toBe(480000);

    // No units left to refund.
    const third = await refundItems(manager.token, order.id, {
      items: [{ productId: product.id, quantity: 1 }],
    });
    expect(third.status).toBe(409);
    expect(third.body.available).toBe(0);
    expect((await getProduct(product.id)).stock).toBe(10); // both units back on stock
  });

  it('distributes the refund across several payments chronologically', async () => {
    const admin = await createAdmin();
    const manager = await registerUser({ role: 'manager' });
    const customer = await registerUser();
    const product = await createProduct(admin.token, { name: 'Screen', price: 500000, stock: 5 });
    await addToCart(customer.token, product.id, 1);
    const order = await checkout(customer.token); // 500000

    await pay(customer.token, order.id, { ...goodCard, amount: 200000 }); // card
    const session = await startPaypal(customer.token, order.id); // paypal for 300000
    await capturePaypal(customer.token, order.id, {
      approvalToken: session.body.approvalToken,
      ...paypalAccount,
    });

    const res = await refundItems(manager.token, order.id, {
      items: [{ productId: product.id, quantity: 1 }],
    });

    expect(res.status).toBe(200);
    expect(res.body.refunds).toHaveLength(2);
    expect(res.body.refunds[0]).toMatchObject({ provider: 'card', amount: 200000 });
    expect(res.body.refunds[1]).toMatchObject({ provider: 'paypal', amount: 300000 });
    expect(res.body.order.refundedAmount).toBe(500000);
    // The order itself is untouched.
    expect(res.body.order.status).toBe('paid');
    expect((await getProduct(product.id)).stock).toBe(5); // 5 - 1 sold + 1 refunded
  });

  it('fails atomically when a payment refund declines', async () => {
    const admin = await createAdmin();
    const manager = await registerUser({ role: 'manager' });
    const customer = await registerUser();
    const product = await createProduct(admin.token, { name: 'Gadget', price: 100000, stock: 5 });
    await addToCart(customer.token, product.id, 1);
    const order = await checkout(customer.token);
    await pay(customer.token, order.id, { method: 'card', cardNumber: '4242424242421111', expiry: '12/30', cvv: '123' });

    const res = await refundItems(manager.token, order.id, {
      items: [{ productId: product.id, quantity: 1 }],
      reason: 'Defective',
    });

    expect(res.status).toBe(402);
    expect(res.body.declined[0]).toMatchObject({ failureReason: 'refund_not_allowed', amount: 100000 });

    // Nothing was recorded and the stock is untouched.
    const stored = await getOrder(customer.token, order.id);
    expect(stored.body.refunds).toHaveLength(0);
    expect(stored.body.refundedAmount).toBe(0);
    expect((await getProduct(product.id)).stock).toBe(4);
  });

  it('is restricted to managers and admins of the order region', async () => {
    const admin = await createAdmin(); // moscow
    const customer = await registerUser({ region: 'moscow' });
    const support = await registerUser({ role: 'support', region: 'moscow' });
    const managerSpb = await registerUser({ role: 'manager', region: 'spb' });
    const product = await createProduct(admin.token, { price: 100000, stock: 3 });
    await addToCart(customer.token, product.id, 1);
    const order = await checkout(customer.token);
    await pay(customer.token, order.id, goodCard);

    const byCustomer = await refundItems(customer.token, order.id, {
      items: [{ productId: product.id, quantity: 1 }],
    });
    expect(byCustomer.status).toBe(403);

    const bySupport = await refundItems(support.token, order.id, {
      items: [{ productId: product.id, quantity: 1 }],
    });
    expect(bySupport.status).toBe(403);

    const byForeignManager = await refundItems(managerSpb.token, order.id, {
      items: [{ productId: product.id, quantity: 1 }],
    });
    expect(byForeignManager.status).toBe(404);

    const byAdmin = await refundItems(admin.token, order.id, {
      items: [{ productId: product.id, quantity: 1 }],
    });
    expect(byAdmin.status).toBe(200);
  });

  it('validates the request', async () => {
    const admin = await createAdmin();
    const manager = await registerUser({ role: 'manager' });
    const customer = await registerUser();
    const product = await createProduct(admin.token, { price: 100000, stock: 3 });
    const stranger = await createProduct(admin.token, { price: 100000, stock: 3 });
    await addToCart(customer.token, product.id, 1);
    const order = await checkout(customer.token);
    await pay(customer.token, order.id, goodCard);

    const notInOrder = await refundItems(manager.token, order.id, {
      items: [{ productId: stranger.id, quantity: 1 }],
    });
    expect(notInOrder.status).toBe(400);

    const tooMany = await refundItems(manager.token, order.id, {
      items: [{ productId: product.id, quantity: 5 }],
    });
    expect(tooMany.status).toBe(409);
    expect(tooMany.body.available).toBe(1);

    const empty = await refundItems(manager.token, order.id, { items: [] });
    expect(empty.status).toBe(400);
  });

  it('rejects refunds for orders without successful payments and for cancelled orders', async () => {
    const admin = await createAdmin();
    const manager = await registerUser({ role: 'manager' });
    const customer = await registerUser();
    const product = await createProduct(admin.token, { price: 100000, stock: 3 });

    await addToCart(customer.token, product.id, 1);
    const unpaid = await checkout(customer.token);
    const unpaidRes = await refundItems(manager.token, unpaid.id, {
      items: [{ productId: product.id, quantity: 1 }],
    });
    expect(unpaidRes.status).toBe(409);

    await cancel(customer.token, unpaid.id, 'Never mind');
    const cancelledRes = await refundItems(manager.token, unpaid.id, {
      items: [{ productId: product.id, quantity: 1 }],
    });
    expect(cancelledRes.status).toBe(409);
  });

  it('cancelling after a partial refund returns only the remainder', async () => {
    const admin = await createAdmin();
    const manager = await registerUser({ role: 'manager' });
    const customer = await registerUser();
    const itemA = await createProduct(admin.token, { name: 'Chair', price: 240000, stock: 4 });
    const itemB = await createProduct(admin.token, { name: 'Desk', price: 240000, stock: 4 });
    await addToCart(customer.token, itemA.id, 2);
    await addToCart(customer.token, itemB.id, 1);
    const order = await checkout(customer.token); // 720000
    await pay(customer.token, order.id, goodCard);

    // Manager refunds one unit of item A. The order has the 10% volume
    // discount (subtotal 720000 -> total 648000), so the item's discounted
    // line is 432000 and one of its two units is worth 216000.
    const partial = await refundItems(manager.token, order.id, {
      items: [{ productId: itemA.id, quantity: 1 }],
      reason: 'One unit damaged',
    });
    expect(partial.status).toBe(200);
    expect(partial.body.refunds[0].amount).toBe(216000);
    expect((await getProduct(itemA.id)).stock).toBe(3); // 4 - 2 sold + 1 refunded

    // The buyer cancels the rest.
    const cancelled = await cancel(customer.token, order.id, 'Cancelling the rest');
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.status).toBe('cancelled');
    // The cancellation refunds only the remainder (the response lists all
    // refunds of the order: the partial one + this one).
    expect(cancelled.body.refunds).toHaveLength(2);
    expect(cancelled.body.refunds[1].amount).toBe(432000);
    // Stock: item A gets its second unit back, item B its only unit.
    expect((await getProduct(itemA.id)).stock).toBe(4);
    expect((await getProduct(itemB.id)).stock).toBe(4);

    const stored = await getOrder(customer.token, order.id);
    expect(stored.body.refunds).toHaveLength(2);
    expect(stored.body.refundedAmount).toBe(648000);
  });
});
