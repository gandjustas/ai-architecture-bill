import { check, integer } from "../shared.js";
import type { User } from "../users/ports.js";
import type { Payments, PaymentInput } from "../payments/ports.js";
import type { UnitOfWork, Notifications } from "./ports.js";
import {
  place,
  preparePayment,
  recordPayment,
  cancelOrder,
  startAssembly,
  deliver,
  orderDetails,
  type Line,
} from "./domain.js";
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
  checkout(buyer: number, promoCode?: unknown) {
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
      const order = await repo.insert(place(buyer, items, promoCode));
      await repo.clear(buyer);
      return orderDetails(order);
    });
  }
  pay(buyer: number, id: number, input: PaymentInput) {
    integer(id);
    return this.work.run(async (repo) => {
      const payment = preparePayment(
        await repo.lockOrder(id),
        buyer,
        input.amountKopecks,
      );
      const method = await this.payments.pay(payment.id, payment.amount, input);
      recordPayment(payment, method);
      await repo.saveStatus(payment.order);
      return orderDetails(payment.order);
    });
  }
  startAssembly(id: number) {
    integer(id);
    return this.work.run(async (repo) => {
      const order = startAssembly(await repo.lockOrder(id));
      await repo.saveStatus(order);
      return orderDetails(order);
    });
  }
  deliver(id: number) {
    integer(id);
    return this.work.run(async (repo) => {
      const order = deliver(await repo.lockOrder(id));
      await repo.saveStatus(order);
      return orderDetails(order);
    });
  }
  async cancel(user: User, id: number, reason: unknown) {
    const role = user.role;
    check(role === "buyer" || role === "admin", "forbidden");
    integer(id);
    const cancelled = await this.work.run(async (repo, inventory) => {
      const order = cancelOrder(
        await repo.lockOrder(id),
        { role, id: user.id },
        reason,
      );
      for (const item of order.items)
        await inventory.release(item.productId, item.quantity);
      for (const payment of order.payments) {
        check(payment.method, "payment_method_unknown");
        payment.refund = await this.payments.refund(
          payment.id,
          { amountKopecks: payment.amountKopecks, currency: payment.currency },
          payment.method,
          order.cancellationReason,
        );
      }
      await repo.saveStatus(order);
      return order;
    });
    const details = orderDetails(cancelled);
    const summary =
      details.refund ??
      (cancelled.payments.length
        ? {
            amountKopecks: cancelled.payments.reduce(
              (sum, p) => sum + p.amountKopecks,
              0,
            ),
            currency: cancelled.currency,
          }
        : null);
    await this.notifications.cancelled(
      cancelled.buyerId,
      id,
      summary,
      cancelled.cancellationReason,
    );
    return details;
  }
  list(user: User) {
    check(
      user.role === "buyer" || user.role === "manager" || user.role === "admin",
      "forbidden",
    );
    return this.work.run(async (repo) =>
      (await repo.list(user.role === "buyer" ? user.id : undefined)).map(
        orderDetails,
      ),
    );
  }
  listPayments(user: User) {
    check(user.role === "support" || user.role === "admin", "forbidden");
    return this.work.run((repo) => repo.listPayments());
  }
}
