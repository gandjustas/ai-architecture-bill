import { check, integer } from "../shared.js";
import type { User } from "../users/ports.js";
import type { Payments, PaymentInput } from "../payments/ports.js";
import type { UnitOfWork, Notifications, OrderScope } from "./ports.js";
import type { Inventory } from "../catalog/ports.js";
import {
  prepareReturn,
  refundHistory,
  refundPlan,
  unreturnedItems,
  available,
  type ItemReturn,
} from "./returns.js";
import {
  place,
  deliveryAddress,
  preparePayment,
  recordPayment,
  cancelOrder,
  startAssembly,
  deliver,
  orderDetails,
  type Line,
  type Order,
  type CartItem,
  paidAmount,
} from "./domain.js";
function staffRegion(user: User) {
  check(user.region, "forbidden");
  return user.region;
}
function orderScope(user: User): OrderScope {
  if (user.role === "buyer") return { buyerId: user.id };
  check(user.role === "manager" || user.role === "admin", "forbidden");
  return { region: staffRegion(user) };
}
function adminScope(user: User): OrderScope {
  check(user.role === "admin", "forbidden");
  return { region: staffRegion(user) };
}
export class Orders {
  constructor(
    private work: UnitOfWork,
    private payments: Payments,
    private notifications: Notifications,
  ) {}
  cart(buyer: number) {
    return this.work.run((repo) => repo.cart(buyer));
  }
  setItem(buyer: number, productId: number, quantity: unknown) {
    integer(productId);
    integer(quantity, 0);
    return this.work.run(async (repo, inventory) => {
      await repo.lockCart(buyer);
      await inventory.lookup(productId);
      await repo.setItem(buyer, { productId, quantity });
      return repo.cart(buyer);
    });
  }
  checkout(buyer: number, input: unknown, promoCode?: unknown) {
    const address = deliveryAddress(input);
    return this.work.run(async (repo, inventory) => {
      await repo.lockCart(buyer);
      const items: Line[] = [];
      // Acquire stock locks in product order, including during cancellation.
      const cart = await repo.cart(buyer);
      for (const item of cart.sort((a, b) => a.productId - b.productId)) {
        const { name, priceKopecks, currency } = await inventory.reserve(
          item.productId,
          item.quantity,
        );
        items.push({ ...item, name, priceKopecks, currency });
      }
      const order = await repo.insert(place(buyer, items, address, promoCode));
      await repo.clear(buyer);
      return orderDetails(order);
    });
  }
  pay(buyer: number, id: number, input: PaymentInput) {
    integer(id);
    return this.work.run(async (repo) => {
      const payment = preparePayment(
        await repo.lockOrder(id, { buyerId: buyer }),
        buyer,
        input.amountKopecks,
      );
      const method = await this.payments.pay(payment.id, payment.amount, input);
      recordPayment(payment, method);
      await repo.saveStatus(payment.order);
      return orderDetails(payment.order);
    });
  }
  startAssembly(user: User, id: number) {
    integer(id);
    return this.work.run(async (repo) => {
      const order = startAssembly(await repo.lockOrder(id, adminScope(user)));
      await repo.saveStatus(order);
      return orderDetails(order);
    });
  }
  deliver(user: User, id: number) {
    integer(id);
    return this.work.run(async (repo) => {
      const order = deliver(await repo.lockOrder(id, adminScope(user)));
      await repo.saveStatus(order);
      return orderDetails(order);
    });
  }
  private async refundItems(
    order: Order,
    inventory: Inventory,
    items: CartItem[],
    amountKopecks: number,
    reason: string,
  ) {
    const plan = refundPlan(order, amountKopecks);
    for (const item of items)
      await inventory.release(item.productId, item.quantity);
    const allocations: ItemReturn["allocations"] = [];
    for (const { payment, amount, method } of plan) {
      const previous = refundHistory(payment);
      const refund = await this.payments.refund(
        payment.id,
        amount,
        method,
        reason,
        previous.length + 1,
      );
      payment.refunds = [...previous, refund];
      payment.refund = refund;
      allocations.push({
        paymentId: payment.id,
        refundId: refund.id,
        amountKopecks: refund.amountKopecks,
      });
    }
    return allocations;
  }
  returnItems(user: User, id: number, items: unknown, reason: unknown) {
    check(user.role === "admin" || user.role === "manager", "forbidden");
    const scope = orderScope(user);
    integer(id);
    return this.work.run(async (repo, inventory) => {
      const order = await repo.lockOrder(id, scope);
      check(order, "order_not_found");
      const entry = prepareReturn(order, items, reason);
      entry.allocations = await this.refundItems(
        order,
        inventory,
        entry.items,
        entry.amountKopecks,
        entry.reason,
      );
      order.returns.push(entry);
      await repo.saveStatus(order);
      return orderDetails(order);
    });
  }
  async cancel(user: User, id: number, reason: unknown) {
    const scope = orderScope(user);
    integer(id);
    const { cancelled, summary } = await this.work.run(
      async (repo, inventory) => {
        const order = cancelOrder(await repo.lockOrder(id, scope), reason);
        const amountKopecks = paidAmount(order);
        await this.refundItems(
          order,
          inventory,
          unreturnedItems(order),
          amountKopecks,
          order.cancellationReason,
        );
        await repo.saveStatus(order);
        const summary =
          amountKopecks === 0
            ? null
            : order.payments.length === 1
              ? order.payments[0].refund
              : { amountKopecks, currency: order.currency };
        return { cancelled: order, summary };
      },
    );
    const details = orderDetails(cancelled);
    await this.notifications.cancelled(
      cancelled.buyerId,
      id,
      summary,
      cancelled.cancellationReason,
    );
    return details;
  }
  list(user: User) {
    const scope = orderScope(user);
    return this.work.run(async (repo) =>
      (await repo.list(scope)).map(orderDetails),
    );
  }
  listPayments(user: User) {
    check(user.role === "support" || user.role === "admin", "forbidden");
    const region = staffRegion(user);
    return this.work.run(async (repo) =>
      (await repo.listPayments(region)).map(({ orderId, payment }) => {
        const balance = available(payment);
        return {
          orderId,
          paymentId: payment.id,
          paymentMethod: payment.method,
          amountKopecks: payment.amountKopecks,
          currency: payment.currency,
          refund: payment.refund,
          refunds: refundHistory(payment),
          refundedKopecks: payment.amountKopecks - balance,
          status:
            balance === 0
              ? "refunded"
              : balance === payment.amountKopecks
                ? "paid"
                : "partially_refunded",
        };
      }),
    );
  }
}
