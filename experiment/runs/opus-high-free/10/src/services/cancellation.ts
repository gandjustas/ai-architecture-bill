import { PoolClient } from 'pg';
import { AuthUser } from '../auth';
import { pool, withTransaction } from '../db';
import { AppError, conflict, forbidden, notFound } from '../errors';
import { Currency, formatMoney } from '../money';
import { enqueueNotification, kickNotificationDispatch } from '../notifications';
import { hasPermission } from '../permissions';
import {
  assemblyStartedConflict,
  canReadOrder,
  fetchOrder,
  Order,
  OrderStatus,
  OrderView,
  PaymentMethod,
  presentOrder,
  regionalAccess,
  statusConflict,
} from './orders';
import {
  executeRefunds,
  insertPendingRefund,
  loadRefundablePayments,
  PlannedRefund,
  recordRefundOutcomes,
  refundDestination,
  refundFailures,
} from './refunds';
import { assertNoOpenReturn } from './returns';
import { restockOrderRemainder } from './stock';

/*
 * Cancellation rules:
 *   - once assembly has started, the order cannot be cancelled, paid or not;
 *   awaiting_payment, nothing paid  -> cancelled immediately, stock returned;
 *   awaiting_payment, partly paid,
 *   or paid                         -> whatever is left of every successful payment
 *                                      (after earlier item returns) is refunded through
 *                                      the provider that took it, then cancelled + the
 *                                      not yet returned items back in stock
 *                                      (refund_processing in between);
 *   refund_processing               -> retry of a cancellation whose refunds partly failed
 *                                      (409 while refunds are in flight);
 *   delivered                       -> cannot be cancelled (it is always assembled anyway);
 *   payment_processing              -> 409, a payment is in flight.
 * An unfinished item return (src/services/returns.ts) blocks cancellation with 409.
 * Whoever cancels gives a reason. It is stored on the order and on each refund,
 * sent to the payment providers with the refunds, and included in the notification
 * the customer receives (via the outbox) for every cancellation.
 *
 * Who may cancel:
 *   orders:cancel:own     -> own orders (customers);
 *   orders:cancel:region  -> orders delivered to the actor's region (managers, admins);
 *   cancelling an order with any successful payment also requires refunds:create,
 *   because it issues refunds.
 * Support can see payments of its region but may neither cancel nor refund. Staff see
 * orders of other regions as "not found".
 *
 * Race with "start assembly", payments and item returns: all of them lock/update the same
 * order row, so they serialize. A cancellation with refunds holds the order in
 * refund_processing during the provider calls; assembly, payments, item returns and
 * delivery are impossible in that state.
 */

interface OrderRef {
  userId: number;
  deliveryRegion: string | null;
  status: OrderStatus;
  currency: Currency;
  paidMinor: number;
  assemblyStartedAt: Date | null;
  cancelledBy: number | null;
  cancellationReason: string | null;
}

const ORDER_REF_SELECT = `SELECT user_id AS "userId", delivery_region AS "deliveryRegion",
                                 status, currency, paid_minor AS "paidMinor",
                                 assembly_started_at AS "assemblyStartedAt",
                                 cancelled_by AS "cancelledBy", cancellation_reason AS "cancellationReason"
                            FROM orders WHERE id = $1`;

/** 404 if the caller may not even see the order, 403 if they see it but may not cancel it. */
function authorizeCancel(order: OrderRef | undefined, actor: AuthUser): asserts order is OrderRef {
  const isOwner = !!order && order.userId === actor.id;
  const mayCancel =
    (!!order && regionalAccess(order, actor, 'orders:cancel:region')) ||
    (isOwner && hasPermission(actor, 'orders:cancel:own'));
  if (!order || (!mayCancel && !canReadOrder(order, actor))) throw notFound('Order not found');
  if (!mayCancel) throw forbidden('Your role cannot cancel this order');
}

function authorizeRefund(actor: AuthUser): void {
  if (!hasPermission(actor, 'refunds:create')) {
    throw forbidden('Cancelling an order with payments issues refunds, which your role is not allowed to do');
  }
}

/** Unpaid = nothing has been paid yet; such an order is cancelled without refunds. */
function isUnpaid(order: OrderRef): boolean {
  return order.status === 'awaiting_payment' && order.paidMinor === 0;
}

/** Has money to refund and is still in its cancellation window. */
function assertRefundCancellable(order: OrderRef): void {
  const hasPayments = order.status === 'paid' || (order.status === 'awaiting_payment' && order.paidMinor > 0);
  if (!hasPayments) throw statusConflict(order.status);
  if (order.assemblyStartedAt) throw assemblyStartedConflict();
}

export async function cancelOrder(orderId: number, actor: AuthUser, reason: string): Promise<OrderView> {
  const { rows } = await pool.query<OrderRef>(ORDER_REF_SELECT, [orderId]);
  const order = rows[0];
  authorizeCancel(order, actor);

  switch (order.status) {
    case 'awaiting_payment':
    case 'paid':
      if (order.assemblyStartedAt) throw assemblyStartedConflict();
      if (isUnpaid(order)) return presentOrder(await cancelUnpaid(orderId, actor, reason), actor);
      authorizeRefund(actor);
      return presentOrder(await cancelWithRefunds(orderId, actor, reason), actor);
    case 'refund_processing':
      authorizeRefund(actor);
      return presentOrder(await cancelWithRefunds(orderId, actor, reason), actor);
    default:
      // delivered, cancelled, payment_processing
      throw statusConflict(order.status);
  }
}

/** Locks the order and re-checks authorization against the locked row. */
async function lockOrder(client: PoolClient, orderId: number, actor: AuthUser): Promise<OrderRef> {
  const { rows } = await client.query<OrderRef>(`${ORDER_REF_SELECT} FOR UPDATE`, [orderId]);
  const order = rows[0];
  authorizeCancel(order, actor);
  return order;
}

/**
 * Final transition. Who cancelled and why may already be recorded (when the
 * cancellation started with refunds); then they are kept.
 */
async function markCancelled(client: PoolClient, orderId: number, actorId: number, reason: string): Promise<void> {
  await client.query(
    `UPDATE orders
        SET status = 'cancelled', cancelled_at = now(),
            cancelled_by = COALESCE(cancelled_by, $2),
            cancellation_reason = COALESCE(cancellation_reason, $3),
            updated_at = now()
      WHERE id = $1`,
    [orderId, actorId, reason],
  );
}

/** Any unfinished PayPal payment is abandoned; it was never captured, so no money moved. */
async function cancelPendingPayments(client: PoolClient, orderId: number): Promise<void> {
  await client.query(
    `UPDATE payments SET status = 'cancelled', updated_at = now()
      WHERE order_id = $1 AND status = 'pending'`,
    [orderId],
  );
}

function cancelledByText(cancellerId: number, ownerId: number): string {
  return cancellerId === ownerId ? 'по вашему запросу' : 'сотрудником магазина';
}

// ---------------------------------------------------------------- unpaid

async function cancelUnpaid(orderId: number, actor: AuthUser, reason: string): Promise<Order> {
  const order = await withTransaction(async (client) => {
    const locked = await lockOrder(client, orderId, actor);
    if (locked.status !== 'awaiting_payment') throw statusConflict(locked.status);
    if (locked.assemblyStartedAt) throw assemblyStartedConflict();
    if (!isUnpaid(locked)) {
      // A partial payment succeeded since the first read; it must be refunded.
      throw conflict('order_changed', 'A payment was received meanwhile; repeat the cancellation');
    }

    await restockOrderRemainder(client, orderId);
    await markCancelled(client, orderId, actor.id, reason);
    await cancelPendingPayments(client, orderId);
    await enqueueNotification(client, locked.userId, {
      subject: `Заказ №${orderId} отменён`,
      body:
        `Заказ №${orderId} отменён ${cancelledByText(actor.id, locked.userId)}.\n` +
        `Причина: ${reason}\n` +
        `Оплата по заказу не списывалась.`,
    });
    return (await fetchOrder(client, orderId))!;
  });
  kickNotificationDispatch();
  return order;
}

// ---------------------------------------------------------------- with refunds

interface PreparedRefunds {
  ownerId: number;
  cancellerId: number;
  /** The reason the cancellation was started with (kept across retries). */
  reason: string;
  planned: PlannedRefund[];
}

/**
 * Three steps so no DB transaction stays open during the provider calls:
 *   1. under lock: check the cancellation window, move the order to refund_processing
 *      with the canceller and reason (blocks payments, assembly, item returns, delivery
 *      and a second cancellation), and write a pending refund for what is left of every
 *      successful payment (its amount minus earlier refunds, e.g. item returns);
 *   2. refund each payment through its provider;
 *   3. record the outcomes. Everything refunded: the items not returned earlier go back
 *      to stock, order cancelled, customer notified. No cancellation refund went through:
 *      the order goes back to paid (or awaiting_payment, if it was partly paid) and can be
 *      cancelled again later. Some went through: the order stays in refund_processing,
 *      since money has already gone back; repeating the cancellation retries the rest.
 */
async function cancelWithRefunds(orderId: number, actor: AuthUser, requestedReason: string): Promise<Order> {
  const prepared = await withTransaction<PreparedRefunds>(async (client) => {
    const locked = await lockOrder(client, orderId, actor);
    authorizeRefund(actor);

    const isRetry = locked.status === 'refund_processing';
    let reason = requestedReason;
    let cancellerId = actor.id;
    if (isRetry) {
      reason = locked.cancellationReason ?? requestedReason;
      cancellerId = locked.cancelledBy ?? actor.id;
    } else {
      if (isUnpaid(locked)) throw conflict('order_changed', 'The order changed meanwhile; repeat the cancellation');
      assertRefundCancellable(locked);
      await assertNoOpenReturn(client, orderId);
      await client.query(
        `UPDATE orders
            SET status = 'refund_processing', cancelled_by = $2, cancellation_reason = $3, updated_at = now()
          WHERE id = $1`,
        [orderId, actor.id, reason],
      );
    }

    const payments = await loadRefundablePayments(client, orderId);
    if (payments.some((p) => p.refundPending)) {
      // Another request is calling the providers right now.
      throw statusConflict('refund_processing');
    }
    if (!isRetry && payments.length === 0) {
      throw new AppError(500, 'payment_record_missing', `Order ${orderId} has paid money but no successful payments`);
    }

    // Payments fully refunded by earlier item returns need nothing more.
    const planned: PlannedRefund[] = [];
    for (const payment of payments.filter((p) => p.refundableMinor > 0)) {
      if (payment.currency !== locked.currency) {
        throw new AppError(500, 'currency_inconsistent', `Payment currency differs from order ${orderId} currency`);
      }
      planned.push(
        await insertPendingRefund(client, { orderId, payment, amountMinor: payment.refundableMinor, reason, returnId: null }),
      );
    }
    return { ownerId: locked.userId, cancellerId, reason, planned };
  });

  const results = await executeRefunds(prepared.planned, orderId, prepared.reason);

  const { order, result } = await withTransaction(async (client) => {
    let result: 'cancelled' | 'reverted' | 'partial' = 'cancelled';
    await recordRefundOutcomes(client, results);

    const payments = await loadRefundablePayments(client, orderId);
    const leftMinor = payments.reduce((sum, p) => sum + p.refundableMinor, 0);
    const { rows } = await client.query<{ refunded: number }>(
      `SELECT count(*)::int AS refunded FROM refunds
        WHERE order_id = $1 AND return_id IS NULL AND status = 'succeeded'`,
      [orderId],
    );
    const cancellationRefunds = rows[0].refunded;

    if (leftMinor === 0) {
      await restockOrderRemainder(client, orderId);
      await markCancelled(client, orderId, prepared.cancellerId, prepared.reason);
      await cancelPendingPayments(client, orderId);
      const { rows: done } = await client.query<{
        amountMinor: number;
        currency: Currency;
        method: PaymentMethod;
        cardLast4: string | null;
      }>(
        `SELECT r.amount_minor AS "amountMinor", r.currency, p.method, p.card_last4 AS "cardLast4"
           FROM refunds r
           JOIN payments p ON p.id = r.payment_id
          WHERE r.order_id = $1 AND r.return_id IS NULL AND r.status = 'succeeded'
          ORDER BY r.id`,
        [orderId],
      );
      const totalRefunded = done.reduce((sum, r) => sum + r.amountMinor, 0);
      await enqueueNotification(client, prepared.ownerId, {
        subject: `Заказ №${orderId} отменён, деньги возвращены`,
        body:
          `Заказ №${orderId} отменён ${cancelledByText(prepared.cancellerId, prepared.ownerId)}.\n` +
          `Причина: ${prepared.reason}\n` +
          (done.length > 0
            ? `Оформлен возврат ${formatMoney(totalRefunded, done[0].currency)}:\n` +
              done.map((r) => `— ${formatMoney(r.amountMinor, r.currency)} ${refundDestination(r)}`).join('\n') +
              `\nСрок зачисления зависит от банка или платёжной системы.`
            : 'Оплата по заказу уже была полностью возвращена ранее.'),
      });
    } else if (cancellationRefunds === 0) {
      // No money went back for this cancellation: it is undone as if it never started.
      result = 'reverted';
      await client.query(
        `UPDATE orders
            SET status = CASE WHEN paid_minor = total_minor THEN 'paid' ELSE 'awaiting_payment' END,
                cancelled_by = NULL, cancellation_reason = NULL, updated_at = now()
          WHERE id = $1 AND status = 'refund_processing'`,
        [orderId],
      );
    } else {
      result = 'partial';
    }
    return { order: (await fetchOrder(client, orderId))!, result };
  });

  const failures = refundFailures(results);
  if (result === 'reverted') {
    throw new AppError(502, 'refund_failed', 'Refund failed, the order was not cancelled; try again later', {
      failures,
      order: presentOrder(order, actor),
    });
  }
  if (result === 'partial') {
    throw new AppError(
      502,
      'refund_partially_failed',
      'Some payments were refunded, others failed; the order stays in refund_processing. ' +
        'Repeat the cancellation to retry the failed refunds',
      { failures, order: presentOrder(order, actor) },
    );
  }
  kickNotificationDispatch();
  return order;
}
