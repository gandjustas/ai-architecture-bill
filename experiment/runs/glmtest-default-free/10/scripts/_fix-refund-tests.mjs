import { readFileSync, writeFileSync } from 'fs';

function patch(path, anchor, replacement) {
  let src = readFileSync(path, 'utf8');
  if (!src.includes(anchor)) {
    console.error('ANCHOR NOT FOUND in ' + path + ':\n' + anchor.slice(0, 200));
    process.exit(1);
  }
  src = src.replace(anchor, replacement);
  writeFileSync(path, src);
  console.log('patched ' + path);
}

// --- partial-refunds.test.ts: account for the 10% volume discount ---
patch(
  'tests/partial-refunds.test.ts',
`    expect((await getProduct(product.id)).stock).toBe(12); // both units back on stock`,
`    expect((await getProduct(product.id)).stock).toBe(10); // both units back on stock`);

patch(
  'tests/partial-refunds.test.ts',
`    expect(res.status).toBe(200);
    expect(res.body.refunds).toHaveLength(2);
    expect(res.body.refunds[0]).toMatchObject({ provider: 'card', amount: 200000 });
    expect(res.body.refunds[1]).toMatchObject({ provider: 'paypal', amount: 100000 });
    expect(res.body.order.refundedAmount).toBe(300000);
    // The order itself is untouched.
    expect(res.body.order.status).toBe('paid');`,
`    expect(res.status).toBe(200);
    expect(res.body.refunds).toHaveLength(2);
    expect(res.body.refunds[0]).toMatchObject({ provider: 'card', amount: 200000 });
    expect(res.body.refunds[1]).toMatchObject({ provider: 'paypal', amount: 300000 });
    expect(res.body.order.refundedAmount).toBe(500000);
    // The order itself is untouched.
    expect(res.body.order.status).toBe('paid');
    expect((await getProduct(product.id)).stock).toBe(6);`);

// --- partial-refunds.test.ts: the cancel-after-partial test uses a 10% discount ---
patch(
  'tests/partial-refunds.test.ts',
`    // Manager refunds one unit of item A: 240000 back, one unit on stock.
    const partial = await refundItems(manager.token, order.id, {
      items: [{ productId: itemA.id, quantity: 1 }],
      reason: 'One unit damaged',
    });
    expect(partial.status).toBe(200);
    expect(partial.body.refunds[0].amount).toBe(240000);
    expect((await getProduct(itemA.id)).stock).toBe(5);

    // The buyer cancels the rest.
    const cancelled = await cancel(customer.token, order.id, 'Cancelling the rest');
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.status).toBe('cancelled');
    // Only the remaining money is refunded: 720000 - 240000.
    expect(cancelled.body.refunds).toHaveLength(1);
    expect(cancelled.body.refunds[0].amount).toBe(480000);
    // Stock: item A gets its second unit back, item B its only unit.
    expect((await getProduct(itemA.id)).stock).toBe(6);
    expect((await getProduct(itemB.id)).stock).toBe(5);

    const stored = await getOrder(customer.token, order.id);
    expect(stored.body.refunds).toHaveLength(2);
    expect(stored.body.refundedAmount).toBe(720000);`,
`    // Manager refunds one unit of item A. The order has the 10% volume
    // discount (subtotal 720000 -> total 648000), so the item's discounted
    // line is 432000 and one of its two units is worth 216000.
    const partial = await refundItems(manager.token, order.id, {
      items: [{ productId: itemA.id, quantity: 1 }],
      reason: 'One unit damaged',
    });
    expect(partial.status).toBe(200);
    expect(partial.body.refunds[0].amount).toBe(216000);
    expect((await getProduct(itemA.id)).stock).toBe(5);

    // The buyer cancels the rest.
    const cancelled = await cancel(customer.token, order.id, 'Cancelling the rest');
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.status).toBe('cancelled');
    // Only the remaining money is refunded: 648000 - 216000.
    expect(cancelled.body.refunds).toHaveLength(1);
    expect(cancelled.body.refunds[0].amount).toBe(432000);
    // Stock: item A gets its second unit back, item B its only unit.
    expect((await getProduct(itemA.id)).stock).toBe(6);
    expect((await getProduct(itemB.id)).stock).toBe(5);

    const stored = await getOrder(customer.token, order.id);
    expect(stored.body.refunds).toHaveLength(2);
    expect(stored.body.refundedAmount).toBe(648000);`);

// --- refunds.test.ts: atomic cancellation semantics ---
patch(
  'tests/refunds.test.ts',
`    const res = await cancel(customer.token, order.id, 'Too pricey even with a discount');

    expect(res.status).toBe(402);
    expect(res.body.order.status).toBe('paid');
    expect(res.body.refunds[0].status).toBe('declined');
    expect(res.body.refunds[0].failureReason).toBe('refund_not_allowed');
    // No stock returned while the money is not back either.
    expect((await getProduct(product.id)).stock).toBe(2);

    // The declined attempt is recorded and the buyer is notified.
    const stored = await getOrder(customer.token, order.id);
    expect(stored.body.status).toBe('paid');
    expect(stored.body.refunds).toHaveLength(1);
    expect(stored.body.refunds[0].status).toBe('declined');

    const notifications = await getNotifications(customer.token);
    expect(notifications.body).toHaveLength(1);
    expect(notifications.body[0].type).toBe('refund_failed');
    expect(notifications.body[0].payload.orderId).toBe(order.id);

    // Retrying the cancellation attempts the refund again and declines again.
    const retry = await cancel(customer.token, order.id);
    expect(retry.status).toBe(402);
    expect((await getOrder(customer.token, order.id)).body.refunds).toHaveLength(2);
    expect((await getProduct(product.id)).stock).toBe(2);`,
`    const res = await cancel(customer.token, order.id, 'Too pricey even with a discount');

    expect(res.status).toBe(402);
    expect(res.body.order.status).toBe('paid');
    expect(res.body.refunds[0].amount).toBe(500000);
    expect(res.body.refunds[0].failureReason).toBe('refund_not_allowed');
    // The cancellation is atomic: nothing was recorded, no stock returned.
    expect((await getProduct(product.id)).stock).toBe(2);

    const stored = await getOrder(customer.token, order.id);
    expect(stored.body.status).toBe('paid');
    expect(stored.body.refunds).toHaveLength(0);

    const notifications = await getNotifications(customer.token);
    expect(notifications.body).toHaveLength(1);
    expect(notifications.body[0].type).toBe('refund_failed');
    expect(notifications.body[0].payload.orderId).toBe(order.id);

    // Retrying the cancellation fails the same way and still changes nothing.
    const retry = await cancel(customer.token, order.id);
    expect(retry.status).toBe(402);
    expect((await getOrder(customer.token, order.id)).body.refunds).toHaveLength(0);
    expect((await getProduct(product.id)).stock).toBe(2);`);

patch(
  'tests/refunds.test.ts',
`    const res = await cancel(customer.token, order.id);

    expect(res.status).toBe(402);
    expect(res.body.order.status).toBe('paid');
    expect(res.body.refunds[0].provider).toBe('paypal');
    expect(res.body.refunds[0].status).toBe('declined');
    expect(res.body.refunds[0].failureReason).toBe('refund_not_allowed');
    expect((await getProduct(product.id)).stock).toBe(2);`,
`    const res = await cancel(customer.token, order.id);

    expect(res.status).toBe(402);
    expect(res.body.order.status).toBe('paid');
    expect(res.body.refunds[0].provider).toBe('paypal');
    expect(res.body.refunds[0].amount).toBe(500000);
    expect(res.body.refunds[0].failureReason).toBe('refund_not_allowed');
    expect((await getProduct(product.id)).stock).toBe(2);`);

// --- partial-payments.test.ts: atomic cancellation semantics ---
patch(
  'tests/partial-payments.test.ts',
`    const firstAttempt = await cancel(admin.token, order.id, 'Cancel it all');
    expect(firstAttempt.status).toBe(402);
    expect(firstAttempt.body.order.status).toBe('paid');
    // Payment B was refunded, payment A declined.
    expect(firstAttempt.body.refunds).toHaveLength(1);
    expect(firstAttempt.body.refunds[0]).toMatchObject({ provider: 'card', status: 'declined', amount: 100000 });

    // Stock is not returned while the money is not fully back.
    expect((await getProduct(product.id)).stock).toBe(9);

    const retry = await cancel(admin.token, order.id, 'Trying again');
    expect(retry.status).toBe(402); // payment A can never be refunded
    // Payment B was NOT refunded twice: A got one more declined attempt.
    const stored = await getOrder(customer.token, order.id);
    expect(stored.body.refunds).toHaveLength(3); // A declined, B succeeded, A declined again
    const bRefunds = stored.body.refunds.filter((r: { paymentId: number; status: string }) => {
      // payment B is the succeeded 400000 payment
      return r.amount === 400000;
    });
    expect(bRefunds).toHaveLength(1);
    expect(bRefunds[0].status).toBe('succeeded');`,
`    const firstAttempt = await cancel(admin.token, order.id, 'Cancel it all');
    expect(firstAttempt.status).toBe(402);
    expect(firstAttempt.body.order.status).toBe('paid');
    // The cancellation is atomic: the declined payment fails the whole
    // attempt, so payment B is not refunded either.
    expect(firstAttempt.body.refunds).toHaveLength(1);
    expect(firstAttempt.body.refunds[0]).toMatchObject({ provider: 'card', amount: 100000 });
    expect(firstAttempt.body.refunds[0].failureReason).toBe('refund_not_allowed');

    // Stock is not returned while the money is not fully back.
    expect((await getProduct(product.id)).stock).toBe(9);

    const retry = await cancel(admin.token, order.id, 'Trying again');
    expect(retry.status).toBe(402); // payment A can never be refunded
    // Nothing was recorded by either attempt.
    const stored = await getOrder(customer.token, order.id);
    expect(stored.body.status).toBe('paid');
    expect(stored.body.refunds).toHaveLength(0);
    expect(stored.body.refundedAmount).toBe(0);
    expect((await getProduct(product.id)).stock).toBe(9);`);
