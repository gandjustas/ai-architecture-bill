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
 *   card   — one synchronous call: POST /orders/:id/pay {method: "card", card, amountMinor?}
 *            -> succeeded | declined;
 *   paypal — redirect flow: POST /orders/:id/pay {method: "paypal", amountMinor?} returns an
 *            approval URL, the buyer approves on PayPal, then POST /orders/:id/paypal/capture
 *            takes the money.
 *
 * Partial payments: an order may be paid by several payments, with any mix of methods.
 * Each payment is for `amountMinor` (default: everything still outstanding) in the order's
 * currency. orders.paid_minor is the sum of successful payments; when it reaches the
 * total, the order becomes `paid`. A payment above the outstanding amount is refused
 * (no overpayment), checked before the provider call and enforced by a DB constraint.
 *
 * Common invariant: before any call that can move money, the order is switched
 * awaiting_payment -> payment_processing with a conditional UPDATE that also checks the
 * amount still fits (paid + amount <= total). That makes money-moving calls mutually
 * exclusive with each other and with cancellation, without holding a DB transaction
 * open during the external call; so two payments can never together overpay.
 */

interface PayableOrder {
  userId: number;
  status: OrderStatus;
  currency: Currency;
  totalMinor: number;
  paidMinor: number;
}

/** Paying is always for one's own order; staff roles cannot pay on a buyer's behalf. */
function assertCanPay(actor: AuthUser): void {
  if (!hasPermission(actor, 'orders:pay:own')) throw forbidden('Your role cannot pay for orders');
}

/** Only the buyer pays for an order; to anyone else it does not exist. */
async function loadOwnedOrder(db: Queryable, orderId: number, actor: AuthUser, lock = false): Promise<PayableOrder> {
  const { rows } = await db.query<PayableOrder>(
    `SELECT user_id AS "userId", status, currency, total_minor AS "totalMinor", paid_minor AS "paidMinor"
       FROM orders WHERE id = $1 ${lock ? 'FOR UPDATE' : ''}`,
    [orderId],
  );
  const order = rows[0];
  if (!order || order.userId !== actor.id) throw notFound('Order not found');
  return order;
}

/**
 * Business rule: an order whose total is below the per-currency minimum
 * (100 RUB / 2 USD / 2 EUR) cannot be paid by any method. The rule is about the
 * order's total, so it applies to every payment of such an order, partial or not.
 */
function assertMinimumAmount(order: PayableOrder): void {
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

/**
 * The amount of the next payment: the requested one, or everything still outstanding.
 * Refuses an amount above the outstanding balance (overpayment).
 */
function resolveAmount(order: PayableOrder, requestedMinor: number | undefined): number {
  const outstandingMinor = order.totalMinor - order.paidMinor;
  const amountMinor = requestedMinor ?? outstandingMinor;
  if (amountMinor > outstandingMinor) {
    throw new AppError(
      422,
      'overpayment',
      `The payment exceeds the outstanding amount of ${formatMoney(outstandingMinor, order.currency)}`,
      { currency: order.currency, totalMinor: order.totalMinor, paidMinor: order.paidMinor, outstandingMinor, requestedMinor: amountMinor },
    );
  }
  if (amountMinor <= 0) {
    // Not reachable for awaiting_payment orders above the minimum; guards bad data.
    throw conflict('nothing_to_pay', 'Nothing is left to pay for this order');
  }
  return amountMinor;
}

/** Validates a payment against the order as currently stored, without claiming it. */
function assertPayable(order: PayableOrder, requestedMinor: number | undefined): number {
  if (order.status !== 'awaiting_payment') throw statusConflict(order.status);
  assertMinimumAmount(order);
  return resolveAmount(order, requestedMinor);
}

interface Claim {
  currency: Currency;
  amountMinor: number;
}

/**
 * Moves the order into payment_processing for a payment of `requestedMinor`
 * (default: the outstanding amount). With `pendingPaypalId`, also requires that
 * PayPal payment to still be pending.
 */
async function claimForPayment(
  orderId: number,
  actor: AuthUser,
  requestedMinor: number | undefined,
  pendingPaypalId: number | null = null,
): Promise<Claim> {
  const current = await loadOwnedOrder(pool, orderId, actor);
  const amountMinor = assertPayable(current, requestedMinor);

  const { rows } = await pool.query<{ currency: Currency }>(
    `UPDATE orders o
        SET status = 'payment_processing', updated_at = now()
      WHERE o.id = $1 AND o.user_id = $2 AND o.status = 'awaiting_payment'
        AND o.paid_minor + $3::bigint <= o.total_minor
        AND ($4::bigint IS NULL OR EXISTS (
              SELECT 1 FROM payments p
               WHERE p.id = $4 AND p.order_id = o.id AND p.method = 'paypal' AND p.status = 'pending'))
      RETURNING o.currency`,
    [orderId, actor.id, amountMinor, pendingPaypalId],
  );
  if (rows[0]) return { currency: rows[0].currency, amountMinor };

  // Lost a race: report what changed.
  const existing = await loadOwnedOrder(pool, orderId, actor);
  assertPayable(existing, amountMinor);
  if (pendingPaypalId !== null) {
    throw conflict('no_pending_paypal_payment', 'No PayPal payment awaiting capture; start one first');
  }
  throw conflict('order_changed', 'The order changed meanwhile, try again');
}

/**
 * Leaves payment_processing, adding `succeededMinor` (0 if the attempt failed) to the
 * paid amount: to `paid` once fully paid, otherwise back to `awaiting_payment`.
 */
async function releaseOrder(client: PoolClient, orderId: number, succeededMinor: number): Promise<void> {
  const { rows } = await client.query<{ outstandingMinor: number }>(
    `UPDATE orders
        SET paid_minor = paid_minor + $2::bigint,
            status = CASE WHEN paid_minor + $2::bigint = total_minor THEN 'paid' ELSE 'awaiting_payment' END,
            paid_at = CASE WHEN paid_minor + $2::bigint = total_minor THEN now() ELSE paid_at END,
            updated_at = now()
      WHERE id = $1 AND status = 'payment_processing'
      RETURNING total_minor - paid_minor AS "outstandingMinor"`,
    [orderId, succeededMinor],
  );
  if (!rows[0]) {
    // Cannot happen while the claim protocol holds; never roll back a recorded payment over it.
    console.error(`Order ${orderId} was not in payment_processing when releasing (+${succeededMinor})`);
    return;
  }
  // An unfinished PayPal attempt that no longer fits the outstanding balance (or any,
  // once the order is fully paid) must never be captured.
  await client.query(
    `UPDATE payments SET status = 'cancelled', updated_at = now()
      WHERE order_id = $1 AND status = 'pending' AND amount_minor > $2::bigint`,
    [orderId, rows[0].outstandingMinor],
  );
}

function gatewayError(order: Order, provider: string): AppError {
  return new AppError(502, 'payment_gateway_error', `${provider} is unavailable, try again later`, { order });
}

// ---------------------------------------------------------------- card

type CardOutcome =
  | { status: 'succeeded'; providerPaymentId: string }
  | { status: 'declined'; providerPaymentId: string; reason: string }
  | { status: 'error'; reason: string };

/** Charges `amountMinor` (default: the outstanding amount) to the card. */
export async function payByCard(
  orderId: number,
  actor: AuthUser,
  card: CardDetails,
  requestedMinor?: number,
): Promise<Order> {
  assertCanPay(actor);
  const { currency, amountMinor } = await claimForPayment(orderId, actor, requestedMinor);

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
    await releaseOrder(client, orderId, outcome.status === 'succeeded' ? amountMinor : 0);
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
  payment: {
    id: number;
    method: 'paypal';
    status: 'pending';
    currency: Currency;
    amountMinor: number;
    paypalOrderId: string;
    approveUrl: string;
  };
}

/**
 * Step 1: creates a PayPal order for `amountMinor` (default: the outstanding amount)
 * and records a pending payment. The shop order stays in awaiting_payment, so the
 * buyer may still pay part of it by card, or cancel; nothing is charged until capture.
 */
export async function startPaypalPayment(
  orderId: number,
  actor: AuthUser,
  requestedMinor?: number,
): Promise<PaypalStartResult> {
  assertCanPay(actor);
  const existing = await loadOwnedOrder(pool, orderId, actor);
  // Checked before creating anything at PayPal, so the buyer is never sent to approve
  // a payment the shop would then refuse to capture.
  const amountMinor = assertPayable(existing, requestedMinor);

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
              value: minorToDecimalString(amountMinor, existing.currency),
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
    // Re-check under lock: the order may have been paid (in part or in full) or
    // cancelled meanwhile. Then the PayPal order is simply never captured.
    const order = await loadOwnedOrder(client, orderId, actor, true);
    if (order.currency !== existing.currency) {
      throw conflict('order_changed', 'Order currency changed, start the payment again');
    }
    // The PayPal order is for a fixed amount; it must still fit the outstanding balance.
    assertPayable(order, amountMinor);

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
      [orderId, order.currency, amountMinor, paypalOrderId, approveUrl],
    );
    return {
      order: (await fetchOrder(client, orderId))!,
      payment: {
        id: rows[0].id,
        method: 'paypal',
        status: 'pending',
        currency: order.currency,
        amountMinor,
        paypalOrderId,
        approveUrl: approveUrl!,
      },
    };
  });
}

type CaptureOutcome =
  | { kind: 'succeeded'; captureId: string }
  | { kind: 'declined'; reason: string }
  | { kind: 'not_approved' }
  | { kind: 'error'; reason: string };

interface PendingPaypal {
  id: number;
  amountMinor: number;
  paypalOrderId: string;
  approveUrl: string;
}

/**
 * Step 2: after the buyer approved on PayPal, captures the money (the amount fixed in step 1).
 * The capture request id is derived from the payment id, so retrying a capture
 * whose outcome was lost is idempotent on PayPal's side.
 */
export async function capturePaypalPayment(orderId: number, actor: AuthUser): Promise<Order> {
  assertCanPay(actor);
  const current = await loadOwnedOrder(pool, orderId, actor);
  if (current.status !== 'awaiting_payment') throw statusConflict(current.status);

  const { rows } = await pool.query<PendingPaypal>(
    `SELECT id, amount_minor AS "amountMinor", provider_payment_id AS "paypalOrderId", approve_url AS "approveUrl"
       FROM payments
      WHERE order_id = $1 AND method = 'paypal' AND status = 'pending'`,
    [orderId],
  );
  const payment = rows[0];
  if (!payment) throw conflict('no_pending_paypal_payment', 'No PayPal payment awaiting capture; start one first');

  // The claim re-checks that this very payment is still pending and still fits the
  // outstanding balance. While the order is payment_processing, nothing can replace it.
  await claimForPayment(orderId, actor, payment.amountMinor, payment.id);

  let outcome: CaptureOutcome;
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

  const order = await withTransaction(async (client) => {
    if (outcome.kind === 'succeeded') {
      await client.query(
        `UPDATE payments SET status = 'succeeded', provider_capture_id = $2, updated_at = now() WHERE id = $1`,
        [payment.id, outcome.captureId],
      );
    } else if (outcome.kind === 'declined') {
      await client.query(
        `UPDATE payments SET status = 'declined', failure_reason = $2, updated_at = now() WHERE id = $1`,
        [payment.id, outcome.reason],
      );
    }
    // not_approved / error: the payment stays pending so the buyer can approve and retry capture.
    await releaseOrder(client, orderId, outcome.kind === 'succeeded' ? payment.amountMinor : 0);
    return (await fetchOrder(client, orderId))!;
  });

  switch (outcome.kind) {
    case 'succeeded':
      return order;
    case 'declined':
      throw new AppError(402, 'payment_declined', 'PayPal declined the payment', { reason: outcome.reason, order });
    case 'not_approved':
      throw conflict('paypal_not_approved', 'The buyer has not approved the payment on PayPal yet', {
        approveUrl: payment.approveUrl,
        order,
      });
    case 'error':
      throw gatewayError(order, 'PayPal');
  }
}
