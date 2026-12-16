import { randomUUID } from 'node:crypto';
import { PoolClient } from 'pg';
import { AuthUser } from '../auth';
import { config } from '../config';
import { pool, Queryable, withTransaction } from '../db';
import { AppError, conflict, forbidden, notFound } from '../errors';
import { hasPermission } from '../permissions';
import { CardDetails, paymentGateway as cardGateway } from '../payments/gateway';
import { Currency, formatMoney, MIN_PAYMENT_MINOR, minorToDecimalString } from '../money';
import { PaypalApiError, paypalClient } from '../payments/paypal';
import { fetchOrder, Order, OrderStatus, statusConflict } from './orders';

/*
 * Payment methods differ in shape:
 *   card   — one synchronous call: POST /orders/:id/pay {method: "card", card} -> paid | declined;
 *   paypal — redirect flow: POST /orders/:id/pay {method: "paypal"} returns an approval URL,
 *            the buyer approves on PayPal, then POST /orders/:id/paypal/capture takes the money.
 *
 * Common invariant: before any call that can move money, the order is switched
 * awaiting_payment -> payment_processing with a conditional UPDATE. That makes
 * money-moving calls mutually exclusive with each other and with cancellation,
 * without holding a DB transaction open during the external call.
 *
 * Every payment is made in the order's currency, for the order's total; the
 * currency is taken from the order row and recorded on the payment row.
 */

interface OrderAmount {
  currency: Currency;
  totalMinor: number;
}

interface OwnedOrder extends OrderAmount {
  userId: number;
  status: OrderStatus;
}

/** Paying is always for one's own order; staff roles cannot pay on a buyer's behalf. */
function assertCanPay(actor: AuthUser): void {
  if (!hasPermission(actor, 'orders:pay:own')) throw forbidden('Your role cannot pay for orders');
}

/** Only the buyer pays for an order; to anyone else it does not exist. */
async function loadOwnedOrder(db: Queryable, orderId: number, actor: AuthUser, lock = false): Promise<OwnedOrder> {
  const { rows } = await db.query<OwnedOrder>(
    `SELECT user_id AS "userId", status, currency, total_minor AS "totalMinor"
       FROM orders WHERE id = $1 ${lock ? 'FOR UPDATE' : ''}`,
    [orderId],
  );
  const order = rows[0];
  if (!order || order.userId !== actor.id) throw notFound('Order not found');
  return order;
}

/**
 * Business rule: an order whose total is below the per-currency minimum
 * (100 RUB / 2 USD / 2 EUR) cannot be paid by any method.
 */
function assertMinimumAmount(order: OrderAmount): void {
  const minimumMinor = MIN_PAYMENT_MINOR[order.currency];
  if (order.totalMinor < minimumMinor) {
    throw new AppError(
      422,
      'amount_below_minimum',
      `Orders below ${formatMoney(minimumMinor, order.currency)} cannot be paid`,
      { currency: order.currency, totalMinor: order.totalMinor, minimumMinor },
    );
  }
}

/** Moves the order into payment_processing; returns the amount to pay. */
async function claimForPayment(orderId: number, actor: AuthUser, requirePendingPaypal: boolean): Promise<OrderAmount> {
  const current = await loadOwnedOrder(pool, orderId, actor);
  if (current.status !== 'awaiting_payment') throw statusConflict(current.status);
  // Currency and total never change after checkout, so checking before the claim is race-free.
  assertMinimumAmount(current);

  const { rows } = await pool.query<OrderAmount>(
    `UPDATE orders o
        SET status = 'payment_processing', updated_at = now()
      WHERE o.id = $1 AND o.user_id = $2 AND o.status = 'awaiting_payment'
        AND (NOT $3::boolean OR EXISTS (
              SELECT 1 FROM payments p
               WHERE p.order_id = o.id AND p.method = 'paypal' AND p.status = 'pending'))
      RETURNING o.currency, o.total_minor AS "totalMinor"`,
    [orderId, actor.id, requirePendingPaypal],
  );
  if (rows[0]) return rows[0];

  const existing = await loadOwnedOrder(pool, orderId, actor);
  if (existing.status !== 'awaiting_payment') throw statusConflict(existing.status);
  throw conflict('no_pending_paypal_payment', 'No PayPal payment awaiting capture; start one first');
}

/** Leaves payment_processing: to `paid` on success, back to `awaiting_payment` otherwise. */
async function releaseOrder(client: PoolClient, orderId: number, paid: boolean): Promise<void> {
  await client.query(
    `UPDATE orders
        SET status = $2,
            paid_at = CASE WHEN $3::boolean THEN now() ELSE paid_at END,
            updated_at = now()
      WHERE id = $1 AND status = 'payment_processing'`,
    [orderId, paid ? 'paid' : 'awaiting_payment', paid],
  );
  if (paid) {
    // Paid by some method: any other unfinished attempt must never be captured.
    await client.query(
      `UPDATE payments SET status = 'cancelled', updated_at = now()
        WHERE order_id = $1 AND status = 'pending'`,
      [orderId],
    );
  }
}

function gatewayError(order: Order, provider: string): AppError {
  return new AppError(502, 'payment_gateway_error', `${provider} is unavailable, try again later`, { order });
}

// ---------------------------------------------------------------- card

type CardOutcome =
  | { status: 'succeeded'; providerPaymentId: string }
  | { status: 'declined'; providerPaymentId: string; reason: string }
  | { status: 'error'; reason: string };

export async function payByCard(orderId: number, actor: AuthUser, card: CardDetails): Promise<Order> {
  assertCanPay(actor);
  const { currency, totalMinor: amountMinor } = await claimForPayment(orderId, actor, false);

  let outcome: CardOutcome;
  try {
    outcome = await cardGateway.charge({
      amountMinor,
      currency,
      card,
      idempotencyKey: `order-${orderId}-${randomUUID()}`,
      description: `Order #${orderId}`,
    });
  } catch (err) {
    console.error(`Card gateway error for order ${orderId}:`, (err as Error).message);
    outcome = { status: 'error', reason: 'gateway_unavailable' };
  }

  const order = await withTransaction(async (client) => {
    await client.query(
      `INSERT INTO payments (order_id, method, currency, amount_minor, status, provider_payment_id, card_last4, failure_reason)
       VALUES ($1, 'card', $2, $3, $4, $5, $6, $7)`,
      [
        orderId,
        currency,
        amountMinor,
        outcome.status,
        'providerPaymentId' in outcome ? outcome.providerPaymentId : null,
        card.number.slice(-4),
        outcome.status === 'succeeded' ? null : outcome.reason,
      ],
    );
    await releaseOrder(client, orderId, outcome.status === 'succeeded');
    return (await fetchOrder(client, orderId))!;
  });

  if (outcome.status === 'declined') {
    throw new AppError(402, 'payment_declined', 'Payment was declined', { reason: outcome.reason, order });
  }
  if (outcome.status === 'error') throw gatewayError(order, 'Card payment gateway');
  return order;
}

// ---------------------------------------------------------------- PayPal

export interface PaypalStartResult {
  order: Order;
  payment: { id: number; method: 'paypal'; status: 'pending'; paypalOrderId: string; approveUrl: string };
}

/**
 * Step 1: creates a PayPal order and records a pending payment. The shop order
 * stays in awaiting_payment, so the buyer may still switch to a card or cancel;
 * nothing is charged until capture.
 */
export async function startPaypalPayment(orderId: number, actor: AuthUser): Promise<PaypalStartResult> {
  assertCanPay(actor);
  const existing = await loadOwnedOrder(pool, orderId, actor);
  if (existing.status !== 'awaiting_payment') throw statusConflict(existing.status);
  // Checked before creating anything at PayPal, so the buyer is never sent to approve
  // a payment the shop would then refuse to capture.
  assertMinimumAmount(existing);

  let paypalOrderId: string;
  let approveUrl: string | undefined;
  try {
    const created = await paypalClient.createOrder(
      {
        intent: 'CAPTURE',
        purchase_units: [
          {
            reference_id: String(orderId),
            description: `Order #${orderId}`,
            amount: {
              currency_code: existing.currency,
              value: minorToDecimalString(existing.totalMinor, existing.currency),
            },
          },
        ],
        application_context: {
          return_url: config.paypalReturnUrl,
          cancel_url: config.paypalCancelUrl,
          user_action: 'PAY_NOW',
        },
      },
      randomUUID(),
    );
    paypalOrderId = created.id;
    approveUrl = created.links.find((l) => l.rel === 'approve' || l.rel === 'payer-action')?.href;
  } catch (err) {
    console.error(`PayPal createOrder failed for order ${orderId}:`, (err as Error).message);
    throw new AppError(502, 'payment_gateway_error', 'PayPal is unavailable, try again later');
  }
  if (!approveUrl) {
    throw new AppError(502, 'payment_gateway_error', 'PayPal returned no approval link');
  }

  return withTransaction(async (client) => {
    // Re-check under lock: the order may have been paid or cancelled meanwhile.
    // In that case the PayPal order is simply never captured.
    const order = await loadOwnedOrder(client, orderId, actor, true);
    if (order.status !== 'awaiting_payment') throw statusConflict(order.status);
    // Total and currency of an order never change after checkout; guard anyway,
    // since the PayPal order was created with the values read before the lock.
    if (order.currency !== existing.currency || order.totalMinor !== existing.totalMinor) {
      throw conflict('order_changed', 'Order amount changed, start the payment again');
    }

    // A new PayPal attempt supersedes an unfinished one (never captured, so no money moved).
    await client.query(
      `UPDATE payments SET status = 'cancelled', updated_at = now()
        WHERE order_id = $1 AND status = 'pending'`,
      [orderId],
    );
    const { rows } = await client.query<{ id: number }>(
      `INSERT INTO payments (order_id, method, currency, amount_minor, status, provider_payment_id, approve_url)
       VALUES ($1, 'paypal', $2, $3, 'pending', $4, $5)
       RETURNING id`,
      [orderId, order.currency, order.totalMinor, paypalOrderId, approveUrl],
    );
    return {
      order: (await fetchOrder(client, orderId))!,
      payment: { id: rows[0].id, method: 'paypal', status: 'pending', paypalOrderId, approveUrl: approveUrl! },
    };
  });
}

type CaptureOutcome =
  | { kind: 'succeeded'; captureId: string }
  | { kind: 'declined'; reason: string }
  | { kind: 'not_approved' }
  | { kind: 'error'; reason: string };

/**
 * Step 2: after the buyer approved on PayPal, captures the money.
 * The capture request id is derived from the payment id, so retrying a capture
 * whose outcome was lost is idempotent on PayPal's side.
 */
export async function capturePaypalPayment(orderId: number, actor: AuthUser): Promise<Order> {
  assertCanPay(actor);
  await claimForPayment(orderId, actor, true);

  // Safe without a lock: while the order is payment_processing, no new attempt can replace this one.
  const { rows } = await pool.query<{ id: number; paypalOrderId: string; approveUrl: string }>(
    `SELECT id, provider_payment_id AS "paypalOrderId", approve_url AS "approveUrl"
       FROM payments
      WHERE order_id = $1 AND method = 'paypal' AND status = 'pending'`,
    [orderId],
  );
  const payment = rows[0];

  let outcome: CaptureOutcome;
  if (!payment) {
    outcome = { kind: 'error', reason: 'pending_payment_missing' };
  } else {
    try {
      const result = await paypalClient.captureOrder(payment.paypalOrderId, `capture-${payment.id}`);
      const capture = result.purchase_units[0]?.payments.captures[0];
      if (result.status === 'COMPLETED' && capture?.status === 'COMPLETED') {
        outcome = { kind: 'succeeded', captureId: capture.id };
      } else if (capture?.status === 'DECLINED') {
        outcome = { kind: 'declined', reason: 'INSTRUMENT_DECLINED' };
      } else {
        outcome = { kind: 'error', reason: `unexpected_capture_status_${capture?.status ?? 'none'}` };
      }
    } catch (err) {
      if (err instanceof PaypalApiError && err.issue === 'ORDER_NOT_APPROVED') {
        outcome = { kind: 'not_approved' };
      } else if (err instanceof PaypalApiError && err.issue === 'INSTRUMENT_DECLINED') {
        outcome = { kind: 'declined', reason: err.issue };
      } else {
        console.error(`PayPal capture failed for order ${orderId}:`, (err as Error).message);
        outcome = { kind: 'error', reason: err instanceof PaypalApiError ? err.issue : 'paypal_unavailable' };
      }
    }
  }

  const order = await withTransaction(async (client) => {
    if (payment && outcome.kind === 'succeeded') {
      await client.query(
        `UPDATE payments SET status = 'succeeded', provider_capture_id = $2, updated_at = now() WHERE id = $1`,
        [payment.id, outcome.captureId],
      );
    } else if (payment && outcome.kind === 'declined') {
      await client.query(
        `UPDATE payments SET status = 'declined', failure_reason = $2, updated_at = now() WHERE id = $1`,
        [payment.id, outcome.reason],
      );
    }
    // not_approved / error: the payment stays pending so the buyer can approve and retry capture.
    await releaseOrder(client, orderId, outcome.kind === 'succeeded');
    return (await fetchOrder(client, orderId))!;
  });

  switch (outcome.kind) {
    case 'succeeded':
      return order;
    case 'declined':
      throw new AppError(402, 'payment_declined', 'PayPal declined the payment', { reason: outcome.reason, order });
    case 'not_approved':
      throw conflict('paypal_not_approved', 'The buyer has not approved the payment on PayPal yet', {
        approveUrl: payment?.approveUrl,
        order,
      });
    case 'error':
      throw gatewayError(order, 'PayPal');
  }
}
