import assert from 'node:assert/strict';
import test from 'node:test';
import { Cart } from '../src/contexts/orders/domain/cart';
import { Order, OrderItem } from '../src/contexts/orders/domain/order';
import { capDiscountPercent, resolveDiscount } from '../src/contexts/orders/domain/discount';

/** All fixtures place orders into the default region with a delivery address. */
function place(id: string, userId: string, items: OrderItem[], options: Record<string, unknown> = {}) {
  return Order.place(id, userId, items, {
    deliveryAddress: { region: 'msk', address: 'Tverskaya 1' },
    ...options,
  });
}
import { validateCardNumber, luhnValid, validatePaymentMethod, validatePaypalAccount, validateChargeableAmount } from '../src/contexts/payments/domain/payment';
import { validateCurrency } from '../src/shared/money';
import { HmacTokenService } from '../src/contexts/users/infrastructure/hmac-token-service';
import { ConflictError, ValidationError } from '../src/shared/errors';

test('domain: order state transitions', async (t) => {
  const items: OrderItem[] = [
    { productId: 'p1', title: 'Widget', unitPriceMinorUnits: 15000, quantity: 2, currency: 'RUB' },
    { productId: 'p2', title: 'Gadget', unitPriceMinorUnits: 25050, quantity: 1, currency: 'RUB' },
  ];

  await t.test('total is computed from items in minor units', () => {
    const order = place('o1', 'u1', items);
    assert.equal(order.subtotalMinorUnits, 55050);
    assert.equal(order.totalMinorUnits, 55050);
    assert.equal(order.status, 'pending');
    assert.equal(order.currency, 'RUB');
    // Below the volume threshold and no promo code: no discount.
    assert.equal(order.discountPercent, 0);
    assert.equal(order.discountMinorUnits, 0);
    assert.equal(order.discountSource, null);
  });

  await t.test('a promo code is resolved into a discount at placement', () => {
    const order = place('o1', 'u1', items, {
      promoCode: 'sale20',
      deliveryAddress: { region: 'msk', address: 'Tverskaya 1' },
    });
    assert.equal(order.subtotalMinorUnits, 55050);
    assert.equal(order.discountPercent, 20);
    assert.equal(order.discountSource, 'promo');
    assert.equal(order.discountMinorUnits, 11010);
    assert.equal(order.totalMinorUnits, 44040);
  });

  await t.test('an order must have at least one item', () => {
    assert.throws(() => place('o1', 'u1', []), ValidationError);
  });

  await t.test('an order cannot mix currencies', () => {
    const mixed: OrderItem[] = [
      { productId: 'p1', title: 'Widget', unitPriceMinorUnits: 15000, quantity: 1, currency: 'RUB' },
      { productId: 'p2', title: 'Gadget', unitPriceMinorUnits: 999, quantity: 1, currency: 'USD' },
    ];
    assert.throws(() => place('o1', 'u1', mixed), ConflictError);
  });

  await t.test('item currency must be a supported code', () => {
    const bad = [
      { productId: 'p1', title: 'Widget', unitPriceMinorUnits: 15000, quantity: 1, currency: 'GBP' },
    ];
    assert.throws(
      () => place('o1', 'u1', bad as unknown as OrderItem[]),
      ValidationError,
    );
    assert.throws(() => validateCurrency('GBP'), ValidationError);
    assert.throws(() => validateCurrency(undefined), ValidationError);
    assert.equal(validateCurrency('EUR'), 'EUR');
  });

  await t.test('pending -> paid', () => {
    const order = place('o1', 'u1', items);
    order.markPaid();
    assert.equal(order.status, 'paid');
    assert.throws(() => order.markPaid(), ConflictError);
  });

  await t.test('paid -> cancelled keeps the reason', () => {
    const order = place('o1', 'u1', items);
    order.markPaid();
    order.cancel('customer changed their mind');
    assert.equal(order.status, 'cancelled');
    assert.equal(order.cancellationReason, 'customer changed their mind');
  });

  await t.test('pending -> cancelled', () => {
    const order = place('o1', 'u1', items);
    order.cancel('duplicate order');
    assert.equal(order.status, 'cancelled');
    assert.equal(order.cancellationReason, 'duplicate order');
    assert.throws(() => order.cancel('again'), ConflictError);
    assert.throws(() => order.markPaid(), ConflictError);
  });

  await t.test('cancellation requires a non-empty reason', () => {
    const order = place('o1', 'u1', items);
    assert.throws(() => order.cancel('   '), ValidationError);
    assert.throws(() => order.cancel(undefined as unknown as string), ValidationError);
    assert.equal(order.status, 'pending');
  });

  await t.test('assembly blocks cancellation for paid and pending orders', () => {
    const paid = place('o1', 'u1', items);
    paid.markPaid();
    paid.startAssembly();
    assert.equal(paid.assemblyStarted, true);
    assert.throws(() => paid.cancel('too late'), ConflictError);

    const pending = place('o2', 'u1', items);
    pending.startAssembly();
    assert.throws(() => pending.cancel('too late'), ConflictError);
    // ensureCancellable does not mutate anything.
    assert.equal(pending.status, 'pending');
    assert.equal(pending.cancellationReason, null);
  });

  await t.test('assembly starts once and only while pending or paid', () => {
    const order = place('o1', 'u1', items);
    order.startAssembly();
    assert.throws(() => order.startAssembly(), ConflictError);
    // Payment is still allowed after assembly has started.
    order.markPaid();
    assert.equal(order.status, 'paid');

    const delivered = place('o3', 'u1', items);
    delivered.markPaid();
    delivered.markDelivered();
    assert.throws(() => delivered.startAssembly(), ConflictError);
  });

  await t.test('paid -> delivered; a delivered order can no longer be cancelled', () => {
    const order = place('o1', 'u1', items);
    order.markPaid();
    order.markDelivered();
    assert.equal(order.status, 'delivered');
    assert.throws(() => order.cancel('reason'), ConflictError);
    assert.throws(() => order.markPaid(), ConflictError);
    assert.throws(() => order.markDelivered(), ConflictError);
  });

  await t.test('delivery requires a paid order', () => {
    const order = place('o1', 'u1', items);
    assert.throws(() => order.markDelivered(), ConflictError);
  });
});

test('domain: cart line merging and validation', async (t) => {
  await t.test('adding the same product merges quantities', () => {
    const cart = Cart.empty('u1');
    cart.add('p1', 1);
    cart.add('p1', 2);
    cart.add('p2', 1);
    assert.deepEqual(
      cart.items,
      [
        { productId: 'p1', quantity: 3 },
        { productId: 'p2', quantity: 1 },
      ],
    );
  });

  await t.test('quantity must be a positive integer', () => {
    const cart = Cart.empty('u1');
    assert.throws(() => cart.add('p1', 0), ValidationError);
    assert.throws(() => cart.add('p1', -1), ValidationError);
    assert.throws(() => cart.add('p1', 1.5), ValidationError);
  });

  await t.test('removing a missing line fails', () => {
    const cart = Cart.empty('u1');
    assert.throws(() => cart.remove('pX'), Error);
  });
});

test('domain: card number validation (Luhn)', async (t) => {
  await t.test('luhn check', () => {
    assert.equal(luhnValid('4242424242424242'), true);
    assert.equal(luhnValid('4000000000000002'), true);
    assert.equal(luhnValid('4242424242424241'), false);
  });

  await t.test('card normalization and rejection', () => {
    assert.equal(validateCardNumber(' 4242-4242-4242-4242 '), '4242424242424242');
    assert.throws(() => validateCardNumber('1234'), ValidationError);
    assert.throws(() => validateCardNumber('abcd-efgh-ijkl-mnop'), ValidationError);
    assert.throws(() => validateCardNumber(undefined), ValidationError);
  });
});

test('domain: payment method and PayPal account validation', async (t) => {
  await t.test('method must be card or paypal', () => {
    assert.equal(validatePaymentMethod('card'), 'card');
    assert.equal(validatePaymentMethod('paypal'), 'paypal');
    assert.throws(() => validatePaymentMethod('crypto'), ValidationError);
    assert.throws(() => validatePaymentMethod(undefined), ValidationError);
    assert.throws(() => validatePaymentMethod('CARD'), ValidationError);
  });

  await t.test('paypal account must be an email', () => {
    assert.equal(validatePaypalAccount('  Buyer@Example.com '), 'buyer@example.com');
    assert.throws(() => validatePaypalAccount('not-an-email'), ValidationError);
    assert.throws(() => validatePaypalAccount(''), ValidationError);
    assert.throws(() => validatePaypalAccount(undefined), ValidationError);
  });
});

test('domain: discount rules', async (t) => {
  await t.test('the volume discount applies to RUB orders above 5000 RUB only', () => {
    // Exactly at the threshold: no discount ("greater than", not "greater or equal").
    assert.deepEqual(resolveDiscount(500000, 'RUB', null), {
      percent: 0,
      amountMinorUnits: 0,
      source: null,
    });
    assert.deepEqual(resolveDiscount(500001, 'RUB', null), {
      percent: 10,
      amountMinorUnits: 50000,
      source: 'volume',
    });
    // USD orders are not subject to the ruble threshold.
    assert.deepEqual(resolveDiscount(600000, 'USD', null), {
      percent: 0,
      amountMinorUnits: 0,
      source: null,
    });
    assert.deepEqual(resolveDiscount(600000, 'EUR', null), {
      percent: 0,
      amountMinorUnits: 0,
      source: null,
    });
  });

  await t.test('the promo code works in any currency and is case-insensitive', () => {
    assert.deepEqual(resolveDiscount(1000, 'RUB', 'SALE20'), {
      percent: 20,
      amountMinorUnits: 200,
      source: 'promo',
    });
    assert.deepEqual(resolveDiscount(1000, 'USD', ' sale20 '), {
      percent: 20,
      amountMinorUnits: 200,
      source: 'promo',
    });
    assert.deepEqual(resolveDiscount(1000, 'EUR', 'SAVE50'), {
      percent: 0,
      amountMinorUnits: 0,
      source: null,
    });
    // Non-string promo codes are treated as absent.
    assert.deepEqual(resolveDiscount(1000, 'RUB', 42), {
      percent: 0,
      amountMinorUnits: 0,
      source: null,
    });
  });

  await t.test('discounts do not stack: the largest wins', () => {
    assert.deepEqual(resolveDiscount(600000, 'RUB', 'SALE20'), {
      percent: 20,
      amountMinorUnits: 120000,
      source: 'promo',
    });
  });

  await t.test('the discount is capped at 50% of the subtotal', () => {
    assert.equal(capDiscountPercent(20), 20);
    assert.equal(capDiscountPercent(50), 50);
    assert.equal(capDiscountPercent(75), 50);
    // Rounding to the nearest minor unit.
    assert.deepEqual(resolveDiscount(999, 'RUB', 'SALE20'), {
      percent: 20,
      amountMinorUnits: 200, // 199.8 -> 200
      source: 'promo',
    });
  });
});

test('domain: minimum charge amount (100 RUB / 2 USD / 2 EUR)', async (t) => {
  await t.test('boundaries per currency', () => {
    assert.throws(() => validateChargeableAmount(9999, 'RUB'), ValidationError);
    assert.doesNotThrow(() => validateChargeableAmount(10000, 'RUB'));
    assert.throws(() => validateChargeableAmount(199, 'USD'), ValidationError);
    assert.doesNotThrow(() => validateChargeableAmount(200, 'USD'));
    assert.throws(() => validateChargeableAmount(150, 'EUR'), ValidationError);
    assert.doesNotThrow(() => validateChargeableAmount(200, 'EUR'));
  });

  await t.test('the error names the minimum in the order currency', () => {
    assert.throws(
      () => validateChargeableAmount(5000, 'RUB'),
      /below the minimum charge amount of 100\.00 RUB/,
    );
    assert.throws(
      () => validateChargeableAmount(199, 'EUR'),
      /below the minimum charge amount of 2\.00 EUR/,
    );
  });
});

test('infrastructure: session tokens', async (t) => {
  const service = new HmacTokenService('unit-test-secret');

  await t.test('issued token verifies back to its payload', () => {
    const token = service.issue({ userId: 'u1', role: 'customer' }, 60);
    const payload = service.verify(token);
    assert.deepEqual(payload, { userId: 'u1', role: 'customer' });
  });

  await t.test('tokens from another secret are rejected', () => {
    const token = service.issue({ userId: 'u1', role: 'admin' }, 60);
    const other = new HmacTokenService('different-secret');
    assert.equal(other.verify(token), null);
  });

  await t.test('expired tokens are rejected', () => {
    const token = service.issue({ userId: 'u1', role: 'customer' }, -10);
    assert.equal(service.verify(token), null);
  });

  await t.test('garbage tokens are rejected', () => {
    assert.equal(service.verify('not-a-token'), null);
    assert.equal(service.verify('a.b.c'), null);
  });
});
